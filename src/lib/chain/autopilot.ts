"use client";

// Autopilot: every keeper duty is a permissionless call, so the player's own browser performs it
// when no keeper has acted in time (draft timeout, mutation reveal, KMS-proven mutation, settle,
// KMS-proven finalize). Calls are signed by the browser's session key (the practice bot's key,
// funded once), so no wallet pop-up interrupts the duel. It also drives the practice bot's seat.
import { useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { ArenaPriceOracleAbi, DarwinArenaAbi } from "./abis";
import { asset } from "../asset";
import { ARENA_ASSETS } from "../assets";
import type { OnChainMatch } from "./arena";
import { friendlyError, mutationHandles, outcomeHandles } from "./arena";
import { ADDRESSES, ASSET_ORDER, MatchStatus, PRICE_DECIMALS } from "./config";
import { krakenGbpUsd } from "./market";
import { publicDecrypt } from "./fhe";
import { dripGas, practiceBot } from "./practiceBot";
import { delegateClients, sessionClients, sessionWrite } from "./sessionKey";
import { sendTimeFor } from "./slots";

/**
 * Seconds a duty may be overdue before the browser does it itself. The game runs serverless, so
 * the player's browser *is* the keeper: waiting for someone else only delays every mutation.
 * A deployment with a dedicated keeper can raise it with NEXT_PUBLIC_AUTOPILOT_GRACE.
 */
export const AUTOPILOT_GRACE = Number(process.env.NEXT_PUBLIC_AUTOPILOT_GRACE ?? 0);
/** Tick period: short enough that a due mutation is revealed within a couple of seconds. */
const TICK_MS = 2000;

/** Tops up the session and delegate keys from the server drip when low (at most once a minute). */
let lastRefuel = 0;
async function refuel() {
  if (Date.now() - lastRefuel < 60_000) return;
  lastRefuel = Date.now();
  for (const c of [sessionClients(), delegateClients()]) {
    if (!c) continue;
    const bal = await c.pub.getBalance({ address: c.account.address }).catch(() => null);
    if (bal !== null && bal < 3_000_000_000_000_000n) await dripGas(c.account.address);
  }
}

/** Timestamp of one block, fetched once: Sepolia slots are a fixed 12 s grid from there. */
let slotTs: number | null = null;
async function slotPhase() {
  const c = sessionClients();
  if (!c || slotTs !== null) return;
  slotTs = Number((await c.pub.getBlock().catch(() => null))?.timestamp ?? NaN) || null;
}

async function call(functionName: string, args: readonly unknown[], target: { address: Hex; abi: readonly unknown[] } = { address: ADDRESSES.DarwinArena, abi: DarwinArenaAbi }, value = 0n, fixedGas?: bigint) {
  if (!sessionClients()) throw new Error("no session key");
  return sessionWrite(target, functionName, args, value, fixedGas);
}

// ---------------------------------------------------------------- prices

const PYTH_ABI = [
  { type: "function", name: "getUpdateFee", stateMutability: "view", inputs: [{ name: "updateData", type: "bytes[]" }], outputs: [{ type: "uint256" }] },
] as const;
const ORACLE = { address: ADDRESSES.ArenaPriceOracle, abi: ArenaPriceOracleAbi } as const;
/** A new round is pushed when the last one is this old (the oracle's public spacing is 20 s).
 *  During a one minute race as often as the oracle allows: the score is the move between rounds. */
const PRICE_STALE = 25;
const PRICE_STALE_LIVE = 20;
const BINANCE = ARENA_ASSETS.map((a) => a.binance);

/**
 * Keeps prices moving with nothing running on our side. Primary: a signed Pyth update from our
 * server route, posted on chain (trustless). Fallback: public market prices, clamped to the
 * oracle's bounds (+/-1 % per round), pushed with `pushPublic`.
 * Returns the source used, or null when no push was needed / possible.
 */
async function pushPricesIfStale(now: number, stale = PRICE_STALE): Promise<"pyth" | "public" | null> {
  const c = sessionClients();
  if (!c) return null;
  const [, ts, last] = (await c.pub.readContract({ ...ORACLE, functionName: "latest" } as never)) as [bigint, bigint, readonly bigint[]];
  if (now - Number(ts) < stale) return null;
  // Fallback prices move the oracle's last price by the market's *return* since that round
  // (Binance now vs Binance at the round's second), never copy a market *level*: a source whose
  // level differs (Binance GBPUSDT vs Pyth GBP/USD) would otherwise jump at every source switch,
  // then walk back 1 % per round. Clamped to the oracle's +/-1 % bound per round.
  const url = `https://api.binance.com/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(BINANCE))}`;
  const rows = (await (await fetch(url)).json()) as { symbol: string; price: string }[];
  const by = new Map(rows.map((r) => [r.symbol, Number(r.price)]));
  const then = await Promise.all(
    BINANCE.map((sym) =>
      fetch(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=1s&startTime=${Number(ts) * 1000}&limit=1`)
        .then((r) => r.json() as Promise<[number, string][]>)
        .then((k) => Number(k[0]?.[1]))
        .catch(() => NaN),
    ),
  );
  // GBP: Binance GBPUSDT is dead (no trades), so its "return" is always 0 and GBP never moved on
  // chain. Kraken's GBP/USD level is used instead (it agrees with Pyth's within a few bps).
  const gbp = await krakenGbpUsd().catch(() => NaN);
  const fallback = ASSET_ORDER.map((_, i) => {
    if (BINANCE[i] === "GBPUSDT" && Number.isFinite(gbp) && gbp > 0) {
      const p = BigInt(Math.round(gbp * 10 ** PRICE_DECIMALS));
      const lo = (last[i] * 9_901n) / 10_000n;
      const hi = (last[i] * 10_099n) / 10_000n;
      return p < lo ? lo : p > hi ? hi : p;
    }
    const r = (by.get(BINANCE[i]) ?? NaN) / then[i];
    const ratio = Number.isFinite(r) && r > 0 ? r : 1; // no market data: keep the last price
    const p = BigInt(Math.round(Number(last[i]) * ratio));
    const lo = (last[i] * 9_901n) / 10_000n;
    const hi = (last[i] * 10_099n) / 10_000n;
    return p < lo ? lo : p > hi ? hi : p;
  });
  try {
    const res = await fetch(asset("/api/pyth"), { cache: "no-store" });
    const body = (await res.json()) as { ok: boolean; updateData?: Hex[] };
    if (body.ok && body.updateData) {
      const pyth = (await c.pub.readContract({ ...ORACLE, functionName: "pyth" } as never)) as Hex;
      const fee = (await c.pub.readContract({ address: pyth, abi: PYTH_ABI, functionName: "getUpdateFee", args: [body.updateData] } as never)) as bigint;
      await call("pushPyth", [body.updateData, fallback], ORACLE, fee);
      return "pyth";
    }
  } catch {
    // Pyth unavailable: bounded public round
  }
  await call("pushPublic", [fallback], ORACLE);
  return "public";
}

/** The next overdue duty for this match, if any. */
/** `slotTs`: any block timestamp (the 12 s slot grid), so a mutation is sent in time for its slot. */
export function overdueDuty(m: OnChainMatch, now: number, offsets: number[], settleGrace: number, slotTs: number | null = null): string | null {
  const s = Number(m.status);
  const g = AUTOPILOT_GRACE;
  if (s === MatchStatus.Drafting && now > Number(m.draftDeadline) + g) return "claimDraftTimeout";
  if (s === MatchStatus.Live) {
    const start = Number(m.startAt);
    const revealed = Number(m.mutationsRevealed);
    const applied = Number(m.mutationsApplied);
    // all three mutations are publicly decryptable from the lock (the KMS works during the grid):
    // each one is applied at its time, with the decryption already in hand
    if (applied < revealed && now >= sendTimeFor(start + offsets[applied], slotTs) + g) return "applyMutation";
    const end = Number(m.endAt);
    if (now >= end + g && (applied === 3 || now > end + settleGrace)) return "settle";
  }
  if (s === MatchStatus.Settled) return "finalize";
  return null;
}

const DUTY_LABEL: Record<string, string> = {
  applyMutation: "Mutation fires…",
  settle: "Bell: encrypted comparison + payout…",
  finalize: "KMS decrypting the verdict…",
  claimDraftTimeout: "Draft timeout…",
};

async function perform(id: bigint, duty: string, m: OnChainMatch) {
  if (duty === "applyMutation") {
    const k = Number(m.mutationsApplied);
    const [kind, asset] = await mutationHandles(id, k);
    const { values, proof } = await publicDecrypt([kind, asset]);
    // fixed gas (measured up to 2.6 M): no estimate against a node that may not see the last apply
    return call("applyMutation", [id, Number(values[0]), Number(values[1]), proof], undefined, 0n, 4_000_000n);
  }
  if (duty === "finalize") {
    const [o, a, b] = await outcomeHandles(id);
    if (/^0x0+$/.test(o)) return;
    const { values, proof } = await publicDecrypt([o, a, b]);
    return call("finalize", [id, Number(values[0]), Number(values[1]), Number(values[2]), proof]);
  }
  return call(duty, [id]);
}

/**
 * Runs the overdue duties of `match` from this browser, and plays the practice bot's seat when
 * the bot is one of the players. Returns a short status line for the UI.
 */
export function useAutopilot(
  id: bigint | null,
  match: OnChainMatch | undefined,
  timing?: { offsets: number[]; grace: number; grid: number },
) {
  const [status, setStatus] = useState<string | null>(null);
  const busy = useRef(false);
  const pushing = useRef(false); // a price round in flight
  // duties already done from this browser, keyed by the match state they were done in: the match
  // is polled every few seconds, so a stale copy must not trigger the same duty twice (a repeated
  // applyMutation costs a 30 s KMS round trip and blocks the price pushes behind it)
  const done = useRef(new Set<string>());
  const botRebalanceAt = useRef<number | null>(null);

  useEffect(() => {
    if (!id || !match || !timing) return;
    // Prices run beside the duties, never behind them: the practice bot's draft (encryption + a
    // block) used to hold the tick for the whole draft, so no round was pushed and a race could
    // start on an hour-old price. A round is also pushed during the grid, so the race starts on it.
    const pushPrices = () => {
      const now = Math.floor(Date.now() / 1000);
      // a fresh round when the oracle is stale (Pyth first, bounded public fallback), also while
      // waiting for a rival and during the draft, so the oracle has caught up with the market by
      // the time the duel starts (a lagging fallback asset would otherwise jump at the start)
      const s = Number(match.status);
      // a price push holds the key's queue for a block (12 s): skip it only when the next
      // mutation must be sent within that block. Skipping whenever a mutation was "near" (they
      // come every 15 s) left a whole race without a single price round: both scores stayed 0.
      const nextApplied = Number(match.mutationsApplied);
      const sendAt = nextApplied < 3 ? sendTimeFor(Number(match.startAt) + timing.offsets[nextApplied], slotTs) : Infinity;
      const mutationSoon = s === MatchStatus.Live && now < sendAt && now + 12 > sendAt;
      if (!mutationSoon && (s === MatchStatus.Open || s === MatchStatus.Drafting || s === MatchStatus.Live)) {
        // not awaited: the next tick must be free to send a due mutation while this one mines
        if (!pushing.current) {
          pushing.current = true;
          const stale = s === MatchStatus.Live ? PRICE_STALE_LIVE : PRICE_STALE;
          void pushPricesIfStale(Math.floor(Date.now() / 1000), stale)
            .catch(() => null)
            .finally(() => {
              pushing.current = false;
            });
        }
      }
    };
    const tick = async () => {
      pushPrices();
      if (busy.current) return;
      busy.current = true;
      try {
        const now = Math.floor(Date.now() / 1000);
        // 1. the practice bot plays its own seat
        const bot = sessionClients() ? practiceBot() : null;
        const botSide = bot ? match.players.findIndex((p) => p.toLowerCase() === bot.address.toLowerCase()) : -1;
        if (bot && botSide >= 0) {
          const s = Number(match.status);
          if (s === MatchStatus.Drafting && !match.submitted[botSide] && now <= Number(match.draftDeadline)) {
            setStatus("Practice bot is encrypting its basket…");
            await bot.submit(id);
          } else if (s === MatchStatus.Live && Number(match.rebalances[botSide]) === 0) {
            const start = Number(match.startAt);
            // once, early in the race, after seeing the announced mutations (well before the bell)
            botRebalanceAt.current ??= Math.random() < 0.6 ? start + 3 + Math.floor(Math.random() * 15) : 0;
            const beforeBell = now < Number(match.endAt) - 20;
            if (botRebalanceAt.current && now >= botRebalanceAt.current && beforeBell) {
              setStatus("Practice bot rebalances (encrypted)…");
              await bot.rebalance(id);
              botRebalanceAt.current = 0;
            }
          }
        }
        // keep the browser keys fuelled: a fixed-gas duty reserves up to 0.0007 ETH, and a key that
        // runs dry mid-race stalls the mutations and the settlement (seen on Sepolia)
        void refuel();
        // 2. keeper duties first: a due mutation or the bell must not wait behind a price push
        // start the KMS decryption of an announced mutation right away (cached for the apply)
        if (Number(match.mutationsApplied) < Number(match.mutationsRevealed)) {
          mutationHandles(id, Number(match.mutationsApplied))
            .then(([kind, asset]) => publicDecrypt([kind, asset]))
            .catch(() => {});
        }
        if (slotTs === null) void slotPhase();
        const duty = overdueDuty(match, now, timing.offsets, timing.grace, slotTs);
        const key = `${id}:${duty}:${match.status}:${match.mutationsRevealed}:${match.mutationsApplied}`;
        if (duty && sessionClients() && !done.current.has(key)) {
          setStatus(DUTY_LABEL[duty] ?? `Autopilot: ${duty}…`);
          await perform(id, duty, match);
          done.current.add(key);
        }
        setStatus(null);
      } catch (e) {
        const msg = (e as Error).message ?? "";
        // another browser or the keeper did it first: nothing to report
        // the KMS has not decrypted the revealed mutation yet: retried on the next tick
        if (/WrongStatus|NothingTo|MutationNotDue|DuelNotOver|MutationsPending|TooSoon|AlreadySubmitted|DraftStillOpen|not ready|404/i.test(msg)) setStatus(null);
        else setStatus(`Autopilot retrying: ${friendlyError(e)}`);
      } finally {
        busy.current = false;
      }
    };
    const t = setInterval(tick, TICK_MS);
    tick();
    return () => clearInterval(t);
  }, [id, match, timing]);

  // a long KMS round trip must not leave a stale line on screen: hide a status after 12 s
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    setShown(status);
    if (!status) return;
    const t = setTimeout(() => setShown(null), 12_000);
    return () => clearTimeout(t);
  }, [status]);
  return shown;
}
