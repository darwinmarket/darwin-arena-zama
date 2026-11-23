import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { fhevm } from "hardhat";
import { BASE_PRICES, USDC, balanceOf, deployFixture, pushPrices, type Fixture } from "./helpers";

describe("ConfidentialUSDC", function () {
  let f: Fixture;

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    f = await deployFixture({ fund: false });
  });

  it("faucet mints 100 encrypted cUSDC only the holder can decrypt", async function () {
    await f.token.connect(f.alice).faucet();
    expect(await balanceOf(f, f.alice)).to.eq(100n * USDC);
    const handle = await f.token.confidentialBalanceOf(f.alice.address);
    await expect(
      fhevm.userDecryptEuint(FhevmType.euint64, handle, f.tokenAddress, f.bob), // bob has no ACL
    ).to.be.rejected;
  });

  it("faucet enforces a cooldown", async function () {
    await f.token.connect(f.alice).faucet();
    await expect(f.token.connect(f.alice).faucet()).to.be.revertedWithCustomError(f.token, "FaucetCooldown");
    await time.increase(3600);
    await f.token.connect(f.alice).faucet();
    expect(await balanceOf(f, f.alice)).to.eq(200n * USDC);
  });

  it("only the owner can mint", async function () {
    await expect(f.token.connect(f.alice).mint(f.alice.address, 1)).to.be.revertedWithCustomError(
      f.token,
      "OwnableUnauthorizedAccount",
    );
    await f.token.mint(f.bob.address, 7n * USDC);
    expect(await balanceOf(f, f.bob)).to.eq(7n * USDC);
  });

  it("uses 6 decimals and the cUSDC symbol", async function () {
    expect(await f.token.decimals()).to.eq(6);
    expect(await f.token.symbol()).to.eq("cUSDC");
  });
});

describe("ArenaPriceOracle", function () {
  let f: Fixture;

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    f = await deployFixture({ fund: false });
  });

  it("stores rounds and exposes the latest one", async function () {
    const [roundId, , prices] = await f.oracle.latest();
    expect(roundId).to.eq(0n);
    expect(prices.map((p) => p)).to.deep.eq(BASE_PRICES);
  });

  it("rejects non-updaters and zero prices", async function () {
    await expect(
      f.oracle.connect(f.alice).pushPrices(BASE_PRICES as unknown as [bigint, bigint, bigint, bigint, bigint, bigint]),
    ).to.be.revertedWithCustomError(f.oracle, "NotUpdater");
    const bad = [...BASE_PRICES];
    bad[3] = 0n;
    await expect(pushPrices(f, bad)).to.be.revertedWithCustomError(f.oracle, "ZeroPrice");
  });

  it("only the owner manages updaters", async function () {
    await expect(f.oracle.connect(f.alice).setUpdater(f.alice.address, true)).to.be.revertedWithCustomError(
      f.oracle,
      "OwnableUnauthorizedAccount",
    );
    await f.oracle.setUpdater(f.alice.address, true);
    await f.oracle.connect(f.alice).pushPrices(BASE_PRICES as unknown as [bigint, bigint, bigint, bigint, bigint, bigint]);
    expect(await f.oracle.roundCount()).to.eq(2n);
  });

  it("finds the last round at or before a timestamp", async function () {
    const [t0] = await f.oracle.getRound(0);
    await time.increase(20);
    await pushPrices(f, BASE_PRICES);
    await time.increase(20);
    await pushPrices(f, BASE_PRICES);
    const [t2] = await f.oracle.getRound(2);
    expect(await f.oracle.roundAtOrBefore(t0)).to.eq(0n);
    expect(await f.oracle.roundAtOrBefore(t0 + 19n)).to.eq(0n);
    expect(await f.oracle.roundAtOrBefore(t0 + 21n)).to.eq(1n);
    expect(await f.oracle.roundAtOrBefore(t2 + 1000n)).to.eq(2n);
    await expect(f.oracle.roundAtOrBefore(t0 - 1n)).to.be.revertedWithCustomError(f.oracle, "NoRoundBefore");
  });
});
