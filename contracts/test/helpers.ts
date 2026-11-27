import { FhevmType } from "@fhevm/hardhat-plugin";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { ethers, fhevm } from "hardhat";
import type { ArenaFaucet, ArenaPriceOracle, ConfidentialTokenWrapper, DarwinArenaHarness, MintableERC20Mock, MockPyth } from "../types";

/** Asset order used everywhere on chain. */
export const ASSETS = ["cWETH", "cWBTC", "cZAMA", "cXAUt", "cPENDLE", "ctGBP"] as const;
// Short aliases used across the tests (index of the encrypted weight on chain)
export const [WETH, WBTC, ZAMA, XAUT, PENDLE, TGBP] = [0, 1, 2, 3, 4, 5];

export const Status = { None: 0, Open: 1, Drafting: 2, Live: 3, Settled: 4, Finalized: 5, Cancelled: 6 } as const;
export const Kind = { Double: 0, Freeze: 1, Swap: 2 } as const;
export const Outcome = { Draw: 0, AWins: 1, BWins: 2, Void: 3 } as const;

export const USDC = 1_000_000n;
export const STAKES: [bigint, bigint, bigint] = [1n * USDC, 5n * USDC, 20n * USDC];
export const TIMING = {
  draftSeconds: 60,
  duelSeconds: 300,
  freezeSeconds: 30,
  settleGrace: 120,
  mutationOffsets: [60, 150, 240] as [number, number, number],
  gridSeconds: 15,
};
export const SCORE_OFFSET = 2n ** 31n;
/** Pyth feed ids of the six assets (ETH, WBTC, ZAMA, XAUT, PENDLE, GBP vs USD). */
export const PYTH_FEEDS = [
  "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
  "0xc9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33",
  "0xe0d1c08b433ac422d7c09c2027e1aebcc3fcfbfcc64ef7fa33e50319e63e5597",
  "0x44465e17d2e9d390e70c999d5a11fda4f092847fcd2e3e5aa089d96c98a30e67",
  "0x9a4df90b25497f66b1afb012467e316e801ca3d839456db028892fe8c70c8016",
  "0x84c2dde9633d93d1bcad84e7dc41c9d56578b7ec52fabedc1f335d673df0a7c1",
];

/** Prices with 10 decimals (ETH 1722, BTC 61400, ZAMA 0.0597, XAUt 3612, PENDLE 1.31, GBP 1.18). */
export const BASE_PRICES: bigint[] = [17_220_000_000_000n, 614_000_000_000_000n, 597_000_000n, 36_120_000_000_000n, 13_100_000_000n, 11_800_000_000n];

export interface Fixture {
  deployer: HardhatEthersSigner;
  alice: HardhatEthersSigner;
  bob: HardhatEthersSigner;
  carol: HardhatEthersSigner;
  treasury: HardhatEthersSigner;
  /** Local stand-in for Zama's cUSDCMock wrapper (same OpenZeppelin ERC-7984 wrapper). */
  token: ConfidentialTokenWrapper;
  usdc: MintableERC20Mock;
  faucet: ArenaFaucet;
  pyth: MockPyth;
  oracle: ArenaPriceOracle;
  arena: DarwinArenaHarness;
  arenaAddress: string;
  tokenAddress: string;
}

