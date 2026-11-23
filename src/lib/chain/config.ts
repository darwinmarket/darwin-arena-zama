// Chain configuration of the front: which network, which contracts, game constants mirrored from
// DarwinArena. The asset order is the on-chain order of the encrypted weights.
import { hardhat, sepolia } from "viem/chains";
import deployments from "./deployments.json";

export const CHAIN = process.env.NEXT_PUBLIC_CHAIN === "localhost" ? hardhat : sepolia;
export const IS_LOCAL = CHAIN.id === hardhat.id;

export const SEPOLIA_RPC = process.env.NEXT_PUBLIC_SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com";
export const RPC_URL = IS_LOCAL ? "http://127.0.0.1:8545" : SEPOLIA_RPC;
export const EXPLORER = IS_LOCAL ? null : "https://sepolia.etherscan.io";

type Deployment = { DarwinArena: `0x${string}`; ConfidentialUSDC: `0x${string}`; ArenaPriceOracle: `0x${string}`; deployBlock?: string };
const all = deployments as Record<string, Deployment>;
export const ADDRESSES: Deployment = all[String(CHAIN.id)] ?? {
  DarwinArena: "0x0000000000000000000000000000000000000000",
  ConfidentialUSDC: "0x0000000000000000000000000000000000000000",
  ArenaPriceOracle: "0x0000000000000000000000000000000000000000",
};

/** On-chain asset order (index of each encrypted weight). */
export const ASSET_ORDER = ["SOL", "JUP", "BONK", "WIF", "JTO", "PYTH"] as const;
export const PRICE_DECIMALS = 10;
export const USDC_DECIMALS = 6;
/** Table index on chain -> stake in USDC, as in the lobby. */
export const TABLE_STAKES = [1, 5, 20] as const;

export const MatchStatus = { None: 0, Open: 1, Drafting: 2, Live: 3, Settled: 4, Finalized: 5, Cancelled: 6 } as const;
export const MUTATION_KINDS = ["DOUBLE", "FREEZE", "SWAP"] as const;
export const OUTCOME = { Draw: 0, AWins: 1, BWins: 2, Void: 3 } as const;
export const NO_ASSET = 255;
/** Final scores are revealed offset by 2^31; percent = (score - offset) / 200000. */
export const SCORE_OFFSET = 2 ** 31;
export const SCORE_PERCENT_DIVISOR = 200_000;
export const RETURN_SCALE = 1_000_000;

export const scorePercent = (raw: bigint | number) => (Number(raw) - SCORE_OFFSET) / SCORE_PERCENT_DIVISOR;
export const txUrl = (hash: string) => (EXPLORER ? `${EXPLORER}/tx/${hash}` : null);
export const addressUrl = (a: string) => (EXPLORER ? `${EXPLORER}/address/${a}` : null);
