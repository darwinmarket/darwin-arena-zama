// Thin typed client of the arena contracts (reads + writes), on top of wagmi core actions.
import { getAccount, getPublicClient, multicall, readContract, signTypedData, waitForTransactionReceipt, writeContract } from "@wagmi/core";
import { estimateContractGas } from "viem/actions";
import { encodeAbiParameters, parseEventLogs, type Abi, type Hex } from "viem";
import { ArenaFaucetAbi, ArenaPriceOracleAbi, BasketMinterAbi, ConfidentialTokenWrapperAbi, DarwinArenaAbi } from "./abis";
import { ADDRESSES } from "./config";
import { encryptBasket, encryptStake, publicDecrypt, type Eip712 } from "./fhe";
import { delegateClients, delegateWrite } from "./sessionKey";
import { asset } from "@/lib/asset";
import { wagmiConfig } from "./wagmi";

const arena = { address: ADDRESSES.DarwinArena, abi: DarwinArenaAbi } as const;
const token = { address: ADDRESSES.StakeToken, abi: ConfidentialTokenWrapperAbi } as const;
const faucetContract = { address: ADDRESSES.ArenaFaucet, abi: ArenaFaucetAbi } as const;
const oracle = { address: ADDRESSES.ArenaPriceOracle, abi: ArenaPriceOracleAbi } as const;

export type OnChainMatch = Awaited<ReturnType<typeof getMatch>>;
export type OnChainProfile = Awaited<ReturnType<typeof getProfile>>;

// ---------------------------------------------------------------- reads

export const getMatch = (id: bigint) => readContract(wagmiConfig, { ...arena, functionName: "getMatch", args: [id] });
export const getProfile = (player: Hex) =>
  readContract(wagmiConfig, { ...arena, functionName: "getProfile", args: [player] });
export const historyOf = (player: Hex) =>
  readContract(wagmiConfig, { ...arena, functionName: "historyOf", args: [player] });
export const openMatchOfTable = (table: number) =>
  readContract(wagmiConfig, { ...arena, functionName: "openMatchOfTable", args: [table] });
export const weightHandles = (id: bigint, player: Hex) =>
  readContract(wagmiConfig, { ...arena, functionName: "weightHandles", args: [id, player] });
export const scoreHandles = (id: bigint, player: Hex) =>
  readContract(wagmiConfig, { ...arena, functionName: "scoreHandles", args: [id, player] });
/** A player's score handles read in the same call (same node, same block) as the match, so they
 *  are known to reflect at least that match state: a load-balanced RPC answering two separate
 *  reads from two nodes can return handles older than the checkpoint the match shows. */
export async function scoreAt(id: bigint, player: Hex) {
  const [match, [pos, neg]] = await multicall(wagmiConfig, {
    contracts: [
      { ...arena, functionName: "getMatch", args: [id] },
      { ...arena, functionName: "scoreHandles", args: [id, player] },
    ],
    allowFailure: false,
  });
  return { match, pos, neg };
}
export const leadHandle = (id: bigint) => readContract(wagmiConfig, { ...arena, functionName: "leadHandle", args: [id] });
export const mutationHandles = (id: bigint, k: number) =>
  readContract(wagmiConfig, { ...arena, functionName: "mutationHandles", args: [id, k] });
export const outcomeHandles = (id: bigint) =>
  readContract(wagmiConfig, { ...arena, functionName: "outcomeHandles", args: [id] });
export const mutationOffsets = () => readContract(wagmiConfig, { ...arena, functionName: "mutationOffsets" });
export const freezeSeconds = () => readContract(wagmiConfig, { ...arena, functionName: "freezeSeconds" });
export const settleGrace = () => readContract(wagmiConfig, { ...arena, functionName: "settleGrace" });
export const draftSeconds = () => readContract(wagmiConfig, { ...arena, functionName: "draftSeconds" });
export const gridSeconds = () => readContract(wagmiConfig, { ...arena, functionName: "gridSeconds" });
export const balanceHandle = (holder: Hex) =>
  readContract(wagmiConfig, { ...token, functionName: "confidentialBalanceOf", args: [holder] });
