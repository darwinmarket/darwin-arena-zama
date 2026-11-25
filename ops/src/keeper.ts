/**
 * Keeper: pushes prices and drives every permissionless lifecycle step of the arena:
 * draft timeouts, mutation reveal + proof-verified application, settlement, finalisation.
 * It holds no special power over matches: anyone could run these calls.
 */
import { Contract, Interface, type NonceManager } from "ethers";
import { sendTimeFor } from "../../src/lib/chain/slots";
import { DarwinArenaAbi } from "../../src/lib/chain/abis";

const ARENA_INTERFACE = new Interface(DarwinArenaAbi);
import { NETWORK, contracts, log, managedWallet, provider, send } from "./env";
import { publicDecrypt } from "./fhe";
import { boundedFallback, fetchPrices, fetchPythUpdate } from "./prices";

export const Status = { None: 0, Open: 1, Drafting: 2, Live: 3, Settled: 4, Finalized: 5, Cancelled: 6 } as const;

const PRICE_INTERVAL_ACTIVE = Number(process.env.PRICE_INTERVAL ?? 20); // s, while a match is drafting/live
const PRICE_INTERVAL_IDLE = Number(process.env.PRICE_INTERVAL_IDLE ?? 300); // s
const BACKFILL = 30n; // matches re-scanned at startup

/** Fixed gas for applyMutation (measured up to 2.6 M with the leader beacon): no estimate. */
const APPLY_GAS = 4_000_000n;

export class Keeper {
  private readonly arena: Contract;
  private readonly oracle: Contract;
  private readonly active = new Set<bigint>();
  private scanned = 0n;
  private lastPush = 0;
  private offsets: number[] = [];
  private settleGrace = 0;
  private readonly signer: NonceManager = managedWallet("keeper");

  constructor() {
    const c = contracts(this.signer);
    this.arena = c.arena;
    this.oracle = c.oracle;
  }

  async init() {
    this.offsets = (await this.arena.mutationOffsets()).map(Number);
    this.settleGrace = Number(await this.arena.settleGrace());
    const count: bigint = await this.arena.matchCount();
    this.scanned = count > BACKFILL ? count - BACKFILL : 0n;
    const rounds: bigint = await this.oracle.roundCount();
    if (rounds > 0n) {
      const [, ts] = await this.oracle.latest();
      this.lastPush = Number(ts);
    }
    log("keeper", `ready, ${count} matches so far, oracle rounds ${rounds}`);
  }

  async tick() {
    // a local hardhat node only mines on transactions: mine an empty block so time moves on
    if (NETWORK === "localhost") await provider.send("evm_mine", []);
    // wall clock on a live network: the latest block lags it by up to 12 s, and a duty sent once
    // its time has passed lands in the next block, whose timestamp is past it too
    const blockTs = Number((await provider.getBlock("latest"))!.timestamp);
    this.slotTs = NETWORK === "localhost" ? null : blockTs;
    const now = NETWORK === "localhost" ? blockTs : Math.max(blockTs, Math.floor(Date.now() / 1000));
    const count: bigint = await this.arena.matchCount();
    for (let id = this.scanned + 1n; id <= count; id++) this.active.add(id);
    this.scanned = count;

    let busy = false;
    let mutationSoon = false;
    const work: bigint[] = [];
    for (const id of this.active) {
      const m = await this.arena.getMatch(id);
      const status = Number(m.status);
      if (status === Status.Finalized || status === Status.Cancelled) {
        this.active.delete(id);
        continue;
      }
      if (status === Status.Drafting || status === Status.Live) busy = true;
      const k = Number(m.mutationsApplied);
      // skip a price push only when the next mutation must be sent within the push's block
      const sendAt = k < 3 ? sendTimeFor(Number(m.startAt) + this.offsets[k], this.slotTs) : Infinity;
      if (status === Status.Live && now < sendAt && now + 12 > sendAt) mutationSoon = true;
      work.push(id);
    }

    // Matches advance in parallel and in the background: the nonce manager hands out nonces in
    // order, and a match waiting for its receipt never holds back the next tick or another match
    // (mutations come every 15 s and a receipt takes a 12 s block).
    for (const id of work) {
      if (this.inflight.has(id)) continue;
      this.inflight.add(id);
      this.advance(id, now)
        .catch((e) => {
          this.signer.reset();
          log("keeper", `match ${id}: ${short(e)}`);
        })
        .finally(() => this.inflight.delete(id));
    }

    // prices: in the background too, and skipped right before a due mutation
    const interval = busy ? PRICE_INTERVAL_ACTIVE : PRICE_INTERVAL_IDLE;
    if (!mutationSoon && !this.pushing && now - this.lastPush >= interval) {
      this.pushing = true;
      this.pushPrices(now).finally(() => (this.pushing = false));
    }
  }

  private inflight = new Set<bigint>();
  private slotTs: number | null = null;
  private applied = new Map<bigint, number>();
  private pushing = false;

