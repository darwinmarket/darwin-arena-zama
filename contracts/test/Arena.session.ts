import { FhevmType } from "@fhevm/hardhat-plugin";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import {
  Outcome,
  STAKES,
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
  scoreOf,
  weightsOf,
  type Fixture,
} from "./helpers";

// v8: one signature per match. The stake is a confidentialTransferAndCall to the arena carrying
// (table, session); the session key then plays the player's seat without any wallet prompt.

const A = basket({ cWETH: 10, cWBTC: 6, cZAMA: 4 });
const B = basket({ cZAMA: 10, cPENDLE: 6, cWETH: 4 });
const coder = ethers.AbiCoder.defaultAbiCoder();

async function stakeAndCall(f: Fixture, player: HardhatEthersSigner, table: number, session: string, amount = STAKES[table]) {
  const enc = await fhevm.createEncryptedInput(f.tokenAddress, player.address).add64(amount).encrypt();
  const data = coder.encode(["uint8", "address"], [table, session]);
  return f.token
    .connect(player)
    ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](f.arenaAddress, enc.handles[0], enc.inputProof, data);
}

async function sessionSubmit(f: Fixture, id: bigint, session: HardhatEthersSigner, weights: number[], fn: "submitBasket" | "rebalance" = "submitBasket") {
  const input = fhevm.createEncryptedInput(f.arenaAddress, session.address);
  for (const w of weights) input.add8(w);
  const enc = await input.encrypt();
  return f.arena.connect(session)[fn](id, enc.handles as unknown as [string, string, string, string, string, string], enc.inputProof);
}

describe("DarwinArena: one signature (stake and call, session delegate)", function () {
  let f: Fixture;
  let sa: HardhatEthersSigner; // Alice's browser key
  let sb: HardhatEthersSigner; // Bob's browser key
  beforeEach(async function () {
    f = await deployFixture();
    const s = await ethers.getSigners();
    [sa, sb] = [s[6], s[7]];
  });

  it("opens and joins a match with the stake transfer alone, no operator approval", async function () {
    const until = 0; // revoke the operator set by the fixture: the transfer-and-call needs none
    await f.token.connect(f.alice).setOperator(f.arenaAddress, until);
    await expect(stakeAndCall(f, f.alice, 1, sa.address)).to.emit(f.arena, "MatchCreated");
    await expect(stakeAndCall(f, f.bob, 1, sb.address)).to.emit(f.arena, "MatchJoined");
    const m = await f.arena.getMatch(1);
    expect(m.status).to.eq(Status.Drafting);
    expect(m.sessions).to.deep.eq([sa.address, sb.address]);
    expect(await balanceOf(f, f.alice)).to.eq(100n * USDC - STAKES[1]);
  });

  it("the session key drafts, rebalances and decrypts for its player, a full match settles", async function () {
    await stakeAndCall(f, f.alice, 1, sa.address);
    await stakeAndCall(f, f.bob, 1, sb.address);
    await sessionSubmit(f, 1n, sa, A);
    await sessionSubmit(f, 1n, sb, B);
    const m = await f.arena.getMatch(1);
    expect(m.status).to.eq(Status.Live);
    // the player and their session read the weights; the rival's session cannot
    expect(await weightsOf(f, 1n, f.alice)).to.deep.eq(A);
    expect(await weightsOf(f, 1n, sa)).to.deep.eq(A);
    const [h] = await f.arena.weightHandles(1, f.alice.address);
    await expect(fhevm.userDecryptEuint(FhevmType.euint32, h, f.arenaAddress, sb)).to.be.rejected;

    await at(f, 1n, 5);
    await pushMoves(f, [10_200, 10_000, 10_000, 10_000, 10_000, 10_000]);
    await sessionSubmit(f, 1n, sa, B, "rebalance");
    expect((await f.arena.getMatch(1)).rebalances[0]).to.eq(1);
    expect((await scoreOf(f, 1n, sa)).pos).to.be.gt(0n);

    for (let k = 0; k < 3; k++) {
      await at(f, 1n, TIMING.mutationOffsets[k]);
      await revealAndApply(f, 1n);
    }
    await at(f, 1n, TIMING.duelSeconds);
    await f.arena.settle(1);
    const { outcome } = await finalize(f, 1n);
    expect(outcome).to.be.oneOf([Outcome.AWins, Outcome.BWins, Outcome.Draw]);
  });

  it("a transfer that is not exactly the stake is refunded and leaves the seat unfunded", async function () {
    await stakeAndCall(f, f.alice, 1, sa.address, 3n * USDC);
    expect(await balanceOf(f, f.alice)).to.eq(100n * USDC);
  });

  it("only the stake token can call the receiver hook", async function () {
    await expect(
      f.arena.connect(f.alice).onConfidentialTransferReceived(f.alice.address, f.alice.address, ethers.ZeroHash, "0x"),
    ).to.be.revertedWithCustomError(f.arena, "NotStakeToken");
  });

  it("the session can leave an open table, the refund goes to the player", async function () {
    await stakeAndCall(f, f.alice, 1, sa.address);
    await expect(f.arena.connect(sb).cancel(1)).to.be.revertedWithCustomError(f.arena, "NotPlayer");
    await expect(f.arena.connect(sa).cancel(1)).to.emit(f.arena, "MatchCancelled");
    expect(await balanceOf(f, f.alice)).to.eq(100n * USDC);
  });

  it("the faucet claims for another account (same cooldown)", async function () {
    const fresh = (await ethers.getSigners())[8];
    await f.faucet.connect(sa).claimFor(fresh.address);
    expect(await balanceOf(f, fresh)).to.eq(100n * USDC);
    await expect(f.faucet.connect(sb).claimFor(fresh.address)).to.be.revertedWithCustomError(f.faucet, "FaucetCooldown");
  });
});