export const isOperator = (holder: Hex) =>
  readContract(wagmiConfig, { ...token, functionName: "isOperator", args: [holder, ADDRESSES.DarwinArena] });
export const lastFaucetClaim = (holder: Hex) =>
  readContract(wagmiConfig, { ...faucetContract, functionName: "lastClaim", args: [holder] });
export const roundAtOrBefore = (ts: bigint) =>
  readContract(wagmiConfig, { ...oracle, functionName: "roundAtOrBefore", args: [ts] });
export const getRound = (roundId: bigint) =>
  readContract(wagmiConfig, { ...oracle, functionName: "getRound", args: [roundId] });
export const latestRound = () => readContract(wagmiConfig, { ...oracle, functionName: "latest" });
export const roundSource = (roundId: bigint) => readContract(wagmiConfig, { ...oracle, functionName: "roundSource", args: [roundId] });

// ---------------------------------------------------------------- errors

const FRIENDLY: Record<string, string> = {
  FaucetCooldown: "Faucet busy, try again in a moment",
  AlreadyWaiting: "You are already waiting at this table",
  WrongStatus: "This match has already moved on (someone was faster): refreshing",
  NotPlayer: "You are not a player of this match",
  InvalidTable: "Unknown table",
  AlreadySubmitted: "Your basket is already locked",
  DraftClosed: "The draft is over",
  DraftStillOpen: "The draft is still open",
  MutationPending: "A mutation is resolving on chain, try again in a few seconds",
  DuelNotStarted: "Still on the starting grid: rebalances open at the green light",
  MutationNotDue: "The next mutation is not due yet",
  NothingToApply: "No mutation to apply",
  NoRebalanceLeft: "No rebalance left",
  DuelOver: "The duel is over",
  DuelNotOver: "The duel is not over yet",
  MutationsPending: "Mutations are still resolving",
  NotWinner: "Only the winner of a played duel can mint its basket",
  AlreadyMinted: "This basket was already minted",
  TooSoon: "Prices were just updated",
  PriceJump: "Price update out of bounds",
  "User rejected": "Transaction rejected in the wallet",
  "User denied": "Transaction rejected in the wallet",
  "insufficient funds": "Not enough Sepolia ETH for gas",
  "nonce too low": "Network busy, please retry",
  "Failed to fetch": "Network error, please retry",
};

/**
 * Short, human error message from a viem / wallet error: known contract errors by name, wallet
 * and network failures in plain words, never raw JSON or revert data.
 */
export function friendlyError(e: unknown): string {
  const err = e as { shortMessage?: string; message?: string; walk?: (fn: (x: unknown) => boolean) => unknown };
  const named = err.walk?.((x) => !!(x as { data?: { errorName?: string } })?.data?.errorName) as { data?: { errorName?: string } } | undefined;
  const errorName = named?.data?.errorName;
  if (errorName && FRIENDLY[errorName]) return FRIENDLY[errorName];
  const text = `${err.message ?? ""} ${err.shortMessage ?? ""}`;
  for (const [needle, msg] of Object.entries(FRIENDLY)) if (text.includes(needle)) return msg;
  if (errorName) return `The transaction was refused (${errorName}). Please retry.`;
  const short = (err.shortMessage ?? err.message ?? "").split("\n")[0];
  return short && short.length < 120 && !short.includes("{") ? short : "Something went wrong on the network. Please retry.";
}

// ---------------------------------------------------------------- writes

/** Per-transaction gas cap on Sepolia (EIP-7825). */
const TX_GAS_CAP = 16_000_000n;

type WriteRequest = { address: Hex; abi: Abi; functionName: string; args?: readonly unknown[] };

/**
 * Estimates, doubles the gas limit (an FHE transaction can cost more when it lands than when it
 * was estimated, e.g. the second basket also starts the duel), sends and waits for the receipt.
 * Unused gas is not charged.
 */
