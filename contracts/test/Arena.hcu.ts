import type { ContractTransactionResponse } from "ethers";
import { expect } from "chai";
import { fhevm } from "hardhat";
import {
  Kind,
  TIMING,
  PENDLE,
  at,
  basket,
  deployFixture,
  encryptBasket,
  pushMoves,
  revealAndApply,
  seat,
  submit,
  type Fixture,
} from "./helpers";

// Per-transaction limits of the Zama coprocessor (HCU = homomorphic complexity units).
const GLOBAL_LIMIT = 20_000_000;
const DEPTH_LIMIT = 5_000_000;

const report: { tx: string; globalHCU: number; maxHCUDepth: number; gas: bigint }[] = [];

async function measure(label: string, tx: Promise<ContractTransactionResponse>) {
  const receipt = await (await tx).wait();
  const info = fhevm.computeTransactionHCU(receipt!);
  report.push({ tx: label, globalHCU: info.globalHCU, maxHCUDepth: info.maxHCUDepth, gas: receipt!.gasUsed });
  expect(info.globalHCU, `${label} global HCU`).to.be.lt(GLOBAL_LIMIT);
  expect(info.maxHCUDepth, `${label} HCU depth`).to.be.lt(DEPTH_LIMIT);
}

/** Every asset moves in every segment: the worst case for the scoring loop. */
const ALL_MOVE = [10_100, 9_900, 10_200, 9_800, 10_300, 9_700];
const ALL_MOVE_2 = [10_200, 9_800, 10_400, 9_600, 10_100, 9_900];

describe("DarwinArena: HCU budget (worst cases)", function () {
  let f: Fixture;

  before(function () {
    if (!fhevm.isMock) this.skip();
  });

  after(function () {
    if (report.length) console.table(report.map((r) => ({ ...r, gas: r.gas.toString() })));
  });

  beforeEach(async function () {
    f = await deployFixture();
  });

  it("lobby and draft transactions", async function () {
    await measure("joinTable (open)", f.arena.connect(f.alice).joinTable(1));
    await measure("joinTable (fill + 3 encrypted mutation draws)", f.arena.connect(f.bob).joinTable(1));
    const b5 = basket({ cWETH: 4, cWBTC: 4, cZAMA: 4, cPENDLE: 4, cXAUt: 4 });
    await measure("submitBasket (first)", submit(f, 1n, f.alice, b5));
    await measure("submitBasket (second, starts duel)", submit(f, 1n, f.bob, b5));
  });

  it("rebalance, mutation and settle with a FREEZE split in the same checkpoint", async function () {
    // FREEZE at 60 on PENDLE; next checkpoints split the segment at t=90
    await f.arena.forceMutations([Kind.Freeze, Kind.Freeze, Kind.Freeze], [PENDLE, PENDLE, PENDLE]);
    const id = await seat(f);
    const b5 = basket({ cWETH: 4, cWBTC: 4, cZAMA: 4, cPENDLE: 4, cXAUt: 4 });
    const b5b = basket({ cWBTC: 4, cZAMA: 4, cPENDLE: 4, cXAUt: 4, ctGBP: 4 });
    await submit(f, id, f.alice, b5);
    await submit(f, id, f.bob, b5b);

    await at(f, id, 30);
    await pushMoves(f, ALL_MOVE);
    await at(f, id, TIMING.mutationOffsets[0]);
    await f.arena.revealMutation(id);
    await revealAndApplyMeasured(f, id, "applyMutation (FREEZE + leader beacon)");

    await at(f, id, 75);
    await pushMoves(f, ALL_MOVE_2);
    await at(f, id, 100);
    await pushMoves(f, ALL_MOVE);
    const { handles, proof } = await encryptBasket(f, f.alice, b5b);
    await measure("rebalance (split checkpoint + validation)", f.arena.connect(f.alice).rebalance(id, handles, proof));

    await at(f, id, TIMING.mutationOffsets[1]);
    await revealAndApply(f, id);
    await at(f, id, 160);
    await pushMoves(f, ALL_MOVE_2);
    await at(f, id, 200);
    await pushMoves(f, ALL_MOVE);
    await at(f, id, TIMING.mutationOffsets[2]);
    await f.arena.revealMutation(id);
    await revealAndApplyMeasured(f, id, "applyMutation (split checkpoint)");

    await at(f, id, 255);
    await pushMoves(f, ALL_MOVE_2);
    await at(f, id, 290);
    await pushMoves(f, ALL_MOVE);
    await at(f, id, TIMING.duelSeconds);
    await measure("settle (split checkpoint + compare + 3 encrypted payouts)", f.arena.settle(id));
  });
});

async function revealAndApplyMeasured(f: Fixture, id: bigint, label: string) {
  const m = await f.arena.getMatch(id);
  const [kh, ah] = await f.arena.mutationHandles(id, Number(m.mutationsApplied));
  const res = await fhevm.publicDecrypt([kh, ah]);
  await measure(label, f.arena.applyMutation(id, res.clearValues[kh] as bigint, res.clearValues[ah] as bigint, res.decryptionProof));
}
