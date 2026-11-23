/**
 * End-to-end round, scripted: a "player" wallet claims the faucet, joins The Arena (5 cUSDC),
 * gets matched with the bot, drafts an encrypted basket, rebalances once, and waits for the
 * keeper to reveal mutations, settle and finalize. Then it user-decrypts its own basket and
 * balance. Needs the keeper + bot running (npm run keeper).
 *
 * Localhost: FAST=1 fast-forwards chain time so a 5 minute duel takes about a minute.
 * Sepolia: PLAYER_KEY must hold a little ETH.
 */
import { HDNodeWallet, Wallet } from "ethers";
import { ADDRESSES, NETWORK, contracts, log, provider, send } from "./env";
import { encryptWeights, fhe } from "./fhe";
import { gamerHandle } from "./handles";
import { Status } from "./keeper";

const FAST = process.env.FAST === "1" && NETWORK === "localhost";
const playerKey =
  process.env.PLAYER_KEY ??
  (NETWORK === "localhost"
    ? HDNodeWallet.fromPhrase("test test test test test test test test test test test junk", undefined, "m/44'/60'/0'/0/3").privateKey
    : undefined);
if (!playerKey) throw new Error("PLAYER_KEY required on sepolia");
const raw = new Wallet(playerKey, provider);
const player = raw;
const me = raw.address;
const { arena, token, faucet } = contracts(player);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ASSETS = ["cWETH", "cWBTC", "cZAMA", "cXAUt", "cPENDLE", "ctGBP"];

async function userDecrypt(handles: string[], contract: string): Promise<bigint[]> {
  const inst = await fhe();
  const kp = inst.generateKeypair();
  const start = Math.floor(Date.now() / 1000);
  const eip712 = inst.createEIP712(kp.publicKey, [contract], start, 1);
  const sig = await raw.signTypedData(
    eip712.domain,
    { UserDecryptRequestVerification: [...eip712.types.UserDecryptRequestVerification] },
    eip712.message,
  );
  const res = await inst.userDecrypt(
    handles.map((handle) => ({ handle, contractAddress: contract })),
    kp.privateKey,
    kp.publicKey,
    sig.replace("0x", ""),
    [contract],
    me,
    start,
    1,
  );
  return handles.map((h) => BigInt((res as Record<string, bigint | boolean | string>)[h] as bigint));
}

async function balance(): Promise<number> {
  const h: string = await token.confidentialBalanceOf(me);
  if (/^0x0+$/.test(h)) return 0;
  const [v] = await userDecrypt([h], ADDRESSES.StakeToken);
  return Number(v) / 1e6;
}

async function fastForward(seconds: number) {
  if (!FAST) return;
  await provider.send("evm_increaseTime", [seconds]);
  await provider.send("evm_mine", []);
}

log("e2e", `player ${me} on ${NETWORK}`);
try {
  await send(faucet, "claim");
  log("e2e", "faucet claimed");
} catch {
  log("e2e", "faucet on cooldown");
}
await send(token, "setOperator", ADDRESSES.DarwinArena, Math.floor(Date.now() / 1000) + 86_400 * 30);
await send(arena, "setName", gamerHandle(Number(BigInt(me) % 100_000n)));
log("e2e", `balance before: ${await balance()} cUSDC`);

// Reuse my waiting match if a previous run left one open, otherwise sit down.
let id: bigint = await arena.openMatchOfTable(1);
if (id === 0n || (await arena.getMatch(id)).players[0] !== me) {
  const receipt = await send(arena, "joinTable", 1);
  const ev = receipt!.logs
    .map((l: { topics: string[]; data: string }) => arena.interface.parseLog(l))
    .find((e: { name: string } | null) => e?.name === "MatchCreated" || e?.name === "MatchJoined");
  id = ev!.args.id as bigint;
}
log("e2e", `seated in match ${id}, waiting for an opponent`);
for (;;) {
  const m = await arena.getMatch(id);
  if (Number(m.status) === Status.Drafting) break;
  await fastForward(4);
  await sleep(2000);
}

const basket = [10, 6, 4, 0, 0, 0]; // SOL 50 %, JUP 30 %, BONK 20 %
const enc = await encryptWeights(ADDRESSES.DarwinArena, me, basket);
await send(arena, "submitBasket", id, enc.handles, enc.proof);
log("e2e", "encrypted basket submitted");

let rebalanced = false;
let lastStatus = -1;
let applied = 0;
for (;;) {
  const m = await arena.getMatch(id);
  const status = Number(m.status);
  if (status !== lastStatus) log("e2e", `status ${Object.keys(Status)[status]}`), (lastStatus = status);
  if (Number(m.mutationsApplied) > applied) {
    applied = Number(m.mutationsApplied);
    const k = applied - 1;
    log("e2e", `mutation ${k + 1}: ${["DOUBLE", "FREEZE", "SWAP"][Number(m.mutationKinds[k])]} on ${ASSETS[Number(m.mutationAssets[k])]}`);
  }
  if (status === Status.Live && !rebalanced && applied >= 1) {
    const block = await provider.getBlock("latest");
    // stay clear of the next mutation: the contract rejects a rebalance while one is due
    const pending = applied < 3 && Number(block!.timestamp) >= Number(m.startAt) + [60, 150, 240][applied] - 30;
    if (!pending) {
      const frozen = Number(m.frozenAsset) !== 255 && Number(block!.timestamp) < Number(m.frozenUntil);
      if (!frozen) {
        const next = [0, 0, 10, 5, 5, 0]; // BONK 50 %, WIF 25 %, JTO 25 %
        const r = await encryptWeights(ADDRESSES.DarwinArena, me, next);
        await send(arena, "rebalance", id, r.handles, r.proof);
        log("e2e", "rebalanced (encrypted)");
      }
      rebalanced = true;
    }
  }
  if (status === Status.Finalized) break;
  await fastForward(6);
  await sleep(2500);
}

const m = await arena.getMatch(id);
const outcome = ["DRAW", "A WINS", "B WINS", "VOID"][Number(m.outcome)];
const side = m.players[0] === me ? 0 : 1;
const score = (s: bigint) => (Number(s) - 2 ** 31) / 200_000;
log("e2e", `outcome ${outcome}, I am ${side === 0 ? "A" : "B"}`);
log("e2e", `scores: A ${score(m.finalScores[0]).toFixed(4)} %, B ${score(m.finalScores[1]).toFixed(4)} %`);
const wh: string[] = await arena.weightHandles(id, me);
log("e2e", `my final basket (user-decrypted): ${(await userDecrypt(wh, ADDRESSES.DarwinArena)).join(",")}`);
log("e2e", `balance after: ${await balance()} cUSDC`);
const p = await arena.getProfile(me);
log("e2e", `profile: ${p.points} pts, ${p.wins}W ${p.losses}L ${p.draws}D`);
process.exit(0);