async function send(request: WriteRequest, onBroadcast?: () => void, minGas = 0n) {
  const account = getAccount(wagmiConfig).address;
  const client = getPublicClient(wagmiConfig) as unknown as Parameters<typeof estimateContractGas>[0];
  const estimate = await estimateContractGas(client, { ...request, account } as never);
  let gas = estimate * 2n > TX_GAS_CAP ? TX_GAS_CAP : estimate * 2n;
  if (gas < minGas) gas = minGas;
  const hash = await writeContract(wagmiConfig, { ...request, gas } as never);
  onBroadcast?.();
  const receipt = await waitForTransactionReceipt(wagmiConfig, { hash });
  if (receipt.status !== "success") throw new Error(`transaction reverted: ${hash}`);
  return receipt;
}

/**
 * +1000 test cUSDC (no limit, click as often as you like): the browser's delegate key claims for the player (no wallet prompt) when it has
 * gas, otherwise the player's wallet claims.
 */
const DELEGATE_MIN_GAS = 300_000_000_000_000n; // 0.0003 ETH: a few duel transactions

/**
 * Makes sure the delegate key can pay for its next transaction: asks the site's drip again if it
 * runs low (a drip can fail, e.g. two keys funded at once) and waits for the gas to land. Without
 * it, a lock or a rebalance from an unfunded key fails and the draft times out.
 */
export async function ensureDelegateGas(waitMs = 30_000): Promise<boolean> {
  const d = delegateClients(true);
  if (!d) return false;
  const until = Date.now() + waitMs;
  for (let i = 0; ; i++) {
    if ((await d.pub.getBalance({ address: d.account.address }).catch(() => 0n)) > DELEGATE_MIN_GAS) return true;
    if (Date.now() > until) return false;
    if (i % 5 === 0)
      void fetch(asset("/api/gas"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: d.account.address }) }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
  }
}

export async function faucet() {
  const player = getAccount(wagmiConfig).address;
  // a click right after connecting: the key's gas drip is still a block away. Wait for it instead
  // of asking the player to sign the claim themselves.
  if (player && (await ensureDelegateGas(20_000))) return delegateWrite(faucetContract, "claimFor", [player]);
  return send({ ...faucetContract, functionName: "claim" });
}

/** Lets the arena pull stakes (ERC-7984 operator), for 30 days. */
export const approveArena = () =>
  send({ ...token, functionName: "setOperator", args: [ADDRESSES.DarwinArena, Math.floor(Date.now() / 1000) + 30 * 86_400] });

export const setName = (name: string) => send({ ...arena, functionName: "setName", args: [name] });

/** Gas floor of a seat: estimated as "open a match", it may land as "join one" (the bot was
 *  faster), which draws the encrypted mutations (measured 2.1 M vs 3.3 M, plus the token's
 *  transfer-and-call around it). */
export const JOIN_GAS = 7_000_000n;

export const tableStakes = () => readContract(wagmiConfig, { ...arena, functionName: "tableStakes" });

/**
 * The player's only signature of a match (contract v8): the stake goes to the arena as an
 * encrypted transfer-and-call carrying (table, delegate), so there is no operator approval and
 * the browser's delegate key plays the seat from then on. Returns the match id.
 * `onBroadcast`: the stake transaction is signed and sent (not mined yet).
 */
export async function joinTable(table: number, onBroadcast?: () => void): Promise<bigint> {
  const user = getAccount(wagmiConfig).address;
  const d = delegateClients(true);
  if (!user || !d) throw new Error("Connect a wallet first");
  const stake = (await tableStakes())[table];
  const { handle, proof } = await encryptStake(user, stake);
  const data = encodeAbiParameters([{ type: "uint8" }, { type: "address" }], [table, d.account.address]);
  const receipt = await send(
    { ...token, functionName: "confidentialTransferAndCall", args: [ADDRESSES.DarwinArena, handle, proof, data] } as WriteRequest,
    onBroadcast,
    JOIN_GAS,
  );
  const [ev] = parseEventLogs({ abi: DarwinArenaAbi, logs: receipt.logs, eventName: ["MatchCreated", "MatchJoined"] });
  if (!ev) throw new Error("no match event in receipt");
  return ev.args.id;
}