  /** KMS decryptions started ahead (mutations are decryptable from the lock), keyed by handles. */
  private decrypts = new Map<string, ReturnType<typeof publicDecrypt>>();
  private prefetch(handles: string[]) {
    const key = handles.join(",");
    let p = this.decrypts.get(key);
    if (!p) {
      p = publicDecrypt(handles);
      p.catch(() => this.decrypts.delete(key));
      this.decrypts.set(key, p);
    }
    return p;
  }

  /**
   * Pyth first (trustless: a signed Hermes update any account could post), with bounded fallback
   * prices for feeds the API key does not cover; keeper market-data round when Pyth is unavailable.
   */
  async pushPrices(now: number) {
    try {
      const update = NETWORK === "sepolia" ? await fetchPythUpdate().catch(() => null) : null;
      if (update) {
        try {
          const pyth = new Contract(await this.oracle.pyth(), ["function getUpdateFee(bytes[]) view returns (uint256)"], this.oracle.runner);
          const fee: bigint = await pyth.getUpdateFee(update);
          const [, , last] = await this.oracle.latest();
          await send(this.oracle, "pushPyth", update, await boundedFallback(last), { value: fee });
          this.lastPush = now;
          log("keeper", "prices pushed (pyth)");
          return;
        } catch (e) {
          log("keeper", `pyth round failed, falling back: ${short(e)}`);
        }
      }
      const { prices, source } = await fetchPrices();
      await send(this.oracle, "pushPrices", prices);
      this.lastPush = now;
      log("keeper", `prices pushed (${source})`);
    } catch (e) {
      this.signer.reset();
      log("keeper", `price push failed: ${short(e)}`);
    }
  }

  /** One lifecycle step per tick and match: keeps transactions sequential and easy to follow. */
  private async advance(id: bigint, now: number) {
    const m = await this.arena.getMatch(id);
    const status = Number(m.status);

    if (status === Status.Drafting && now > Number(m.draftDeadline)) {
      await send(this.arena, "claimDraftTimeout", id);
      log("keeper", `match ${id}: draft timeout claimed`);
      return;
    }

    if (status === Status.Live) {
      const start = Number(m.startAt);
      const revealed = Number(m.mutationsRevealed);
      const applied = Number(m.mutationsApplied);
      // all three mutations are publicly decryptable from the lock: decrypt them ahead, apply each
      // one at its time
      for (let k = applied; k < revealed; k++) {
        const [kh, ah] = await this.arena.mutationHandles(id, k);
        const fresh = !this.decrypts.has([kh, ah].join(","));
        const p = this.prefetch([kh, ah]);
        if (fresh)
          p.then(
            () => log("keeper", `match ${id}: mutation ${k} decrypted by the KMS at ${Math.floor(Date.now() / 1000) - start}s`),
            (e) => log("keeper", `match ${id}: mutation ${k} not decrypted yet at ${Math.floor(Date.now() / 1000) - start}s (${short(e).slice(0, 60)})`),
          );
      }
      // a stale RPC view right after a receipt still shows the old count: never resend
      const k = Math.max(applied, this.applied.get(id) ?? 0);
      // sent a few seconds before the first 12 s slot at or after its time (see slots.ts)
      if (k < revealed && now >= sendTimeFor(start + this.offsets[k], this.slotTs)) {
        const [kindH, assetH] = await this.arena.mutationHandles(id, k);
        const { values, proof } = await this.prefetch([kindH, assetH]);
        log("keeper", `match ${id}: applying mutation ${k} at ${Math.floor(Date.now() / 1000) - start}s`);
        await send(this.arena, "applyMutation", id, values[0], values[1], proof, { gasLimit: APPLY_GAS });
        this.applied.set(id, k + 1);
        log("keeper", `match ${id}: mutation ${k} applied (kind ${values[0]}, asset ${values[1]})`);
        return;
      }
      const end = Number(m.endAt);
      if (now >= end && (k === 3 || now >= end + this.settleGrace)) {
        await send(this.arena, "settle", id);
        log("keeper", `match ${id}: settled`);
      }
      return;
    }

    if (status === Status.Settled) {
      const [o, sa, sb] = await this.arena.outcomeHandles(id);
      if (/^0x0+$/.test(o)) return; // stale RPC view right after settle: retry next tick
      const { values, proof } = await publicDecrypt([o, sa, sb]);
      await send(this.arena, "finalize", id, values[0], values[1], values[2], proof);
      log("keeper", `match ${id}: finalized, outcome ${values[0]}`);
    }
  }
}

/** Short error text; custom errors of the arena are decoded by name (e.g. MutationNotDue). */
export function short(e: unknown): string {
  const err = e as { shortMessage?: string; reason?: string; message?: string; data?: string };
  if (typeof err.data === "string" && err.data.length >= 10) {
    try {
      const parsed = ARENA_INTERFACE.parseError(err.data);
      if (parsed) return `${parsed.name}(${parsed.args.join(", ")})`;
    } catch {}
  }
  return (err.shortMessage ?? err.reason ?? err.message ?? String(e)).slice(0, 200);
}
