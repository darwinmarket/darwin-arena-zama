import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Contract, HDNodeWallet, JsonRpcProvider, Wallet, type Signer } from "ethers";
import { ArenaPriceOracleAbi, ConfidentialUSDCAbi, DarwinArenaAbi } from "../../src/lib/chain/abis";
import deployments from "../../src/lib/chain/deployments.json" with { type: "json" };

export type NetworkName = "sepolia" | "localhost";

export const NETWORK: NetworkName = (process.env.NETWORK as NetworkName) ?? "localhost";
export const CHAIN_ID = NETWORK === "sepolia" ? 11155111 : 31337;
export const RPC_URL =
  process.env.RPC_URL ?? (NETWORK === "sepolia" ? "https://ethereum-sepolia-rpc.publicnode.com" : "http://127.0.0.1:8545");

const LOCAL_MNEMONIC = "test test test test test test test test test test test junk";
/** Local accounts: 0 deployer, 1 keeper, 2 bot (hardhat default mnemonic). */
const LOCAL_INDEX = { deployer: 0, keeper: 1, bot: 2 } as const;

/** Reads a role key from env (`KEEPER_KEY`...) or ~/.config/zama/<role>.key. Never logged. */
function roleKey(role: keyof typeof LOCAL_INDEX): string {
  const fromEnv = process.env[`${role.toUpperCase()}_KEY`];
  if (fromEnv) return fromEnv;
  if (NETWORK === "localhost") {
    return HDNodeWallet.fromPhrase(LOCAL_MNEMONIC, undefined, `m/44'/60'/0'/0/${LOCAL_INDEX[role]}`).privateKey;
  }
  const file = join(homedir(), ".config", "zama", `${role}.key`);
  if (!existsSync(file)) throw new Error(`missing key file for ${role}: ${file}`);
  const k = readFileSync(file, "utf8").trim();
  return k.startsWith("0x") ? k : `0x${k}`;
}

export const provider = new JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true, pollingInterval: 2000, cacheTimeout: -1 });

/** Each role sends its transactions sequentially (awaiting receipts), so no nonce manager is needed. */
export function wallet(role: keyof typeof LOCAL_INDEX): Wallet {
  return new Wallet(roleKey(role), provider);
}

export function walletAddress(role: keyof typeof LOCAL_INDEX): string {
  return new Wallet(roleKey(role)).address;
}

const addresses = (deployments as Record<string, Record<string, string>>)[String(CHAIN_ID)];
if (!addresses) throw new Error(`no deployment for chain ${CHAIN_ID}: run the contracts deploy + export first`);
export const ADDRESSES = addresses as { DarwinArena: string; ConfidentialUSDC: string; ArenaPriceOracle: string; deployBlock?: string };

export function contracts(signer: Signer) {
  return {
    arena: new Contract(ADDRESSES.DarwinArena, DarwinArenaAbi, signer),
    token: new Contract(ADDRESSES.ConfidentialUSDC, ConfidentialUSDCAbi, signer),
    oracle: new Contract(ADDRESSES.ArenaPriceOracle, ArenaPriceOracleAbi, signer),
  };
}

export const log = (scope: string, ...args: unknown[]) =>
  console.log(new Date().toISOString().slice(11, 19), `[${scope}]`, ...args);
