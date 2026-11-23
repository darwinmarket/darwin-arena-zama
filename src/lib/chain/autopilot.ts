"use client";

// Autopilot: every keeper duty is a permissionless call, so the player's own browser performs it
// when no keeper has acted in time (draft timeout, mutation reveal, KMS-proven mutation, settle,
// KMS-proven finalize). Calls are signed by the browser's session key (the practice bot's key,
// funded once), so no wallet pop-up interrupts the duel. It also drives the practice bot's seat.
import { useEffect, useRef, useState } from "react";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ArenaPriceOracleAbi, DarwinArenaAbi } from "./abis";
import { asset } from "../asset";
import { ARENA_ASSETS } from "../assets";
import type { OnChainMatch } from "./arena";
import { mutationHandles, outcomeHandles } from "./arena";
import { ADDRESSES, ASSET_ORDER, CHAIN, MatchStatus, PRICE_DECIMALS, RPC_URL } from "./config";
import { publicDecrypt } from "./fhe";
import { practiceBot } from "./practiceBot";

/** Seconds a duty may be overdue before the browser does it itself (the keeper goes first). */
export const AUTOPILOT_GRACE = Number(process.env.NEXT_PUBLIC_AUTOPILOT_GRACE ?? 20);
const TX_GAS_CAP = 16_000_000n;

function sessionClients() {
  const k = localStorage.getItem(`darwin-arena:practice-bot:${CHAIN.id}`) as Hex | null;
  if (!k) return null;
  const account = privateKeyToAccount(k);
  const transport = http(RPC_URL);
  return {
    account,
    pub: createPublicClient({ chain: CHAIN, transport }),
    wallet: createWalletClient({ chain: CHAIN, transport, account }),
  };
}

async function call(functionName: string, args: readonly unknown[], target: { address: Hex; abi: readonly unknown[] } = { address: ADDRESSES.DarwinArena, abi: DarwinArenaAbi }, value = 0n) {
  const c = sessionClients();
  if (!c) throw new Error("no session key");
  const req = { address: target.address, abi: target.abi, functionName, args, account: c.account, value } as never;
  const estimate = await c.pub.estimateContractGas(req);
  const gas = estimate * 2n > TX_GAS_CAP ? TX_GAS_CAP : estimate * 2n;
  const hash = await c.wallet.writeContract({ ...(req as object), gas } as never);
  await c.pub.waitForTransactionReceipt({ hash });
}

// ---------------------------------------------------------------- prices

const PYTH_ABI = [
  { type: "function", name: "getUpdateFee", stateMutability: "view", inputs: [{ name: "updateData", type: "bytes[]" }], outputs: [{ type: "uint256" }] },
] as const;
const ORACLE = { address: ADDRESSES.ArenaPriceOracle, abi: ArenaPriceOracleAbi } as const;
/** A new round is pushed when the last one is this old (the oracle's public spacing is 20 s). */
const PRICE_STALE = 25;
const BINANCE = ARENA_ASSETS.map((a) => a.binance);

/**
 * Keeps prices moving with nothing running on our side. Primary: a signed Pyth update from our
 * server route, posted on chain (trustless). Fallback: public market prices, clamped to the
 * oracle's bounds (+/-1 % per round), pushed with `pushPublic`.
 * Returns the source used, or null when no push was needed / possible.
 */
async function pushPricesIfStale(now: number): Promise<"pyth" | "public" | null> {
  const c = sessionClients();
  if (!c) return null;
  const [, ts, last] = (await c.pub.readContract({ ...ORACLE, functionName: "latest" } as never)) as [bigint, bigint, readonly bigint[]];
  if (now - Number(ts) < PRICE_STALE) return null;
  // Fallback prices from public market data, clamped to the oracle's +/-1 % bound per round
  const url = `https://api.binance.com/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(BINANCE))}`;
  const rows = (await (await fetch(url)).json()) as { symbol: string; price: string }[];
  const by = new Map(rows.map((r) => [r.symbol, Number(r.price)]));
  const fallback = ASSET_ORDER.map((_, i) => {
    const p = BigInt(Math.round((by.get(BINANCE[i]) ?? 0) * 10 ** PRICE_DECIMALS));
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
export function overdueDuty(m: OnChainMatch, now: number, offsets: number[], settleGrace: number): string | null {
  const s = Number(m.status);
  const g = AUTOPILOT_GRACE;
  if (s === MatchStatus.Drafting && now > Number(m.draftDeadline) + g) return "claimDraftTimeout";
  if (s === MatchStatus.Live) {
    const start = Number(m.startAt);
    const revealed = Number(m.mutationsRevealed);
    const applied = Number(m.mutationsApplied);
    if (applied < revealed && now > start + offsets[applied] + g) return "applyMutation";
    if (revealed < 3 && now > start + offsets[revealed] + g) return "revealMutation";
    const end = Number(m.endAt);
    if (now > end + g && (applied === 3 || now > end + settleGrace)) return "settle";
  }
  if (s === MatchStatus.Settled) return "finalize";
  return null;
}

async function perform(id: bigint, duty: string, m: OnChainMatch) {
  if (duty === "applyMutation") {
    const k = Number(m.mutationsApplied);
    const [kind, asset] = await mutationHandles(id, k);
    const { values, proof } = await publicDecrypt([kind, asset]);
    return call("applyMutation", [id, Number(values[0]), Number(values[1]), proof]);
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
export function useAutopilot(id: bigint | null, match: OnChainMatch | undefined, timing?: { offsets: number[]; grace: number }) {
  const [status, setStatus] = useState<string | null>(null);
  const busy = useRef(false);
  const botRebalanceAt = useRef<number | null>(null);

  useEffect(() => {
    if (!id || !match || !timing) return;
    const tick = async () => {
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
            botRebalanceAt.current ??= Math.random() < 0.6 ? start + timing.offsets[0] + 30 + Math.floor(Math.random() * 30) : 0;
            const applied = Number(match.mutationsApplied);
            const quiet = applied >= 1 && applied < 3 && now < start + timing.offsets[applied] - 35;
            if (botRebalanceAt.current && now >= botRebalanceAt.current && quiet) {
              setStatus("Practice bot rebalances (encrypted)…");
              await bot.rebalance(id);
              botRebalanceAt.current = 0;
            }
          }
        }
        // 2. prices: a fresh round when the oracle is stale (Pyth first, bounded public fallback)
        const s = Number(match.status);
        if (s === MatchStatus.Drafting || s === MatchStatus.Live) {
          const pushed = await pushPricesIfStale(now).catch(() => null);
          if (pushed) setStatus(pushed === "pyth" ? "Autopilot: pushed a Pyth price round" : "Autopilot: pushed a public price round");
        }
        // 3. keeper duties nobody did in time
        const duty = overdueDuty(match, now, timing.offsets, timing.grace);
        if (duty && sessionClients()) {
          setStatus(`Autopilot: ${duty}…`);
          await perform(id, duty, match);
        }
        setStatus(null);
      } catch (e) {
        const msg = (e as Error).message ?? "";
        // another browser or the keeper did it first: nothing to report
        if (/WrongStatus|NothingTo|MutationNotDue|TooSoon|AlreadySubmitted|DraftStillOpen/.test(msg)) setStatus(null);
        else setStatus(`Autopilot retrying: ${msg.slice(0, 80)}`);
      } finally {
        busy.current = false;
      }
    };
    const t = setInterval(tick, 5000);
    tick();
    return () => clearInterval(t);
  }, [id, match, timing]);

  return status;
}