/** The browser's delegate key, when the match named it for one of its seats (v8 stake). */
async function delegateOf(id: bigint): Promise<Hex | null> {
  const d = delegateClients(false);
  if (!d) return null;
  const m = await getMatch(id);
  const mine = m.sessions.some((s) => s.toLowerCase() === d.account.address.toLowerCase());
  return mine ? d.account.address : null;
}

export async function cancelMatch(id: bigint) {
  if (await delegateOf(id)) return delegateWrite(arena, "cancel", [id]);
  return send({ ...arena, functionName: "cancel", args: [id] });
}

/** Locks the basket: sent by the delegate key (no prompt), or by the wallet for an older seat. */
export async function submitBasket(id: bigint, user: Hex, weights: number[]) {
  const d = await delegateOf(id);
  const [{ handles, proof }] = await Promise.all([encryptBasket(d ?? user, weights), d ? ensureDelegateGas() : null]);
  if (d) return delegateWrite(arena, "submitBasket", [id, handles, proof]);
  return send({ ...arena, functionName: "submitBasket", args: [id, handles, proof] });
}

// a rebalance bounced by a due mutation is sent again with the same ciphertexts (the input proof
// is bound to the contract and the sender, not to a nonce): no second 6 s encryption
const rebalanceInputs = new Map<string, ReturnType<typeof encryptBasket>>();
export async function rebalance(id: bigint, user: Hex, weights: number[]) {
  const d = await delegateOf(id);
  const k = `${id}:${d ?? user}:${weights.join(",")}`;
  let enc = rebalanceInputs.get(k);
  if (!enc) {
    enc = encryptBasket(d ?? user, weights);
    enc.catch(() => rebalanceInputs.delete(k));
    rebalanceInputs.set(k, enc);
  }
  const [{ handles, proof }] = await Promise.all([enc, d ? ensureDelegateGas(10_000) : null]);
  if (d) return delegateWrite(arena, "rebalance", [id, handles, proof]);
  return send({ ...arena, functionName: "rebalance", args: [id, handles, proof] });
}

// Permissionless lifecycle steps: the keeper normally runs them, the front can too.
export const claimDraftTimeout = (id: bigint) => send({ ...arena, functionName: "claimDraftTimeout", args: [id] });
export async function applyMutation(id: bigint, k: number) {
  const [kind, asset] = await mutationHandles(id, k);
  const { values, proof } = await publicDecrypt([kind, asset]);
  return send({ ...arena, functionName: "applyMutation", args: [id, Number(values[0]), Number(values[1]), proof] });
}
export const settle = (id: bigint) => send({ ...arena, functionName: "settle", args: [id] });
export async function finalize(id: bigint) {
  const [o, a, b] = await outcomeHandles(id);
  const { values, proof } = await publicDecrypt([o, a, b]);
  return send({ ...arena, functionName: "finalize", args: [id, Number(values[0]), Number(values[1]), Number(values[2]), proof] });
}

// ---------------------------------------------------------------- basket minting

const minterContract = ADDRESSES.BasketMinter ? ({ address: ADDRESSES.BasketMinter, abi: BasketMinterAbi } as const) : null;
export const HAS_MINTER = minterContract !== null;
export const isBasketMinted = (id: bigint) =>
  minterContract ? readContract(wagmiConfig, { ...minterContract, functionName: "minted", args: [id] }) : Promise.resolve(false);
/** Winner only: one encrypted confidential transfer per token, amounts derived from the encrypted weights. */
export const mintBasket = (id: bigint) => {
  if (!minterContract) throw new Error("basket minting is not available on this network");
  return send({ ...minterContract, functionName: "mintBasket", args: [id] });
};

/** EIP-712 signer for the decryption session. */
export const signDecryptSession = (typed: Eip712) =>
  signTypedData(wagmiConfig, {
    domain: typed.domain,
    types: { UserDecryptRequestVerification: [...typed.types.UserDecryptRequestVerification] },
    primaryType: "UserDecryptRequestVerification",
    message: typed.message,
  } as Parameters<typeof signTypedData>[1]);
