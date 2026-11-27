import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { fhevm } from "hardhat";
import {
  BASE_PRICES,
  ZAMA,
  WBTC,
  Kind,
  WETH,
  ScoreModel,
  TIMING,
  PENDLE,
  at,
  basket,
  deployFixture,
  encryptBasket,
  pushMoves,
  rebalance,
  revealAndApply,
  scoreOf,
  startDuel,
  weightsOf,
  type Fixture,
} from "./helpers";

const A = basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }); // 50 / 30 / 20
const B = basket({ cZAMA: 10, cPENDLE: 6, cWETH: 4 }); // 50 / 30 / 20
const FLAT = [10_000, 10_000, 10_000, 10_000, 10_000, 10_000];

async function lead(f: Fixture, id: bigint): Promise<number> {
  const h = await f.arena.leadHandle(id);
  return Number(await fhevm.publicDecryptEuint(FhevmType.euint8, h));
}

describe("DarwinArena: duel", function () {
  let f: Fixture;

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    f = await deployFixture();
  });

  describe("homomorphic scoring", function () {
    it("accumulates weight x return into encrypted pos / neg per player", async function () {
      // DOUBLE on TGBP: nobody holds it, so it does not affect the scores
      await f.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], [5, 5, 5]);
      const id = await startDuel(f, A, B);
      const model = new ScoreModel([A, B], BASE_PRICES);

      await at(f, id, 30);
      const p1 = await pushMoves(f, [10_150, 9_900, 10_500, 9_700, 10_000, 10_000]); // WETH +1.5 %, WBTC -1 %, ZAMA +5 %, PENDLE -3 %
      await at(f, id, TIMING.mutationOffsets[0]);
      await revealAndApply(f, id);
      model.accrue(p1);

      const sa = await scoreOf(f, id, f.alice);
      const sb = await scoreOf(f, id, f.bob);
      expect(sa).to.deep.eq({ pos: model.pos[0], neg: model.neg[0] });
      expect(sb).to.deep.eq({ pos: model.pos[1], neg: model.neg[1] });
      // Alice: 10*15000 + 4*50000 - 6*10000 = 290000 -> +1.45 %
      expect(sa.pos - sa.neg).to.eq(290_000n);
      // Bob: 10*50000 + 4*15000 (cPENDLE flat) = 560000 -> +2.80 %
      expect(sb.pos - sb.neg).to.eq(560_000n);
    });

    it("a player cannot decrypt the rival's score", async function () {
      await f.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], [5, 5, 5]);
      const id = await startDuel(f, A, B);
      await at(f, id, 30);
      await pushMoves(f, [10_150, 9_900, 10_500, 9_700, 10_000, 10_000]);
      await at(f, id, TIMING.mutationOffsets[0]);
      await revealAndApply(f, id);
      const [pos] = await f.arena.scoreHandles(id, f.alice.address);
      await expect(fhevm.userDecryptEuint(FhevmType.euint32, pos, f.arenaAddress, f.bob)).to.be.rejected;
    });

    it("clamps a single segment return to +/-20 %", async function () {
      await f.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], [5, 5, 5]);
      const id = await startDuel(f, A, B);
      await at(f, id, 30);
      await pushMoves(f, [20_000, 10_000, 10_000, 10_000, 10_000, 10_000]); // WETH +100 %
      await at(f, id, TIMING.mutationOffsets[0]);
      await revealAndApply(f, id);
      expect((await scoreOf(f, id, f.alice)).pos).to.eq(10n * 200_000n);
    });

    it("publishes a coarse leader beacon at each mutation", async function () {
      await f.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], [5, 5, 5]);
      const id = await startDuel(f, A, B);
      await at(f, id, 30);
      await pushMoves(f, [10_300, 10_000, 9_000, 10_000, 10_000, 10_000]); // WETH up, ZAMA down: Alice leads
      await at(f, id, TIMING.mutationOffsets[0]);
      await expect(revealAndApply(f, id)).to.not.be.rejected;
      expect(await lead(f, id)).to.eq(1);

      await pushMoves(f, [10_300, 10_000, 12_000, 10_000, 10_000, 10_000]); // ZAMA rips: Bob leads
      await at(f, id, TIMING.mutationOffsets[1]);
      await revealAndApply(f, id);
      expect(await lead(f, id)).to.eq(2);
    });

    it("reports a tie when baskets are identical", async function () {
      await f.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], [5, 5, 5]);
      const id = await startDuel(f, A, A);
      await at(f, id, 30);
      await pushMoves(f, [10_300, 9_000, 10_100, 10_000, 10_000, 10_000]);
      await at(f, id, TIMING.mutationOffsets[0]);
      await revealAndApply(f, id);
      expect(await lead(f, id)).to.eq(0);
    });
  });

  describe("mutations", function () {
    it("are all decryptable from the lock, during the grid, and only applied at their time", async function () {
      const id = await startDuel(f, A, B);
      const m0 = await f.arena.getMatch(id);
      expect(m0.mutationsRevealed).to.eq(3);
      expect(m0.startAt - BigInt(await time.latest())).to.be.closeTo(BigInt(TIMING.gridSeconds), 1n);
      for (let k = 0; k < 3; k++) {
        const [kh, ah] = await f.arena.mutationHandles(id, k);
        const r = await fhevm.publicDecrypt([kh, ah]);
        expect(Number(r.clearValues[kh])).to.be.within(0, 2);
      }
      const [kindH, assetH] = await f.arena.mutationHandles(id, 0);
      const res = await fhevm.publicDecrypt([kindH, assetH]);
      const kind = res.clearValues[kindH] as bigint;
      const asset = res.clearValues[assetH] as bigint;
      // known ahead, but not applied before its time
      await expect(f.arena.applyMutation(id, kind, asset, res.decryptionProof)).to.be.revertedWithCustomError(f.arena, "MutationNotDue");
      // a player can rebalance once the race is on, between the announcement and the mutation
      await at(f, id, 1);
      await rebalance(f, id, f.alice, B);
      await at(f, id, TIMING.mutationOffsets[0]);
      await expect(f.arena.applyMutation(id, kind, asset, res.decryptionProof)).to.emit(f.arena, "MutationApplied");
      const m = await f.arena.getMatch(id);
      expect(m.mutationsApplied).to.eq(1);
      expect(m.mutationKinds[0]).to.eq(kind);
      expect(m.mutationAssets[0]).to.eq(asset);
    });

    it("skip price moves made on the grid: scores count from the green light", async function () {
      const id = await startDuel(f, A, B);
      await pushMoves(f, [11_000, 10_000, 10_000, 10_000, 10_000, 10_000]); // +10 % WETH, on the grid
      await at(f, id, 5);
      await pushMoves(f, [11_000, 10_000, 10_000, 10_000, 10_000, 10_000]); // flat since the start
      await at(f, id, 10);
      await rebalance(f, id, f.alice, A); // checkpoint
      const sa = await scoreOf(f, id, f.alice);
      expect(sa.pos).to.eq(0n);
      expect(sa.neg).to.eq(0n);
    });

    it("an idle oracle's old price is not the start price: the race counts from the first fresh round", async function () {
      // the last round is far older than the green light (no game for a while)
      await time.increase(3_000);
      const id = await startDuel(f, A, B, 1, { idleOracle: true });
      await at(f, id, 5);
      await pushMoves(f, [9_900, 10_000, 10_000, 10_000, 10_000, 10_000]); // first round of the race: WETH -1 % vs the idle price
      await at(f, id, 10);
      await rebalance(f, id, f.alice, A); // checkpoint: nothing moved since the first fresh round
      let sa = await scoreOf(f, id, f.alice);
      expect(sa.pos).to.eq(0n);
      expect(sa.neg).to.eq(0n);
      await at(f, id, 30);
      await pushMoves(f, [10_098, 10_000, 10_000, 10_000, 10_000, 10_000]); // WETH +2 % from the first fresh round
      await at(f, id, TIMING.mutationOffsets[0]);
      await revealAndApply(f, id);
      sa = await scoreOf(f, id, f.alice);
      expect(sa.pos - sa.neg).to.eq(10n * 20_000n);
    });

    it("no rebalance on the grid, before the green light", async function () {
      const id = await startDuel(f, A, B);
      const { handles, proof } = await encryptBasket(f, f.alice, B);
      await expect(f.arena.connect(f.alice).rebalance(id, handles, proof)).to.be.revertedWithCustomError(f.arena, "DuelNotStarted");
    });

    it("cannot be applied with forged values", async function () {
      await f.arena.forceMutations([Kind.Double, Kind.Freeze, Kind.Swap], [WETH, WBTC, ZAMA]);
      const id = await startDuel(f, A, B);
      await at(f, id, TIMING.mutationOffsets[0]);
      const [kh, ah] = await f.arena.mutationHandles(id, 0);
      const res = await fhevm.publicDecrypt([kh, ah]);
      // claim a SWAP on PENDLE instead of the committed DOUBLE on WETH
      await expect(f.arena.applyMutation(id, Kind.Swap, PENDLE, res.decryptionProof)).to.be.reverted;
      await f.arena.applyMutation(id, Kind.Double, WETH, res.decryptionProof);
    });

    it("random draws stay within bounds across many matches", async function () {
      for (let n = 0; n < 4; n++) {
        const [a, b] = n % 2 ? [f.alice, f.bob] : [f.bob, f.alice];
        await f.arena.connect(a).joinTable(0);
        const id = await f.arena.matchCount();
        await f.arena.connect(b).joinTable(0);
        for (let k = 0; k < 3; k++) {
          const [kh, ah] = await f.arena.mutationHandles(id, k);
          // decrypt through the mock debugger (test only): values are in range
          const kind = await fhevm.debugger.decryptEuint(FhevmType.euint16, kh);
          const asset = await fhevm.debugger.decryptEuint(FhevmType.euint16, ah);
          expect(Number(kind)).to.be.within(0, 2);
          expect(Number(asset)).to.be.within(0, 5);
        }
      }
    });

    it("DOUBLE doubles an asset's weight in the score from its scheduled time", async function () {
      await f.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], [WETH, 5, 5]);
      const id = await startDuel(f, A, B);
      const model = new ScoreModel([A, B], BASE_PRICES);
      await at(f, id, 30);
      const p1 = await pushMoves(f, [10_100, ...FLAT.slice(1)]);
      await at(f, id, TIMING.mutationOffsets[0]);
      expect(await revealAndApply(f, id)).to.deep.eq({ kind: Kind.Double, asset: WETH });
      model.accrue(p1);
      model.mult[WETH] = 2n;
      expect((await f.arena.getMatch(id)).multipliers[WETH]).to.eq(2n);

      await at(f, id, 100);
      const p2 = await pushMoves(f, [10_300, ...FLAT.slice(1)]);
      await at(f, id, TIMING.mutationOffsets[1]);
      await revealAndApply(f, id);
      model.accrue(p2);
      expect(await scoreOf(f, id, f.alice)).to.deep.eq({ pos: model.pos[0], neg: model.neg[0] });
      expect(await scoreOf(f, id, f.bob)).to.deep.eq({ pos: model.pos[1], neg: model.neg[1] });
    });

    it("FREEZE excludes the asset's move for 30 s, then it counts again", async function () {
      await f.arena.forceMutations([Kind.Freeze, Kind.Double, Kind.Double], [ZAMA, 5, 5]);
      const id = await startDuel(f, A, B);
      const model = new ScoreModel([A, B], BASE_PRICES);
      await at(f, id, TIMING.mutationOffsets[0] - 5);
      const p1 = await pushMoves(f, [10_000, 10_000, 10_200, ...FLAT.slice(3)]); // ZAMA +2 % before the freeze
      await at(f, id, TIMING.mutationOffsets[0]);
      expect(await revealAndApply(f, id)).to.deep.eq({ kind: Kind.Freeze, asset: ZAMA });
      model.accrue(p1);
      const m = await f.arena.getMatch(id);
      expect(m.frozenAsset).to.eq(ZAMA);
      expect(m.frozenUntil).to.eq(m.startAt + BigInt(TIMING.mutationOffsets[0] + TIMING.freezeSeconds));

      await at(f, id, 70);
      const p2 = await pushMoves(f, [10_000, 10_000, 15_000, ...FLAT.slice(3)]); // ZAMA +47 % while frozen
      model.accrue(p2, ZAMA);
      await at(f, id, 120);
      const p3 = await pushMoves(f, [10_000, 10_000, 14_000, ...FLAT.slice(3)]); // after the freeze: counts
      model.accrue(p3);
      await at(f, id, TIMING.mutationOffsets[1]);
      await revealAndApply(f, id); // checkpoint splits the segment at frozenUntil
      expect((await f.arena.getMatch(id)).frozenAsset).to.eq(255);
      expect(await scoreOf(f, id, f.alice)).to.deep.eq({ pos: model.pos[0], neg: model.neg[0] });
      expect(await scoreOf(f, id, f.bob)).to.deep.eq({ pos: model.pos[1], neg: model.neg[1] });
    });

    it("SWAP exchanges the players' encrypted weights in one asset", async function () {
      await f.arena.forceMutations([Kind.Swap, Kind.Double, Kind.Double], [WETH, 5, 5]);
      const id = await startDuel(f, A, B);
      await at(f, id, TIMING.mutationOffsets[0]);
      expect(await revealAndApply(f, id)).to.deep.eq({ kind: Kind.Swap, asset: WETH });
      const wa = await weightsOf(f, id, f.alice);
      const wb = await weightsOf(f, id, f.bob);
      expect(wa[WETH]).to.eq(B[WETH]);
      expect(wb[WETH]).to.eq(A[WETH]);
      expect(wa[WBTC]).to.eq(A[WBTC]); // other legs untouched
      expect(wb[ZAMA]).to.eq(B[ZAMA]);
    });
  });

  describe("rebalances", function () {
    beforeEach(async function () {
      await f.arena.forceMutations([Kind.Freeze, Kind.Double, Kind.Double], [WETH, 5, 5]);
    });

    it("replace the basket with fresh encrypted weights, checkpointing first", async function () {
      const id = await startDuel(f, A, B);
      const model = new ScoreModel([A, B], BASE_PRICES);
      await at(f, id, 20);
      const p1 = await pushMoves(f, [10_100, 9_900, ...FLAT.slice(2)]);
      const next = basket({ cPENDLE: 10, cXAUt: 5, ctGBP: 5 });
      await expect(rebalance(f, id, f.alice, next)).to.emit(f.arena, "Rebalanced").withArgs(id, f.alice.address, 1);
      model.accrue(p1);
      expect(await weightsOf(f, id, f.alice)).to.deep.eq(next);
      model.weights[0] = next;
      await at(f, id, 40);
      const p2 = await pushMoves(f, [10_100, 9_900, 10_000, 10_500, 10_100, 9_800]);
      await at(f, id, TIMING.mutationOffsets[0]);
      await revealAndApply(f, id);
      model.accrue(p2, WETH); // WETH frozen from t=60 but no round after that yet
      expect(await scoreOf(f, id, f.alice)).to.deep.eq({ pos: model.pos[0], neg: model.neg[0] });
      expect(await scoreOf(f, id, f.bob)).to.deep.eq({ pos: model.pos[1], neg: model.neg[1] });
    });

    it("an invalid rebalance silently keeps the previous basket", async function () {
      const id = await startDuel(f, A, B);
      await at(f, id, 1); // past the grid
      await rebalance(f, id, f.alice, basket({ cWETH: 20 })); // 1 leg: invalid
      expect(await weightsOf(f, id, f.alice)).to.deep.eq(A);
      expect((await f.arena.getMatch(id)).rebalances[0]).to.eq(1); // still consumed
    });

    it("are limited to two per player", async function () {
      const id = await startDuel(f, A, B);
      await at(f, id, 1); // past the grid
      await rebalance(f, id, f.alice, B);
      await rebalance(f, id, f.alice, A);
      await expect(rebalance(f, id, f.alice, B)).to.be.revertedWithCustomError(f.arena, "NoRebalanceLeft");
      await rebalance(f, id, f.bob, A); // Bob still has his own
    });

    it("cannot move a frozen asset", async function () {
      const id = await startDuel(f, A, B);
      await at(f, id, TIMING.mutationOffsets[0]);
      await revealAndApply(f, id); // WETH frozen
      // Alice tries to dump WETH (50 %) into PENDLE; WETH weight is pinned to 10, so the basket sums
      // to 30 units -> invalid -> nothing changes.
      await rebalance(f, id, f.alice, basket({ cPENDLE: 10, cWBTC: 6, cZAMA: 4 }));
      expect(await weightsOf(f, id, f.alice)).to.deep.eq(A);
      // Keeping WETH and moving the rest works
      const ok = basket({ cWETH: 10, cPENDLE: 5, ctGBP: 5 });
      await rebalance(f, id, f.alice, ok);
      expect(await weightsOf(f, id, f.alice)).to.deep.eq(ok);
    });

    it("still go through while a due mutation waits for its KMS proof", async function () {
      const id = await startDuel(f, A, B);
      await at(f, id, TIMING.mutationOffsets[0]);
      await rebalance(f, id, f.alice, B);
      await revealAndApply(f, id);
      expect((await f.arena.getMatch(id)).mutationsApplied).to.eq(1);
      expect(await weightsOf(f, id, f.alice)).to.not.deep.eq(A);
    });

    it("are only for players, and only during the duel", async function () {
      const id = await startDuel(f, A, B);
      await at(f, id, 1); // past the grid
      await expect(rebalance(f, id, f.carol, B)).to.be.revertedWithCustomError(f.arena, "NotPlayer");
      for (let k = 0; k < 3; k++) {
        await at(f, id, TIMING.mutationOffsets[k]);
        await revealAndApply(f, id);
      }
      await at(f, id, TIMING.duelSeconds);
      await expect(rebalance(f, id, f.alice, B)).to.be.revertedWithCustomError(f.arena, "DuelOver");
    });
  });

  it("rival basket handles reveal nothing: the SWAP is the only designed peek", async function () {
    const id = await startDuel(f, A, B);
    await time.increase(1);
    const hb = await f.arena.weightHandles(id, f.bob.address);
    for (const h of hb) {
      await expect(fhevm.userDecryptEuint(FhevmType.euint32, h, f.arenaAddress, f.alice)).to.be.rejected;
    }
  });
});

/** Apply a mutation whose reveal was already sent. */
async function revealApplyRevealed(f: Fixture, id: bigint) {
  const m = await f.arena.getMatch(id);
  const [kh, ah] = await f.arena.mutationHandles(id, Number(m.mutationsApplied));
  const res = await fhevm.publicDecrypt([kh, ah]);
  const kind = res.clearValues[kh] as bigint;
  const asset = res.clearValues[ah] as bigint;
  await f.arena.applyMutation(id, kind, asset, res.decryptionProof);
  return { kind: Number(kind), asset: Number(asset) };
}
