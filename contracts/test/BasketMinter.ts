import { FhevmType } from "@fhevm/hardhat-plugin";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import type { BasketMinter, ConfidentialTokenWrapper } from "../types";
import {
  ASSETS,
  Kind,
  Outcome,
  TIMING,
  at,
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
// base units of each confidential token per 5 % of the basket
const UNITS = [290n, 8n, 8_375_000n, 138n, 381_679n, 423_728n];
const RESERVE = 1_000_000_000_000n;

describe("BasketMinter: mint the winning basket as Zama confidential tokens", function () {
  let f: Fixture;
  let minter: BasketMinter;
  let tokens: ConfidentialTokenWrapper[];

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    f = await deployFixture();
    await f.arena.forceMutations([Kind.Double, Kind.Double, Kind.Double], [5, 5, 5]);
    tokens = [];
    for (const symbol of ASSETS) {
      const u = await (await ethers.getContractFactory("MintableERC20Mock")).deploy(symbol.slice(1), symbol.slice(1), 6);
      const w = (await (await ethers.getContractFactory("ConfidentialTokenWrapper")).deploy(await u.getAddress(), `Confidential ${symbol}`, symbol)) as ConfidentialTokenWrapper;
      tokens.push(w);
    }
    minter = (await (await ethers.getContractFactory("BasketMinter")).deploy(
      f.deployer.address,
      f.arenaAddress,
      (await Promise.all(tokens.map((t) => t.getAddress()))) as [string, string, string, string, string, string],
      UNITS as [bigint, bigint, bigint, bigint, bigint, bigint],
    )) as BasketMinter;
    const minterAddress = await minter.getAddress();
    // reserves: mint the public underlyings and wrap them to the minter
    for (const t of tokens) {
      const u = await ethers.getContractAt("MintableERC20Mock", await t.underlying());
      await u.mint(f.deployer.address, RESERVE);
      await u.approve(await t.getAddress(), RESERVE);
      await t.wrap(minterAddress, RESERVE);
    }
    await f.arena.setBasketMinter(minterAddress);
  });

  async function playAndFinalize(id: bigint, moves = ETH_UP) {
    await at(f, id, 30);
    await pushMoves(f, moves);
    for (let k = 0; k < 3; k++) {
      await at(f, id, TIMING.mutationOffsets[k]);
      await revealAndApply(f, id);
    }
    await at(f, id, TIMING.duelSeconds);
    await f.arena.settle(id);
    return finalize(f, id);
  }

  async function holdings(who: HardhatEthersSigner): Promise<bigint[]> {
    const out: bigint[] = [];
    for (const t of tokens) {
      const h = await t.confidentialBalanceOf(who.address);
      out.push(h === ethers.ZeroHash ? 0n : await fhevm.userDecryptEuint(FhevmType.euint64, h, await t.getAddress(), who));
    }
    return out;
  }

  it("only the owner sets the minter on the arena", async function () {
    await expect(f.arena.connect(f.alice).setBasketMinter(f.alice.address)).to.be.revertedWithCustomError(f.arena, "OwnableUnauthorizedAccount");
  });

  it("the winner receives each token in proportion to their encrypted weights", async function () {
    const id = await startDuel(f, A, B);
    expect((await playAndFinalize(id)).outcome).to.eq(Outcome.AWins);
    await expect(minter.connect(f.alice).mintBasket(id)).to.emit(minter, "BasketMinted").withArgs(id, f.alice.address);
    const got = await holdings(f.alice);
    expect(got).to.deep.eq(A.map((w, i) => BigInt(w) * UNITS[i]));
  });

  it("the loser cannot mint, nor can the winner twice", async function () {
    const id = await startDuel(f, A, B);
    await playAndFinalize(id);
    await expect(minter.connect(f.bob).mintBasket(id)).to.be.revertedWithCustomError(minter, "NotWinner");
    await minter.connect(f.alice).mintBasket(id);
    await expect(minter.connect(f.alice).mintBasket(id)).to.be.revertedWithCustomError(minter, "AlreadyMinted");
  });

  it("no basket for a draw, an unfinished duel or an outsider", async function () {
    const id = await startDuel(f, A, A);
    await expect(minter.connect(f.alice).mintBasket(id)).to.be.revertedWithCustomError(minter, "NotWinner");
    expect((await playAndFinalize(id)).outcome).to.eq(Outcome.Draw);
    await expect(minter.connect(f.alice).mintBasket(id)).to.be.revertedWithCustomError(minter, "NotWinner");
    await expect(minter.connect(f.carol).mintBasket(id)).to.be.revertedWithCustomError(minter, "NotWinner");
  });

  it("no basket for a win by forfeit", async function () {
    const id = await seat(f);
    await submit(f, id, f.alice, A);
    await time.increase(TIMING.draftSeconds + 1);
    await f.arena.claimDraftTimeout(id);
    expect((await finalize(f, id)).outcome).to.eq(Outcome.AWins);
    await expect(minter.connect(f.alice).mintBasket(id)).to.be.revertedWithCustomError(minter, "NotWinner");
  });

  it("the minter gets ACL on the winner's weights only", async function () {
    const id = await startDuel(f, A, B);
    await playAndFinalize(id);
    const minterAddress = await minter.getAddress();
    const acl = await ethers.getContractAt(["function isAllowed(bytes32,address) view returns (bool)"], (await fhevm.getRelayerMetadata()).ACLAddress);
    for (const h of await f.arena.weightHandles(id, f.alice.address)) expect(await acl.isAllowed(h, minterAddress)).to.eq(true);
    for (const h of await f.arena.weightHandles(id, f.bob.address)) expect(await acl.isAllowed(h, minterAddress)).to.eq(false);
  });

  it("the owner can re-price the basket", async function () {
    await expect(minter.connect(f.alice).setUnitAmounts([1, 1, 1, 1, 1, 1])).to.be.revertedWithCustomError(minter, "OwnableUnauthorizedAccount");
    await minter.setUnitAmounts([1, 2, 3, 4, 5, 6]);
    expect(await minter.unitAmounts()).to.deep.eq([1n, 2n, 3n, 4n, 5n, 6n]);
  });
});
