import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { BASE_PRICES, PYTH_FEEDS, deployFixture, pushPrices, type Fixture } from "./helpers";

const SOURCE = { Keeper: 0, Pyth: 1, Public: 2 };
// Pyth prices with expo -8 (and -5 for GBP, like the live feed)
const PYTH_PRICES = [172_200_000_000n, 6_140_000_000_000n, 5_970_000n, 361_200_000_000n, 131_000_000n, 118_000n];
const EXPOS = [-8, -8, -8, -8, -8, -5];

async function pythUpdate(f: Fixture, prices = PYTH_PRICES) {
  const now = await time.latest();
  const data: string[] = [];
  for (let i = 0; i < 6; i++) {
    data.push(await f.pyth.createPriceFeedUpdateData(PYTH_FEEDS[i], prices[i], 10, EXPOS[i], prices[i], 10, now, now - 1));
  }
  return data;
}

describe("ArenaPriceOracle: Pyth and public rounds", function () {
  let f: Fixture;

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    f = await deployFixture({ fund: false });
  });

  it("anyone can push a Pyth-verified round; prices are converted to 10 decimals", async function () {
    const data = await pythUpdate(f);
    await expect(f.oracle.connect(f.alice).pushPyth(data, BASE_PRICES as never, { value: 6 })).to.emit(f.oracle, "PricesPushed");
    const [id, , prices] = await f.oracle.latest();
    expect(prices).to.deep.eq([17_220_000_000_000n, 614_000_000_000_000n, 597_000_000n, 36_120_000_000_000n, 13_100_000_000n, 11_800_000_000n]);
    expect(await f.oracle.roundSource(id)).to.eq(SOURCE.Pyth);
    expect(await f.oracle.lastPythRoundPlusOne()).to.eq(id + 1n);
    expect(await f.oracle.roundPythMask(id)).to.eq(0b111111);
  });

  it("assets missing from the update take the caller's fallback, within the public bounds", async function () {
    const now = await time.latest();
    // only ETH and WBTC are in the update (e.g. the API plan covers these feeds only)
    const data = [
      await f.pyth.createPriceFeedUpdateData(PYTH_FEEDS[0], PYTH_PRICES[0], 10, -8, PYTH_PRICES[0], 10, now, now - 1),
      await f.pyth.createPriceFeedUpdateData(PYTH_FEEDS[1], PYTH_PRICES[1], 10, -8, PYTH_PRICES[1], 10, now, now - 1),
    ];
    const fallback = BASE_PRICES.map((p) => (p * 10_050n) / 10_000n); // +0.5 %
    await expect(f.oracle.pushPyth(data, fallback as never, { value: 2 })).to.be.revertedWithCustomError(f.oracle, "TooSoon");
    await time.increase(20);
    await f.oracle.pushPyth(data, fallback as never, { value: 2 });
    const [id, , prices] = await f.oracle.latest();
    expect(await f.oracle.roundPythMask(id)).to.eq(0b000011);
    expect(prices[0]).to.eq(17_220_000_000_000n); // Pyth
    expect(prices[3]).to.eq(fallback[3]); // fallback
    await time.increase(20);
    const tooFar = BASE_PRICES.map((p) => (p * 10_300n) / 10_000n);
    await expect(f.oracle.pushPyth(data, tooFar as never, { value: 2 })).to.be.reverted;
  });

  it("an update with no fresh feed at all is rejected", async function () {
    await time.increase(20);
    await expect(f.oracle.pushPyth([], BASE_PRICES as never)).to.be.revertedWithCustomError(f.oracle, "BadPythPrice");
  });

  it("refunds what exceeds the Pyth fee and rejects an unpaid update", async function () {
    const data = await pythUpdate(f);
    await expect(f.oracle.connect(f.alice).pushPyth(data, BASE_PRICES as never)).to.be.reverted;
    const before = await ethers.provider.getBalance(f.alice.address);
    const tx = await f.oracle.connect(f.alice).pushPyth(data, BASE_PRICES as never, { value: ethers.parseEther("1") });
    const r = await tx.wait();
    const after = await ethers.provider.getBalance(f.alice.address);
    expect(before - after - r!.gasUsed * r!.gasPrice).to.eq(6n); // 6 feeds x 1 wei
  });

  it("rejects stale Pyth prices", async function () {
    const data = await pythUpdate(f);
    await f.pyth.updatePriceFeeds(data, { value: 6 });
    await time.increase(200);
    // re-posting old data does not refresh: older than PYTH_MAX_AGE
    await expect(f.oracle.pushPyth(data, BASE_PRICES as never, { value: 6 })).to.be.reverted;
  });

  it("keeper rounds are tagged and still restricted to updaters", async function () {
    const [id] = await f.oracle.latest();
    expect(await f.oracle.roundSource(id)).to.eq(SOURCE.Keeper);
    await expect(f.oracle.connect(f.alice).pushPrices(BASE_PRICES as never)).to.be.revertedWithCustomError(f.oracle, "NotUpdater");
  });

  describe("public fallback", function () {
    const moved = (bps: number[]) => BASE_PRICES.map((p, i) => (p * BigInt(bps[i])) / 10_000n);

    it("accepts a bounded round after the minimum spacing", async function () {
      await time.increase(20);
      await expect(f.oracle.connect(f.bob).pushPublic(moved([10_050, 9_950, 10_100, 9_900, 10_000, 10_000]) as never)).to.emit(f.oracle, "PricesPushed");
      expect(await f.oracle.roundSource(1)).to.eq(SOURCE.Public);
    });

    it("refuses rounds pushed too soon", async function () {
      await expect(f.oracle.connect(f.bob).pushPublic(BASE_PRICES as never)).to.be.revertedWithCustomError(f.oracle, "TooSoon");
    });

    it("refuses a move above 1 % vs the last round", async function () {
      await time.increase(20);
      await expect(f.oracle.connect(f.bob).pushPublic(moved([10_101, 10_000, 10_000, 10_000, 10_000, 10_000]) as never)).to.be.revertedWithCustomError(f.oracle, "PriceJump");
    });

    it("cannot walk more than 5 % away from the last Pyth round", async function () {
      await f.oracle.pushPyth(await pythUpdate(f), BASE_PRICES as never, { value: 6 });
      let p = await f.oracle.latest().then((r) => r[2].map((x) => x));
      for (let k = 0; k < 4; k++) {
        await time.increase(21);
        p = p.map((x) => (x * 10_100n) / 10_000n);
        await f.oracle.pushPublic(p as never);
      }
      await time.increase(21);
      p = p.map((x) => (x * 10_100n) / 10_000n);
      await expect(f.oracle.pushPublic(p as never)).to.be.revertedWithCustomError(f.oracle, "PriceJump");
    });

    it("needs a first round to anchor the bounds", async function () {
      const g = await deployFixture({ fund: false });
      const empty = await (await ethers.getContractFactory("ArenaPriceOracle")).deploy(g.deployer.address, await g.pyth.getAddress(), PYTH_FEEDS as never);
      await expect(empty.pushPublic(BASE_PRICES as never)).to.be.revertedWithCustomError(empty, "NoRounds");
      void pushPrices;
    });
  });
});