export async function deployFixture(opts: { fund?: boolean } = {}): Promise<Fixture> {
  const [deployer, alice, bob, carol, treasury] = await ethers.getSigners();
  const usdc = (await (await ethers.getContractFactory("MintableERC20Mock")).deploy("USDCMock", "USDCMock", 6)) as MintableERC20Mock;
  const token = (await (
    await ethers.getContractFactory("ConfidentialTokenWrapper")
  ).deploy(await usdc.getAddress(), "Confidential USDC (Mock)", "cUSDCMock")) as ConfidentialTokenWrapper;
  const faucet = (await (await ethers.getContractFactory("ArenaFaucet")).deploy(await token.getAddress(), 100n * USDC, 3600, 250n * USDC)) as ArenaFaucet;
  const pyth = await (await ethers.getContractFactory("MockPyth")).deploy(120, 1);
  const oracle = (await (await ethers.getContractFactory("ArenaPriceOracle")).deploy(
    deployer.address,
    await pyth.getAddress(),
    PYTH_FEEDS as unknown as [string, string, string, string, string, string],
  )) as ArenaPriceOracle;
  const arena = (await (
    await ethers.getContractFactory("DarwinArenaHarness")
  ).deploy(deployer.address, await token.getAddress(), await oracle.getAddress(), treasury.address, STAKES, TIMING)) as DarwinArenaHarness;
  await oracle.setUpdater(deployer.address, true);
  await oracle.pushPrices(BASE_PRICES as unknown as [bigint, bigint, bigint, bigint, bigint, bigint]);

  const arenaAddress = await arena.getAddress();
  const tokenAddress = await token.getAddress();
  const until = (await time.latest()) + 365 * 24 * 3600;
  if (opts.fund !== false) {
    for (const p of [alice, bob, carol]) {
      await faucet.connect(p).claim();
      await token.connect(p).setOperator(arenaAddress, until);
    }
  }
  return { deployer, alice, bob, carol, treasury, token, usdc, faucet, oracle, arena, arenaAddress, tokenAddress, pyth };
}

/** Basket helper: { cWETH: 10, cZAMA: 10 } in units of 5 % -> [w0..w5]. */
export function basket(legs: Partial<Record<(typeof ASSETS)[number], number>>): number[] {
  return ASSETS.map((a) => legs[a] ?? 0);
}

export async function encryptBasket(f: Fixture, signer: HardhatEthersSigner, weights: number[]) {
  const input = fhevm.createEncryptedInput(f.arenaAddress, signer.address);
  for (const w of weights) input.add8(w);
  const enc = await input.encrypt();
  return { handles: enc.handles as unknown as [string, string, string, string, string, string], proof: enc.inputProof };
}

export async function submit(f: Fixture, id: bigint, signer: HardhatEthersSigner, weights: number[]) {
  const { handles, proof } = await encryptBasket(f, signer, weights);
  return f.arena.connect(signer).submitBasket(id, handles, proof);
}

export async function rebalance(f: Fixture, id: bigint, signer: HardhatEthersSigner, weights: number[]) {
  const { handles, proof } = await encryptBasket(f, signer, weights);
  return f.arena.connect(signer).rebalance(id, handles, proof);
}

/** Alice opens on `table`, Bob joins: returns the match id (Drafting). */
export async function seat(f: Fixture, table = 1, a = f.alice, b = f.bob): Promise<bigint> {
  await f.arena.connect(a).joinTable(table);
  const id = await f.arena.matchCount();
  await f.arena.connect(b).joinTable(table);
  return id;
}

export async function startDuel(f: Fixture, wa: number[], wb: number[], table = 1, opts: { idleOracle?: boolean } = {}): Promise<bigint> {
  const id = await seat(f, table);
  await submit(f, id, f.alice, wa);
  // a live oracle: a round at the base prices just before the green light (the keeper's grid push)
  if (!opts.idleOracle) await pushMoves(f, [10_000, 10_000, 10_000, 10_000, 10_000, 10_000]);
  await submit(f, id, f.bob, wb);
  return id;
}

/** Pushes `BASE_PRICES` scaled by per-asset factors expressed in basis points (10000 = unchanged). */
export async function pushMoves(f: Fixture, bps: number[]): Promise<bigint[]> {
  const prices = BASE_PRICES.map((p, i) => (p * BigInt(bps[i])) / 10_000n);
  await f.oracle.pushPrices(prices as unknown as [bigint, bigint, bigint, bigint, bigint, bigint]);
  return prices;
}

export async function pushPrices(f: Fixture, prices: bigint[]) {
  await f.oracle.pushPrices(prices as unknown as [bigint, bigint, bigint, bigint, bigint, bigint]);
}

