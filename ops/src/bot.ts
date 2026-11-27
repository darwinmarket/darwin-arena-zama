/**
 * Bot opponent, so a solo player can always play a full round. It is an ordinary player:
 * it joins open tables after a short delay, drafts an encrypted basket through the same
 * relayer flow as a human, and may spend one rebalance on the strongest asset of the duel.
 */
import type { Contract, NonceManager } from "ethers";
import { ADDRESSES, contracts, log, managedWallet, provider, walletAddress, send } from "./env";
import { encryptWeights } from "./fhe";
import { Status, short } from "./keeper";

const JOIN_DELAY = Number(process.env.BOT_JOIN_DELAY ?? 8); // s a human waits before the bot sits down
const REBALANCE_CHANCE = 0.6;

/** Random valid basket: 2 to 6 legs, 20 units of 5 %, every leg at least 5 %. */
export function randomBasket(rand = Math.random): number[] {
  const legs = 2 + Math.floor(rand() * 5);
  const assets = [0, 1, 2, 3, 4, 5].sort(() => rand() - 0.5).slice(0, legs);
  const w = [0, 0, 0, 0, 0, 0];
  for (const a of assets) w[a] = 1;
  for (let left = 20 - legs; left > 0; left--) w[assets[Math.floor(rand() * legs)]] += 1;
  return w;
}

/** Momentum rebalance: 40 % on the best performer so far, the rest spread over two others. */
export function momentumBasket(returns: number[]): number[] {
  const order = [0, 1, 2, 3, 4, 5].sort((a, b) => returns[b] - returns[a]);
  const w = [0, 0, 0, 0, 0, 0];
  w[order[0]] = 8;
  w[order[1]] = 6;
  w[order[2]] = 6;
  return w;
}

export class Bot {
  readonly address = walletAddress("bot");
  private readonly arena: Contract;
  private readonly oracle: Contract;
  private readonly plans = new Map<bigint, number>(); // match id -> planned rebalance offset (s), 0 = none
  private offsets: number[] = [];
  private readonly signer: NonceManager = managedWallet("bot");
  /** match id -> time we joined it: RPC reads can lag, never join the same match twice. */
  private readonly joined = new Map<bigint, number>();

  constructor() {
    const c = contracts(this.signer);
    this.arena = c.arena;
    this.oracle = c.oracle;
  }

  async init() {
    this.offsets = (await this.arena.mutationOffsets()).map(Number);
    log("bot", `ready as ${this.address}`);
  }

  async tick() {
    const now = Number((await provider.getBlock("latest"))!.timestamp);
    await this.joinOpenTables(now);
    const history: bigint[] = await this.arena.historyOf(this.address);
    for (const id of history.slice(-5)) {
      try {
        await this.play(id, now);
      } catch (e) {
        this.signer.reset();
        log("bot", `match ${id}: ${short(e)}`);
      }
    }
  }

  private async joinOpenTables(now: number) {
    for (let table = 0; table < 3; table++) {
      const id: bigint = await this.arena.openMatchOfTable(table);
      if (id === 0n) continue;
      const m = await this.arena.getMatch(id);
      if (m.players[0] === this.address || now - Number(m.createdAt) < JOIN_DELAY || this.joined.has(id)) continue;
      try {
        this.joined.set(id, now);
        const receipt = await send(this.arena, "joinTable", table);
        const created = receipt.logs
          .map((l: { topics: string[]; data: string }) => this.arena.interface.parseLog(l))
          .find((e: { name: string } | null) => e?.name === "MatchCreated");
        if (created) {
          // the RPC view was stale and the seat was already taken: withdraw the match we opened
          await send(this.arena, "cancel", created.args.id);
          log("bot", `table ${table} was already filled, withdrew match ${created.args.id}`);
          continue;
        }
        log("bot", `joined match ${id} on table ${table}`);
      } catch (e) {
        this.signer.reset();
        log("bot", `join ${id} failed: ${short(e)}`);
      }
    }
  }

  private async play(id: bigint, now: number) {
    const m = await this.arena.getMatch(id);
    const side = m.players[0] === this.address ? 0 : 1;
    const status = Number(m.status);

    if (status === Status.Drafting && !m.submitted[side] && now <= Number(m.draftDeadline)) {
      const weights = randomBasket();
      const { handles, proof } = await encryptWeights(ADDRESSES.DarwinArena, this.address, weights);
      await send(this.arena, "submitBasket", id, handles, proof);
      log("bot", `match ${id}: encrypted basket submitted`);
      return;
    }

    if (status !== Status.Live || Number(m.rebalances[side]) > 0) return;
    const start = Number(m.startAt);
    if (!this.plans.has(id)) {
      // rebalance in a quiet window between two mutations, or not at all
      const windows = [
        [this.offsets[0] + 25, this.offsets[1] - 40],
        [this.offsets[1] + 25, this.offsets[2] - 40],
      ];
      const [lo, hi] = windows[Math.floor(Math.random() * windows.length)];
      this.plans.set(id, Math.random() < REBALANCE_CHANCE ? lo + Math.floor(Math.random() * Math.max(1, hi - lo)) : 0);
    }
    const plan = this.plans.get(id)!;
    const applied = Number(m.mutationsApplied);
    const pendingMutation = applied < 3 && now >= start + this.offsets[applied] - 30;
    if (plan === 0 || now < start + plan || now >= Number(m.endAt) || pendingMutation) return;

    const [, p0] = await this.oracle.getRound(m.startRoundId);
    const [, , p1] = await this.oracle.latest();
    const returns = p0.map((p: bigint, i: number) => Number(p1[i] - p) / Number(p));
    const weights = momentumBasket(returns);
    const { handles, proof } = await encryptWeights(ADDRESSES.DarwinArena, this.address, weights);
    await send(this.arena, "rebalance", id, handles, proof);
    this.plans.set(id, 0);
    log("bot", `match ${id}: rebalanced (encrypted)`);
  }
}
