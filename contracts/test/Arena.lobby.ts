import { expect } from "chai";
import { fhevm } from "hardhat";
import { Status, USDC, balanceOf, deployFixture, seat, type Fixture } from "./helpers";

describe("DarwinArena: lobby", function () {
  let f: Fixture;

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    f = await deployFixture();
  });

  it("exposes the three tables", async function () {
    expect(await f.arena.tableStakes()).to.deep.eq([1n * USDC, 5n * USDC, 20n * USDC]);
    expect(await f.arena.tableStake(2)).to.eq(20n * USDC);
    await expect(f.arena.tableStake(3)).to.be.revertedWithCustomError(f.arena, "InvalidTable");
  });

  it("first player opens a match and pays the stake confidentially", async function () {
    await expect(f.arena.connect(f.alice).joinTable(1)).to.emit(f.arena, "MatchCreated").withArgs(1n, 1, f.alice.address);
    const m = await f.arena.getMatch(1);
    expect(m.status).to.eq(Status.Open);
    expect(m.players[0]).to.eq(f.alice.address);
    expect(await f.arena.openMatchOfTable(1)).to.eq(1n);
    expect(await balanceOf(f, f.alice)).to.eq(95n * USDC);
  });

  it("second player joins the waiting match and the draft clock starts", async function () {
    const id = await seat(f, 1);
    const m = await f.arena.getMatch(id);
    expect(m.status).to.eq(Status.Drafting);
    expect(m.players[1]).to.eq(f.bob.address);
    expect(m.draftDeadline).to.be.gt(0n);
    expect(await f.arena.openMatchOfTable(1)).to.eq(0n);
    expect(await balanceOf(f, f.bob)).to.eq(95n * USDC);
    expect(await f.arena.historyOf(f.alice.address)).to.deep.eq([id]);
    expect(await f.arena.historyOf(f.bob.address)).to.deep.eq([id]);
  });

  it("tables are matched independently", async function () {
    await f.arena.connect(f.alice).joinTable(0);
    await f.arena.connect(f.bob).joinTable(2);
    expect(await f.arena.openMatchOfTable(0)).to.eq(1n);
    expect(await f.arena.openMatchOfTable(2)).to.eq(2n);
    await f.arena.connect(f.carol).joinTable(2);
    expect((await f.arena.getMatch(2)).players[1]).to.eq(f.carol.address);
    expect(await balanceOf(f, f.carol)).to.eq(80n * USDC);
  });

  it("a player cannot match against themselves", async function () {
    await f.arena.connect(f.alice).joinTable(1);
    await expect(f.arena.connect(f.alice).joinTable(1)).to.be.revertedWithCustomError(f.arena, "AlreadyWaiting");
  });

  it("rejects unknown tables", async function () {
    await expect(f.arena.connect(f.alice).joinTable(3)).to.be.revertedWithCustomError(f.arena, "InvalidTable");
  });

  it("mutations are committed encrypted when the match fills and nobody can decrypt them", async function () {
    const id = await seat(f, 1);
    for (let k = 0; k < 3; k++) {
      const [kind, asset] = await f.arena.mutationHandles(id, k);
      expect(kind).to.not.eq("0x" + "0".repeat(64));
      expect(asset).to.not.eq("0x" + "0".repeat(64));
      // Not publicly decryptable before reveal
      await expect(fhevm.publicDecrypt([kind])).to.be.rejected;
    }
  });

  it("the creator can cancel an open match and is refunded", async function () {
    await f.arena.connect(f.alice).joinTable(1);
    await expect(f.arena.connect(f.bob).cancel(1)).to.be.revertedWithCustomError(f.arena, "NotPlayer");
    await expect(f.arena.connect(f.alice).cancel(1)).to.emit(f.arena, "MatchCancelled");
    expect((await f.arena.getMatch(1)).status).to.eq(Status.Cancelled);
    expect(await f.arena.openMatchOfTable(1)).to.eq(0n);
    expect(await balanceOf(f, f.alice)).to.eq(100n * USDC);
    // the table is free again
    await f.arena.connect(f.bob).joinTable(1);
    expect(await f.arena.openMatchOfTable(1)).to.eq(2n);
  });

  it("a filled match cannot be cancelled", async function () {
    const id = await seat(f, 1);
    await expect(f.arena.connect(f.alice).cancel(id)).to.be.revertedWithCustomError(f.arena, "WrongStatus");
  });

  it("players set a public nickname (max 24 bytes)", async function () {
    await expect(f.arena.connect(f.alice).setName("alice.darwin")).to.emit(f.arena, "NameSet");
    expect((await f.arena.getProfile(f.alice.address)).name).to.eq("alice.darwin");
    await expect(f.arena.connect(f.alice).setName("x".repeat(25))).to.be.revertedWithCustomError(f.arena, "NameTooLong");
  });

  it("only the owner can change the treasury", async function () {
    await expect(f.arena.connect(f.alice).setTreasury(f.alice.address)).to.be.revertedWithCustomError(
      f.arena,
      "OwnableUnauthorizedAccount",
    );
    await f.arena.setTreasury(f.carol.address);
    expect(await f.arena.treasury()).to.eq(f.carol.address);
  });

  it("rejects inconsistent timing at deployment", async function () {
    const { ethers } = await import("hardhat");
    const factory = await ethers.getContractFactory("DarwinArena");
    const bad = { draftSeconds: 60, duelSeconds: 300, freezeSeconds: 30, settleGrace: 60, mutationOffsets: [60, 80, 240] };
    await expect(
      factory.deploy(f.deployer.address, f.tokenAddress, await f.oracle.getAddress(), f.treasury.address, [1, 2, 3], bad),
    ).to.be.revertedWithCustomError(factory, "InvalidTiming");
  });
});
