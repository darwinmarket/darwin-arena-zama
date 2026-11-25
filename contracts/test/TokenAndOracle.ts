import { FhevmType } from "@fhevm/hardhat-plugin";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { BASE_PRICES, USDC, balanceOf, deployFixture, pushPrices, type Fixture } from "./helpers";

describe("ArenaFaucet + confidential wrapper (cUSDCMock pattern)", function () {
  let f: Fixture;

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    f = await deployFixture({ fund: false });
  });

  it("sends 100 encrypted cUSDC out of its reserve, only the holder can decrypt them", async function () {
    await expect(f.faucet.connect(f.alice).claim()).to.emit(f.faucet, "Claimed");
    expect(await balanceOf(f, f.alice)).to.eq(100n * USDC);
    // the first claim filled the reserve (one 250 chunk) and took 100 out of it
    expect(await f.faucet.reserve()).to.eq(150n * USDC);
    // the underlying sits in the wrapper, not with the player
    expect(await f.usdc.balanceOf(f.alice.address)).to.eq(0n);
    expect(await f.usdc.balanceOf(f.tokenAddress)).to.eq(250n * USDC);
    const handle = await f.token.confidentialBalanceOf(f.alice.address);
    await expect(
      fhevm.userDecryptEuint(FhevmType.euint64, handle, f.tokenAddress, f.bob), // bob has no ACL
    ).to.be.rejected;
  });

  it("enforces a cooldown per account", async function () {
    await f.faucet.connect(f.alice).claim();
    await expect(f.faucet.connect(f.alice).claim()).to.be.revertedWithCustomError(f.faucet, "FaucetCooldown");
    await f.faucet.connect(f.bob).claim(); // others are not affected
    await time.increase(3600);
    await f.faucet.connect(f.alice).claim();
    expect(await balanceOf(f, f.alice)).to.eq(200n * USDC);
  });

  it("a prefilled reserve: claims are plain confidential transfers, refilled when it runs low", async function () {
    await expect(f.faucet.refill(2)).to.emit(f.faucet, "Refilled");
    expect(await f.faucet.reserve()).to.eq(500n * USDC);
    const s = await ethers.getSigners();
    const [p1, p2, p3, p4, p5, p6] = s.slice(5, 11);
    for (const p of [p1, p2, p3, p4]) await f.faucet.connect(p).claim();
    expect(await f.faucet.reserve()).to.eq(100n * USDC);
    await expect(f.faucet.claimFor(p5.address)).to.not.emit(f.faucet, "Refilled"); // exactly empties it
    expect(await f.faucet.reserve()).to.eq(0n);
    await expect(f.faucet.claimFor(p6.address)).to.emit(f.faucet, "Refilled"); // refills itself
    expect(await f.faucet.reserve()).to.eq(150n * USDC);
    for (const p of [p1, p5, p6]) expect(await balanceOf(f, p)).to.eq(100n * USDC);
  });

  it("with a zero cooldown, an account may claim as often as it likes", async function () {
    const free = await (await ethers.getContractFactory("ArenaFaucet")).deploy(f.tokenAddress, 100n * USDC, 0, 1000n * USDC);
    for (let i = 0; i < 3; i++) await free.connect(f.alice).claim();
    expect(await balanceOf(f, f.alice)).to.eq(300n * USDC);
  });

  it("wraps like Zama's wrappers: 6 decimals, rate 1 for a 6-decimal underlying", async function () {
    expect(await f.token.decimals()).to.eq(6);
    expect(await f.token.rate()).to.eq(1n);
    expect(await f.token.underlying()).to.eq(await f.usdc.getAddress());
    expect(await f.token.symbol()).to.eq("cUSDCMock");
  });

  it("anyone can also wrap manually (approve + wrap)", async function () {
    await f.usdc.mint(f.bob.address, 7n * USDC);
    await f.usdc.connect(f.bob).approve(f.tokenAddress, 7n * USDC);
    await f.token.connect(f.bob).wrap(f.bob.address, 7n * USDC);
    expect(await balanceOf(f, f.bob)).to.eq(7n * USDC);
  });

  it("the mock underlying caps a single mint at 1,000,000 tokens", async function () {
    await expect(f.usdc.mint(f.bob.address, 1_000_001n * USDC)).to.be.revertedWithCustomError(f.usdc, "MaxMintExceeded");
  });

  it("an 8-decimal underlying (WBTC mirror) wraps at rate 100 into 6 decimals", async function () {
    const { ethers } = await import("hardhat");
    const wbtc = await (await ethers.getContractFactory("MintableERC20Mock")).deploy("Wrapped BTC", "WBTC", 8);
    const cwbtc = await (await ethers.getContractFactory("ConfidentialTokenWrapper")).deploy(await wbtc.getAddress(), "Confidential WBTC", "cWBTC");
    expect(await cwbtc.decimals()).to.eq(6);
    expect(await cwbtc.rate()).to.eq(100n);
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
