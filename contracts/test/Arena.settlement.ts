import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { fhevm } from "hardhat";
import {
  BASE_PRICES,
  Kind,
  Outcome,
  SCORE_OFFSET,
  ScoreModel,
  Status,
  TIMING,
  USDC,
  at,
  balanceOf,
  basket,
  deployFixture,
  finalize,
  pushMoves,
  revealAndApply,
  seat,
  startDuel,
  submit,
  type Fixture,
} from "./helpers";

const A = basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 });
const B = basket({ cZAMA: 10, cPENDLE: 6, cWETH: 4 });
const ETH_UP = [10_200, 10_000, 9_800, 10_000, 10_000, 10_000]; // favours A
const ZAMA_UP = [9_900, 10_000, 10_400, 10_000, 10_000, 10_000]; // favours B
const NEUTRAL = [5, 5, 5] as [number, number, number]; // mutations on TGBP, held by nobody

async function playOut(f: Fixture, id: bigint, moves: number[]) {
  await at(f, id, 30);
  await pushMoves(f, moves);
  for (let k = 0; k < 3; k++) {
    await at(f, id, TIMING.mutationOffsets[k]);
    await revealAndApply(f, id);
  }
  await at(f, id, TIMING.duelSeconds);
}

describe("DarwinArena: settlement", function () {
  let f: Fixture;

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    f = await deployFixture();
    await f.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], NEUTRAL);
  });

  it("cannot settle before the end of the duel", async function () {
    const id = await startDuel(f, A, B);
    await expect(f.arena.settle(id)).to.be.revertedWithCustomError(f.arena, "DuelNotOver");
  });

  it("waits for pending mutations, until the grace period expires", async function () {
    const id = await startDuel(f, A, B);
    await at(f, id, TIMING.duelSeconds);
    await expect(f.arena.settle(id)).to.be.revertedWithCustomError(f.arena, "MutationsPending");
    await at(f, id, TIMING.duelSeconds + TIMING.settleGrace);
    await expect(f.arena.settle(id)).to.emit(f.arena, "MatchSettled");
  });

  it("winner takes 2 x stake x 95 %, the fee goes to the treasury, in the settle transaction", async function () {
    const id = await startDuel(f, A, B); // table 1 = 5 cUSDC
    await playOut(f, id, ETH_UP);
    await expect(f.arena.connect(f.carol).settle(id)).to.emit(f.arena, "MatchSettled");
    expect((await f.arena.getMatch(id)).status).to.eq(Status.Settled);
    expect(await balanceOf(f, f.alice)).to.eq(95n * USDC + 9_500_000n);
    expect(await balanceOf(f, f.bob)).to.eq(95n * USDC);
    expect(await balanceOf(f, f.treasury)).to.eq(500_000n);
  });

  it("finalize publishes outcome and scores verified by the KMS proof, then updates ranks", async function () {
    const id = await startDuel(f, A, B);
    const model = new ScoreModel([A, B], BASE_PRICES);
    await at(f, id, 30);
    model.accrue(await pushMoves(f, ZAMA_UP));
    for (let k = 0; k < 3; k++) {
      await at(f, id, TIMING.mutationOffsets[k]);
      await revealAndApply(f, id);
    }
    await at(f, id, TIMING.duelSeconds);
    await f.arena.settle(id);
    const r = await finalize(f, id);
    expect(r.outcome).to.eq(Outcome.BWins);
    expect(r.scoreA).to.eq(model.final(0));
    expect(r.scoreB).to.eq(model.final(1));

    const m = await f.arena.getMatch(id);
    expect(m.status).to.eq(Status.Finalized);
    expect(m.outcome).to.eq(Outcome.BWins);
    expect(m.finalScores).to.deep.eq([model.final(0), model.final(1)]);

    const pa = await f.arena.getProfile(f.alice.address);
    const pb = await f.arena.getProfile(f.bob.address);
    expect(pb.wins).to.eq(1);
    expect(pb.points).to.eq(20);
    expect(pb.streak).to.eq(1);
    expect(pb.mutationsSurvived).to.eq(3);
    expect(pb.bestScore).to.eq(model.final(1) - SCORE_OFFSET);
    expect(pa.losses).to.eq(1);
    expect(pa.points).to.eq(0); // floored at zero
    expect(pa.played).to.eq(1);
    expect(pa.totalScore).to.eq(model.final(0) - SCORE_OFFSET);
  });

  it("rejects a finalize with forged values or a missing proof", async function () {
    const id = await startDuel(f, A, B);
    await playOut(f, id, ETH_UP);
    await f.arena.settle(id);
    const [o, sa, sb] = await f.arena.outcomeHandles(id);
    const res = await fhevm.publicDecrypt([o, sa, sb]);
    const scoreA = res.clearValues[sa] as bigint;
    const scoreB = res.clearValues[sb] as bigint;
    await expect(f.arena.finalize(id, Outcome.BWins, scoreA, scoreB, res.decryptionProof)).to.be.reverted;
    await expect(f.arena.finalize(id, Outcome.AWins, scoreA + 1n, scoreB, res.decryptionProof)).to.be.reverted;
    await expect(f.arena.finalize(id, Outcome.AWins, scoreA, scoreB, "0x")).to.be.reverted;
    await f.arena.finalize(id, Outcome.AWins, scoreA, scoreB, res.decryptionProof);
    await expect(f.arena.finalize(id, Outcome.AWins, scoreA, scoreB, res.decryptionProof)).to.be.revertedWithCustomError(
      f.arena,
      "WrongStatus",
    );
  });

  it("an exact tie is a draw: both stakes refunded, no fee", async function () {
    const id = await startDuel(f, A, A);
    await playOut(f, id, ETH_UP);
    await f.arena.settle(id);
    expect((await finalize(f, id)).outcome).to.eq(Outcome.Draw);
    expect(await balanceOf(f, f.alice)).to.eq(100n * USDC);
    expect(await balanceOf(f, f.bob)).to.eq(100n * USDC);
    expect(await balanceOf(f, f.treasury)).to.eq(0n);
    expect((await f.arena.getProfile(f.alice.address)).draws).to.eq(1);
  });

  it("an invalid draft loses even with a better score (the flag stayed secret all duel)", async function () {
    const id = await seat(f);
    const cheat = basket({ cWETH: 20 }); // single leg: invalid, would win on ETH_UP
    await submit(f, id, f.alice, cheat);
    await submit(f, id, f.bob, B);
    await playOut(f, id, ETH_UP);
    await f.arena.settle(id);
    const r = await finalize(f, id);
    expect(r.outcome).to.eq(Outcome.BWins);
    expect(r.scoreA).to.be.gt(r.scoreB);
  });

  it("two invalid drafts draw", async function () {
    const id = await seat(f);
    await submit(f, id, f.alice, basket({ cWETH: 20 }));
    await submit(f, id, f.bob, basket({ cZAMA: 21 }));
    await playOut(f, id, ETH_UP);
    await f.arena.settle(id);
    expect((await finalize(f, id)).outcome).to.eq(Outcome.Draw);
  });

  it("an unfunded player voids the match and everyone gets back exactly what they paid", async function () {
    // Carol never received tokens: her encrypted transfer silently moves 0
    const fresh = await deployFixture({ fund: false });
    const g = fresh;
    await g.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], NEUTRAL);
    const until = (await time.latest()) + 3600;
    await g.faucet.connect(g.alice).claim();
    await g.token.connect(g.alice).setOperator(g.arenaAddress, until);
    await g.token.connect(g.carol).setOperator(g.arenaAddress, until);
    const id = await seat(g, 1, g.alice, g.carol);
    await submit(g, id, g.alice, A);
    await submit(g, id, g.carol, B);
    await playOut(g, id, ZAMA_UP);
    await g.arena.settle(id);
    expect((await finalize(g, id)).outcome).to.eq(Outcome.Void);
    expect(await balanceOf(g, g.alice)).to.eq(100n * USDC);
    expect(await balanceOf(g, g.carol)).to.eq(0n);
    expect(await balanceOf(g, g.treasury)).to.eq(0n);
    // a void match does not touch ranks
    expect((await g.arena.getProfile(g.carol.address)).played).to.eq(0);
  });

  it("a player who never approved the arena as operator cannot take a seat", async function () {
    const g = await deployFixture({ fund: false });
    await g.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], NEUTRAL);
    const until = (await time.latest()) + 3600;
    for (const p of [g.alice, g.bob]) await g.faucet.connect(p).claim();
    await g.token.connect(g.alice).setOperator(g.arenaAddress, until);
    // Bob never approves the arena: the ERC-7984 transfer reverts, so he cannot even sit down
    await g.arena.connect(g.alice).joinTable(1);
    await expect(g.arena.connect(g.bob).joinTable(1)).to.be.reverted;
  });

  it("settle and finalize are permissionless", async function () {
    const id = await startDuel(f, A, B);
    await playOut(f, id, ETH_UP);
    await f.arena.connect(f.carol).settle(id);
    const [o, sa, sb] = await f.arena.outcomeHandles(id);
    const res = await fhevm.publicDecrypt([o, sa, sb]);
    await f.arena
      .connect(f.carol)
      .finalize(id, res.clearValues[o] as bigint, res.clearValues[sa] as bigint, res.clearValues[sb] as bigint, res.decryptionProof);
    expect((await f.arena.getMatch(id)).outcome).to.eq(Outcome.AWins);
  });

  it("settlement prices come from the last round before the end, however late settle is called", async function () {
    const id = await startDuel(f, A, B);
    await playOut(f, id, ETH_UP);
    // a huge ZAMA pump after the bell must not count
    await time.increase(30);
    await pushMoves(f, [10_000, 10_000, 30_000, 10_000, 10_000, 10_000]);
    await f.arena.settle(id);
    expect((await finalize(f, id)).outcome).to.eq(Outcome.AWins);
  });

  it("tracks streaks, best streak and history over several matches", async function () {
    for (let n = 0; n < 3; n++) {
      await pushMoves(f, [10_000, 10_000, 10_000, 10_000, 10_000, 10_000]); // reset to base prices
      const id = await startDuel(f, A, B);
      await playOut(f, id, n < 2 ? ETH_UP : ZAMA_UP);
      await f.arena.settle(id);
      await finalize(f, id);
    }
    const pa = await f.arena.getProfile(f.alice.address);
    expect(pa.wins).to.eq(2);
    expect(pa.losses).to.eq(1);
    expect(pa.streak).to.eq(0);
    expect(pa.bestStreak).to.eq(2);
    expect(pa.points).to.eq(20 + 20 - 16);
    expect((await f.arena.historyOf(f.alice.address)).length).to.eq(3);
    expect(await balanceOf(f, f.alice)).to.eq(100n * USDC + 2n * 4_500_000n - 5n * USDC);
  });

  it("works on every table", async function () {
    for (const [table, stake] of [
      [0, 1n * USDC],
      [2, 20n * USDC],
    ] as const) {
      const g = await deployFixture();
      await g.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], NEUTRAL);
      const id = await startDuel(g, A, B, table);
      await playOut(g, id, ETH_UP);
      await g.arena.settle(id);
      expect(await balanceOf(g, g.alice)).to.eq(100n * USDC - stake + (stake * 2n * 95n) / 100n);
      expect(await balanceOf(g, g.treasury)).to.eq((stake * 2n * 5n) / 100n);
    }
  });
});