export async function at(f: Fixture, id: bigint, offset: number) {
  const m = await f.arena.getMatch(id);
  await time.increaseTo(Number(m.startAt) + offset);
}

export async function revealAndApply(f: Fixture, id: bigint) {
  const m = await f.arena.getMatch(id);
  const k = Number(m.mutationsApplied);
  const [kindH, assetH] = await f.arena.mutationHandles(id, k);
  const res = await fhevm.publicDecrypt([kindH, assetH]);
  const kind = res.clearValues[kindH] as bigint;
  const asset = res.clearValues[assetH] as bigint;
  await f.arena.applyMutation(id, kind, asset, res.decryptionProof);
  return { kind: Number(kind), asset: Number(asset) };
}

export async function finalize(f: Fixture, id: bigint) {
  const [o, sa, sb] = await f.arena.outcomeHandles(id);
  const res = await fhevm.publicDecrypt([o, sa, sb]);
  const outcome = res.clearValues[o] as bigint;
  const scoreA = res.clearValues[sa] as bigint;
  const scoreB = res.clearValues[sb] as bigint;
  await f.arena.finalize(id, outcome, scoreA, scoreB, res.decryptionProof);
  return { outcome: Number(outcome), scoreA, scoreB };
}

export async function balanceOf(f: Fixture, signer: HardhatEthersSigner): Promise<bigint> {
  const h = await f.token.confidentialBalanceOf(signer.address);
  if (h === ethers.ZeroHash) return 0n;
  return fhevm.userDecryptEuint(FhevmType.euint64, h, f.tokenAddress, signer);
}

export async function weightsOf(f: Fixture, id: bigint, signer: HardhatEthersSigner): Promise<number[]> {
  const hs = await f.arena.weightHandles(id, signer.address);
  const out: number[] = [];
  for (const h of hs) out.push(Number(await fhevm.userDecryptEuint(FhevmType.euint32, h, f.arenaAddress, signer)));
  return out;
}

export async function scoreOf(f: Fixture, id: bigint, signer: HardhatEthersSigner): Promise<{ pos: bigint; neg: bigint }> {
  const [ph, nh] = await f.arena.scoreHandles(id, signer.address);
  const pos = await fhevm.userDecryptEuint(FhevmType.euint32, ph, f.arenaAddress, signer);
  const neg = await fhevm.userDecryptEuint(FhevmType.euint32, nh, f.arenaAddress, signer);
  return { pos, neg };
}

export async function isValid(f: Fixture, id: bigint, signer: HardhatEthersSigner): Promise<boolean> {
  const h = await f.arena.validityHandle(id, signer.address);
  return fhevm.userDecryptEbool(h, f.arenaAddress, signer);
}

/**
 * Plain TypeScript mirror of the on-chain scoring, used to compute expected values.
 * Score units: weight units (5 %) x return in ppm. Percent = score / 200000.
 */
export class ScoreModel {
  pos = [0n, 0n];
  neg = [0n, 0n];
  mult = [1n, 1n, 1n, 1n, 1n, 1n];
  constructor(
    public weights: number[][],
    public last: bigint[],
  ) {}

  accrue(prices: bigint[], excluded = -1) {
    for (let i = 0; i < 6; i++) {
      if (i === excluded) continue;
      let r = ((prices[i] - this.last[i]) * 1_000_000n) / this.last[i];
      if (r > 200_000n) r = 200_000n;
      if (r < -200_000n) r = -200_000n;
      if (r === 0n) continue;
      const mag = (r > 0n ? r : -r) * this.mult[i];
      for (const side of [0, 1]) {
        const term = BigInt(this.weights[side][i]) * mag;
        if (r > 0n) this.pos[side] += term;
        else this.neg[side] += term;
      }
    }
    this.last = prices;
  }

  final(side: number): bigint {
    return this.pos[side] + SCORE_OFFSET - this.neg[side];
  }
}
