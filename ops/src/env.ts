import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Contract, HDNodeWallet, JsonRpcProvider, NonceManager, Wallet, type Signer } from "ethers";
import {
  ArenaFaucetAbi,
  ArenaPriceOracleAbi,
  ConfidentialTokenWrapperAbi,
  DarwinArenaAbi,
  MintableERC20MockAbi,
} from "../../src/lib/chain/abis";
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

export const provider = new JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true, pollingInterval: 2000, cacheTimeout: -1, batchMaxCount: 1 });

export function wallet(role: keyof typeof LOCAL_INDEX): Wallet {
  return new Wallet(roleKey(role), provider);
}

/**
 * Long-running signer: tracks its nonce locally (public RPC nodes behind load balancers can
 * return stale nonces). Call `reset()` after any failed transaction to resync from the chain.
 */
export function managedWallet(role: keyof typeof LOCAL_INDEX): NonceManager {
  return new NonceManager(wallet(role));
}

export function walletAddress(role: keyof typeof LOCAL_INDEX): string {
  return new Wallet(roleKey(role)).address;
}

const addresses = { ...(deployments as Record<string, Record<string, string>>)[String(CHAIN_ID)] };
// overrides, e.g. to sweep matches of a previous deployment
if (process.env.ARENA) addresses.DarwinArena = process.env.ARENA;
if (process.env.ORACLE) addresses.ArenaPriceOracle = process.env.ORACLE;
if (!addresses) throw new Error(`no deployment for chain ${CHAIN_ID}: run the contracts deploy + export first`);
export const ADDRESSES = addresses as {
  DarwinArena: string;
  ArenaPriceOracle: string;
  ArenaFaucet: string;
  /** Stake token: Zama's cUSDCMock on Sepolia, the same wrapper deployed locally. */
  StakeToken: string;
  deployBlock?: string;
};

export function contracts(signer: Signer) {
  return {
    arena: new Contract(ADDRESSES.DarwinArena, DarwinArenaAbi, signer),
    token: new Contract(ADDRESSES.StakeToken, ConfidentialTokenWrapperAbi, signer),
    faucet: new Contract(ADDRESSES.ArenaFaucet, ArenaFaucetAbi, signer),
    oracle: new Contract(ADDRESSES.ArenaPriceOracle, ArenaPriceOracleAbi, signer),
  };
}

/** The public-mint underlying of the stake wrapper (USDCMock). */
export async function stakeUnderlying(signer: Signer) {
  const wrapper = new Contract(ADDRESSES.StakeToken, ConfidentialTokenWrapperAbi, signer);
  return new Contract(await wrapper.underlying(), MintableERC20MockAbi, signer);
}

export const log = (scope: string, ...args: unknown[]) =>
  console.log(new Date().toISOString().slice(11, 19), `[${scope}]`, ...args);

/** Per-transaction gas cap on Sepolia (EIP-7825). */
const TX_GAS_CAP = 16_000_000n;

/**
 * Sends `contract.method(...args)` with a 2x gas margin over the estimate and waits for the
 * receipt. FHE transactions are estimated against the state at estimation time: the second
 * basket of a match (which also starts the duel) or a checkpoint that crosses a FREEZE split
 * costs more than the estimate taken a block earlier. Unused gas is not charged.
 */
const TIP = 100_000_000n; // 0.1 gwei

/** Sepolia's suggested tip is a few wei: such a transaction can sit out a block or two, which made
 *  15 s apart mutations land late. A 0.1 gwei tip gets the next block. */
async function fees() {
  if (NETWORK === "localhost") return {};
  const base = (await provider.getBlock("latest"))?.baseFeePerGas ?? 0n;
  return { maxPriorityFeePerGas: TIP, maxFeePerGas: base * 2n + TIP };
}

export async function send(contract: Contract, method: string, ...rawArgs: unknown[]) {
  const fn = contract.getFunction(method);
  // optional trailing overrides, e.g. { value } for payable calls
  const last = rawArgs[rawArgs.length - 1];
  const overrides: { value?: bigint; gasLimit?: bigint } =
    last && typeof last === "object" && !Array.isArray(last) && ("value" in last || "gasLimit" in last) ? (rawArgs.pop() as { value?: bigint; gasLimit?: bigint }) : {};
  const args = rawArgs;
  // a fixed gas limit skips the estimate: right after our previous transaction a public node may
  // still estimate against the old state and fail (then the retry misses a block)
  if (overrides.gasLimit) return sendTx(fn, method, args, overrides);
  // A public RPC node may not have seen our previous transaction yet (allowance, balance,
  // match status): retry the estimate a few times before treating a revert as real.
  let estimate = 0n;
  for (let attempt = 0; ; attempt++) {
    try {
      estimate = await fn.estimateGas(...args, overrides);
      break;
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
  let gasLimit = estimate * 2n;
  if (gasLimit > TX_GAS_CAP) gasLimit = TX_GAS_CAP;
  return sendTx(fn, method, args, { ...overrides, gasLimit });
}

async function sendTx(fn: ReturnType<Contract["getFunction"]>, method: string, args: unknown[], overrides: { value?: bigint; gasLimit?: bigint }) {
  const tx = await fn(...args, { ...overrides, ...(await fees()) });
  // a transaction dropped by the RPC would otherwise block the caller forever
  const receipt = await tx.wait(1, 180_000);
  if (!receipt || receipt.status !== 1) throw new Error(`${method} reverted (${tx.hash})`);
  return receipt;
}
