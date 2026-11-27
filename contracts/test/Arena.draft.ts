import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { fhevm } from "hardhat";
import {
  Outcome,
  Status,
  TIMING,
  USDC,
  balanceOf,
  basket,
  deployFixture,
  encryptBasket,
  finalize,
  isValid,
  seat,
  submit,
  weightsOf,
  type Fixture,
} from "./helpers";

describe("DarwinArena: encrypted draft", function () {
  let f: Fixture;

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    f = await deployFixture();
  });

  describe("validity is checked homomorphically", function () {
    const cases: [string, number[], boolean][] = [
      ["3 legs 50/30/20", basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }), true],
      ["4 legs 25 each", basket({ cWETH: 5, cWBTC: 5, cPENDLE: 5, ctGBP: 5 }), true],
      ["5 legs", basket({ cWETH: 4, cWBTC: 4, cZAMA: 4, cPENDLE: 4, cXAUt: 4 }), true],
      ["5 legs uneven 5 % steps", basket({ cWETH: 12, cWBTC: 1, cZAMA: 1, cPENDLE: 1, cXAUt: 5 }), true],
      ["2 legs 50/50", basket({ cWETH: 10, cZAMA: 10 }), true],
      ["2 legs 95/5", basket({ cWETH: 19, cZAMA: 1 }), true],
      ["1 leg at 100 %", basket({ cWETH: 20 }), false],
      ["6 legs (all assets)", [5, 3, 3, 3, 3, 3], true],
      ["sum 95 %", basket({ cWETH: 9, cWBTC: 6, cZAMA: 4 }), false],
      ["sum 105 %", basket({ cWETH: 11, cWBTC: 6, cZAMA: 4 }), false],
      ["single weight above 100 %", basket({ cWETH: 21, cWBTC: 1, cZAMA: 1 }), false],
      ["8-bit overflow attempt (255 + 21 = 276)", [255, 21, 0, 0, 0, 0], false],
      ["all zero", [0, 0, 0, 0, 0, 0], false],
    ];

    for (const [label, weights, expected] of cases) {
      it(`${expected ? "accepts" : "flags"} ${label}`, async function () {
        const id = await seat(f);
        await expect(submit(f, id, f.alice, weights)).to.emit(f.arena, "BasketSubmitted");
        expect(await isValid(f, id, f.alice)).to.eq(expected);
        // the stored basket is exactly what was submitted, visible to its owner only
        expect(await weightsOf(f, id, f.alice)).to.deep.eq(weights);
      });
    }
  });

  it("the rival cannot decrypt a basket, nor its validity flag", async function () {
    const id = await seat(f);
    await submit(f, id, f.alice, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }));
    const [h0] = await f.arena.weightHandles(id, f.alice.address);
    await expect(fhevm.userDecryptEuint(FhevmType.euint32, h0, f.arenaAddress, f.bob)).to.be.rejected;
    const v = await f.arena.validityHandle(id, f.alice.address);
    await expect(fhevm.userDecryptEbool(v, f.arenaAddress, f.bob)).to.be.rejected;
    await expect(fhevm.publicDecrypt([h0])).to.be.rejected;
  });

  it("the duel starts when both baskets are in", async function () {
    const id = await seat(f);
    await submit(f, id, f.alice, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }));
    expect((await f.arena.getMatch(id)).status).to.eq(Status.Drafting);
    await expect(submit(f, id, f.bob, basket({ cPENDLE: 10, cXAUt: 5, ctGBP: 5 }))).to.emit(f.arena, "DuelStarted");
    const m = await f.arena.getMatch(id);
    expect(m.status).to.eq(Status.Live);
    expect(m.endAt - m.startAt).to.eq(BigInt(TIMING.duelSeconds));
    expect(m.multipliers).to.deep.eq([1n, 1n, 1n, 1n, 1n, 1n]);
  });

  it("rejects outsiders, double submissions and late baskets", async function () {
    const id = await seat(f);
    await expect(submit(f, id, f.carol, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }))).to.be.revertedWithCustomError(
      f.arena,
      "NotPlayer",
    );
    await submit(f, id, f.alice, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }));
    await expect(submit(f, id, f.alice, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }))).to.be.revertedWithCustomError(
      f.arena,
      "AlreadySubmitted",
    );
    await time.increase(TIMING.draftSeconds + 1);
    await expect(submit(f, id, f.bob, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }))).to.be.revertedWithCustomError(
      f.arena,
      "DraftClosed",
    );
  });

  it("an input proof is bound to its sender: replaying another player's ciphertext fails", async function () {
    const id = await seat(f);
    const { handles, proof } = await encryptBasket(f, f.alice, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }));
    await expect(f.arena.connect(f.bob).submitBasket(id, handles, proof)).to.be.reverted;
  });

  it("cannot submit before the match is filled", async function () {
    await f.arena.connect(f.alice).joinTable(1);
    await expect(submit(f, 1n, f.alice, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }))).to.be.revertedWithCustomError(
      f.arena,
      "WrongStatus",
    );
  });

  describe("draft timeout", function () {
    it("cannot be claimed while the draft is open", async function () {
      const id = await seat(f);
      await expect(f.arena.claimDraftTimeout(id)).to.be.revertedWithCustomError(f.arena, "DraftStillOpen");
    });

    it("the absent player forfeits: winner takes the pot, fee to treasury", async function () {
      const id = await seat(f);
      await submit(f, id, f.alice, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }));
      await time.increase(TIMING.draftSeconds + 1);
      await expect(f.arena.connect(f.carol).claimDraftTimeout(id)).to.emit(f.arena, "MatchSettled");
      expect((await f.arena.getMatch(id)).forfeit).to.eq(true);
      expect(await balanceOf(f, f.alice)).to.eq(95n * USDC + 9_500_000n);
      expect(await balanceOf(f, f.bob)).to.eq(95n * USDC);
      expect(await balanceOf(f, f.treasury)).to.eq(500_000n);
      const r = await finalize(f, id);
      expect(r.outcome).to.eq(Outcome.AWins);
      const pa = await f.arena.getProfile(f.alice.address);
      const pb = await f.arena.getProfile(f.bob.address);
      expect(pa.wins).to.eq(1);
      expect(pb.losses).to.eq(1);
    });

    it("works the other way round", async function () {
      const id = await seat(f);
      await submit(f, id, f.bob, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }));
      await time.increase(TIMING.draftSeconds + 1);
      await f.arena.claimDraftTimeout(id);
      expect((await finalize(f, id)).outcome).to.eq(Outcome.BWins);
      expect(await balanceOf(f, f.bob)).to.eq(95n * USDC + 9_500_000n);
    });

    it("nobody drafted: draw, both refunded", async function () {
      const id = await seat(f);
      await time.increase(TIMING.draftSeconds + 1);
      await f.arena.claimDraftTimeout(id);
      expect((await finalize(f, id)).outcome).to.eq(Outcome.Draw);
      expect(await balanceOf(f, f.alice)).to.eq(100n * USDC);
      expect(await balanceOf(f, f.bob)).to.eq(100n * USDC);
      expect(await balanceOf(f, f.treasury)).to.eq(0n);
      expect((await f.arena.getProfile(f.alice.address)).draws).to.eq(1);
    });

    it("cannot be claimed once the duel is live", async function () {
      const id = await seat(f);
      await submit(f, id, f.alice, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }));
      await submit(f, id, f.bob, basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 }));
      await time.increase(TIMING.draftSeconds + 1);
      await expect(f.arena.claimDraftTimeout(id)).to.be.revertedWithCustomError(f.arena, "WrongStatus");
    });
  });
});
