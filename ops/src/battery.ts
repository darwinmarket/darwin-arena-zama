/**
 * On-chain test battery: many players, many full duels in parallel on the live deployment.
 *
 *  - N fresh player wallets (HD mnemonic in ~/.config/zama/battery.mnemonic, never printed),
 *    funded with gas by the deployer, bankrolled by minting USDCMock and wrapping it into the
 *    stake token (Zama's cUSDCMock on Sepolia), arena approved as ERC-7984 operator.
 *  - Waves of concurrent duels across the three tables: random baskets, rebalances, identical
 *    baskets (draw), missing basket (forfeit), nobody drafting (draw), invalid basket, unfunded
 *    seat (void), cancelled open match.
 *  - Every duel is verified end to end: outcome vs scenario expectation, and both players'
 *    encrypted balances user-decrypted before and after against the expected payout.
 *
 * Requires the keeper running WITHOUT the bot (ROLE=keeper), so the bot does not take seats.
 * `NETWORK=sepolia WAVES=4 PLAYERS=16 npm run battery`
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Contract, HDNodeWallet, Mnemonic, NonceManager, Wallet, formatEther, parseEther, randomBytes } from "ethers";
import { ADDRESSES, NETWORK, contracts, log, provider, send, stakeUnderlying, wallet } from "./env";
import { encryptWeights, fhe } from "./fhe";
import { randomBasket } from "./bot";
import { uniqueHandles } from "./handles";
import { BasketMinterAbi } from "../../src/lib/chain/abis";
import { Status } from "./keeper";

const PLAYERS = Number(process.env.PLAYERS ?? 16);
const WAVES = Number(process.env.WAVES ?? 4);
const GAS_EACH = parseEther(process.env.GAS_EACH ?? "0.03");
const BANKROLL = 1_000n * 1_000_000n; // 1,000 cUSDC each
const STAKES = [1_000_000n, 5_000_000n, 20_000_000n];
const ASSETS = ["cWETH", "cWBTC", "cZAMA", "cXAUt", "cPENDLE", "ctGBP"];
const KINDS = ["DOUBLE", "FREEZE", "SWAP"];
const OUTCOMES = ["DRAW", "A_WINS", "B_WINS", "VOID"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- players

/** Leaderboard-friendly handles, stable per HD index (seeded by network). */
const HANDLES = uniqueHandles(64, NETWORK === "sepolia" ? 1 : 1000);

function mnemonic(): Mnemonic {
  const dir = join(homedir(), ".config", "zama");
  const file = join(dir, `battery-${NETWORK}.mnemonic`);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, Mnemonic.fromEntropy(randomBytes(16)).phrase + "\n", { mode: 0o600 });
  }
  return Mnemonic.fromPhrase(readFileSync(file, "utf8").trim());
}

interface Player {
  i: number;
  address: string;
  raw: Wallet;
  signer: NonceManager;
  arena: Contract;
  token: Contract;
  session?: { publicKey: string; privateKey: string; signature: string; start: number };
  busy: boolean;
}

function makePlayers(n: number): Player[] {
  const m = mnemonic();
  return Array.from({ length: n }, (_, i) => {
    const raw = new Wallet(HDNodeWallet.fromMnemonic(m, `m/44'/60'/0'/0/${i}`).privateKey, provider);
    const signer = new NonceManager(raw);
    const c = contracts(signer);
    return { i, address: raw.address, raw, signer, arena: c.arena, token: c.token, busy: false };
  });
}

/** Balance once the RPC view has settled: the handle must be identical on two reads 8 s apart. */
async function settledBalance(p: Player): Promise<bigint> {
  let prev: string = await p.token.confidentialBalanceOf(p.address);
  for (let i = 0; i < 5; i++) {
    await sleep(8000);
    const h: string = await p.token.confidentialBalanceOf(p.address);
    if (h === prev) break;
    prev = h;
  }
  return balanceOf(p);
}

async function balanceOf(p: Player): Promise<bigint> {
  const h: string = await p.token.confidentialBalanceOf(p.address);
  if (/^0x0+$/.test(h)) return 0n;
  const inst = await fhe();
  if (!p.session) {
    const kp = inst.generateKeypair();
    const start = Math.floor(Date.now() / 1000);
    const eip712 = inst.createEIP712(kp.publicKey, [ADDRESSES.StakeToken], start, 1);
    const signature = await p.raw.signTypedData(
      eip712.domain,
      { UserDecryptRequestVerification: [...eip712.types.UserDecryptRequestVerification] },
      eip712.message,
    );
    p.session = { publicKey: kp.publicKey, privateKey: kp.privateKey, signature, start };
  }
  const s = p.session;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await inst.userDecrypt(
        [{ handle: h, contractAddress: ADDRESSES.StakeToken }],
        s.privateKey,
        s.publicKey,
        s.signature.replace("0x", ""),
        [ADDRESSES.StakeToken],
        p.address,
        s.start,
        1,
      );
      return BigInt((res as Record<string, bigint>)[h]);
    } catch (e) {
      if (attempt >= 3) throw e;
      await sleep(4000);
    }
  }
}

/** Gas from the deployer, bankroll (mint + wrap), operator approval, nickname. */
async function prepare(players: Player[], unfunded: Player) {
  const deployer = new NonceManager(wallet("deployer"));
  for (const p of [...players, unfunded]) {
    const bal = await provider.getBalance(p.address);
    if (bal < GAS_EACH / 2n) {
      await (await deployer.sendTransaction({ to: p.address, value: GAS_EACH - bal })).wait();
    }
  }
  // load-balanced RPC nodes may not see the funding yet: wait until every wallet does
  for (const p of [...players, unfunded]) {
    while ((await provider.getBalance(p.address)) < GAS_EACH / 2n) await sleep(3000);
  }
  log("battery", `gas ok for ${players.length + 1} wallets`);
  const until = Math.floor(Date.now() / 1000) + 30 * 86_400;
  await Promise.all(
    [...players, unfunded].map(async (p) => {
      const op: boolean = await p.token.isOperator(p.address, ADDRESSES.DarwinArena);
      if (!op) await send(p.token, "setOperator", ADDRESSES.DarwinArena, until);
      if (p === unfunded) return;
      const usdc = await stakeUnderlying(p.signer);
      await send(usdc, "mint", p.address, BANKROLL);
      await send(usdc, "approve", ADDRESSES.StakeToken, BANKROLL);
      await send(p.token, "wrap", p.address, BANKROLL);
      await send(p.arena, "setName", HANDLES[p.i]);
    }),
  );
  log("battery", "bankrolls wrapped, arena approved");
}

// ---------------------------------------------------------------- scenarios

type Draft = "random" | "fixed" | "invalid" | "none";
interface Scenario {
  name: string;
  table: number;
  a: Draft;
  b: Draft;
  rebalanceA?: boolean;
  rebalanceB?: boolean;
  unfundedB?: boolean;
  /** Expected outcome code, when the scenario determines it. */
  expect?: number;
}

const FIXED = [8, 6, 0, 6, 0, 0]; // identical baskets -> identical scores whatever the mutations
const INVALID = [10, 10, 0, 0, 0, 0]; // 2 legs: flagged invalid in FHE, loses at settlement

function waves(n: number): Scenario[][] {
  const r = (table: number, rb = false): Scenario => ({ name: `random t${table}${rb ? " +rebalance" : ""}`, table, a: "random", b: "random", rebalanceA: rb, rebalanceB: rb && table !== 0 });
  const special: Scenario[] = [
    { name: "identical baskets -> draw", table: 1, a: "fixed", b: "fixed", expect: 0 },
    { name: "identical baskets -> draw", table: 0, a: "fixed", b: "fixed", expect: 0 },
    { name: "B never drafts -> A wins by forfeit", table: 1, a: "random", b: "none", expect: 1 },
    { name: "A never drafts -> B wins by forfeit", table: 2, a: "none", b: "random", expect: 2 },
    { name: "nobody drafts -> draw", table: 0, a: "none", b: "none", expect: 0 },
    { name: "A invalid basket -> B wins", table: 1, a: "invalid", b: "random", expect: 2 },
    { name: "B invalid basket -> A wins", table: 2, a: "random", b: "invalid", rebalanceA: true, expect: 1 },
    { name: "unfunded seat -> void", table: 1, a: "random", b: "random", unfundedB: true, expect: 3 },
  ];
  const plan: Scenario[][] = [
    [r(0), r(0), r(0, true), r(1), r(1, true), r(1, true), r(2), r(2, true)],
    special,
  ];
  if (process.env.SCENARIOS === "rebalance") return Array.from({ length: n }, () => [0, 1, 2, 0, 1, 2, 1, 2].map((t) => ({ ...r(t, true), rebalanceB: true })));
  while (plan.length < n) plan.push([r(0, true), r(1), r(1, true), r(2), r(2, true), r(0), r(1, true), r(2, true)]);
  return plan.slice(0, n);
}

// ---------------------------------------------------------------- duel runner

interface Result {
  wave: number;
  scenario: string;
  table: number;
  id?: string;
  a?: string;
  b?: string;
  outcome?: string;
  scoreA?: number;
  scoreB?: number;
  mutations?: string[];
  rebalances?: number[];
  deltaA?: string;
  deltaB?: string;
  expectedDeltaA?: string;
  expectedDeltaB?: string;
  seconds?: number;
  basketMinted?: boolean;
  ok: boolean;
  error?: string;
}

const tableLocks = new Map<number, Promise<unknown>>();
async function withTableLock<T>(table: number, fn: () => Promise<T>): Promise<T> {
  const prev = tableLocks.get(table) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((r) => (release = r));
  tableLocks.set(table, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

function eventId(arena: Contract, receipt: { logs: { topics: readonly string[]; data: string }[] }, name: string): bigint | undefined {
  for (const l of receipt.logs) {
    try {
      const ev = arena.interface.parseLog(l);
      if (ev?.name === name) return ev.args.id as bigint;
    } catch {}
  }
}

const weightsFor = (d: Draft) => (d === "fixed" ? FIXED : d === "invalid" ? INVALID : randomBasket());

async function runDuel(wave: number, sc: Scenario, A: Player, B: Player): Promise<Result> {
  const t0 = Date.now();
  const res: Result = { wave, scenario: sc.name, table: sc.table, a: A.address, b: B.address, ok: false };
  try {
    const [a0, b0] = await Promise.all([settledBalance(A), settledBalance(B)]);
    // Seat A (opens) then B (joins), atomically per table so pairs never interleave
    const id = await withTableLock(sc.table, async () => {
      const ra = await send(A.arena, "joinTable", sc.table);
      const created = eventId(A.arena, ra, "MatchCreated");
      if (!created) throw new Error("A did not open a match (table already had a waiting player)");
      const rb = await send(B.arena, "joinTable", sc.table);
      const joined = eventId(B.arena, rb, "MatchJoined");
      if (joined !== created) throw new Error(`B joined ${joined} instead of ${created}`);
      return created;
    });
    res.id = id.toString();
    log("battery", `w${wave} #${id} ${sc.name}: seated`);

    const submit = async (p: Player, d: Draft) => {
      if (d === "none") return;
      const { handles, proof } = await encryptWeights(ADDRESSES.DarwinArena, p.address, weightsFor(d));
      await send(p.arena, "submitBasket", id, handles, proof);
    };
    await Promise.all([submit(A, sc.a), submit(B, sc.b)]);

    // Play: optional rebalances in the quiet window after the first mutation, then wait.
    const wanted = [sc.rebalanceA ? A : null, sc.rebalanceB ? B : null].filter(Boolean) as Player[];
    const done = new Set<Player>();
    const deadline = Date.now() + 25 * 60_000;
    let final: Awaited<ReturnType<typeof A.arena.getMatch>> | undefined;
    for (;;) {
      if (Date.now() > deadline) throw new Error("timeout waiting for finalization");
      const m = await A.arena.getMatch(id);
      const status = Number(m.status);
      if (status === Status.Finalized) {
        final = m; // outcome read from the same view that shows Finalized (no stale re-read)
        break;
      }
      if (status === Status.Live && wanted.length) {
        const now = Number((await provider.getBlock("latest"))!.timestamp);
        const start = Number(m.startAt);
        const applied = Number(m.mutationsApplied);
        // quiet windows between mutations (rebalances are refused while one is due)
        const inWindow = (applied === 1 && now <= start + 150 - 35) || (applied === 2 && now <= start + 240 - 35);
        const frozen = Number(m.frozenAsset) !== 255 && now < Number(m.frozenUntil);
        if (inWindow && !frozen) {
          await Promise.all(
            wanted
              .filter((p) => !done.has(p))
              .map(async (p) => {
                done.add(p);
                const { handles, proof } = await encryptWeights(ADDRESSES.DarwinArena, p.address, randomBasket());
                await send(p.arena, "rebalance", id, handles, proof);
              }),
          );
        }
      }
      await sleep(6000);
    }

    const m = final!;
    const outcome = Number(m.outcome);
    res.outcome = OUTCOMES[outcome];
    res.scoreA = (Number(m.finalScores[0]) - 2 ** 31) / 200_000;
    res.scoreB = (Number(m.finalScores[1]) - 2 ** 31) / 200_000;
    res.mutations = Array.from({ length: Number(m.mutationsApplied) }, (_, k) => `${KINDS[Number(m.mutationKinds[k])]} ${ASSETS[Number(m.mutationAssets[k])]}`);
    res.rebalances = [Number(m.rebalances[0]), Number(m.rebalances[1])];

    const [a1, b1] = await Promise.all([settledBalance(A), settledBalance(B)]);
    const S = STAKES[sc.table];
    const win = (S * 2n * 95n) / 100n - S;
    const [ea, eb] =
      outcome === 1 ? [win, -S] : outcome === 2 ? [-S, win] : [0n, 0n]; // draw and void refund
    res.deltaA = fmt(a1 - a0);
    res.deltaB = fmt(b1 - b0);
    res.expectedDeltaA = fmt(ea);
    res.expectedDeltaB = fmt(eb);
    const payoutOk = a1 - a0 === ea && b1 - b0 === eb;
    // Winners of a played duel mint their basket as Zama confidential tokens
    const minterAddr = (ADDRESSES as unknown as Record<string, string>).BasketMinter;
    if (minterAddr && (outcome === 1 || outcome === 2) && !m.forfeit) {
      const winner = outcome === 1 ? A : B;
      const minter = new Contract(minterAddr, BasketMinterAbi, winner.signer);
      await send(minter, "mintBasket", id);
      res.basketMinted = true;
    }
    const outcomeOk = sc.expect === undefined || sc.expect === outcome;
    res.ok = payoutOk && outcomeOk;
    if (!payoutOk) res.error = "payout mismatch";
    if (!outcomeOk) res.error = `expected ${OUTCOMES[sc.expect!]}`;
  } catch (e) {
    res.error = ((e as { shortMessage?: string; message?: string }).shortMessage ?? (e as Error).message).slice(0, 240);
  }
  res.seconds = Math.round((Date.now() - t0) / 1000);
  log("battery", `w${wave} #${res.id ?? "?"} ${sc.name}: ${res.ok ? "PASS" : "FAIL"} ${res.outcome ?? ""} ${res.error ?? ""} (${res.seconds}s)`);
  return res;
}

const fmt = (v: bigint) => `${v < 0n ? "-" : "+"}${(Number(v < 0n ? -v : v) / 1e6).toFixed(2)}`;

// ---------------------------------------------------------------- main

const deployerAddr = wallet("deployer").address;
const ethStart = await provider.getBalance(deployerAddr);
const all = makePlayers(PLAYERS + 1);
const unfunded = all[PLAYERS];
const players = all.slice(0, PLAYERS);
log("battery", `${NETWORK}: ${PLAYERS} players + 1 unfunded, ${WAVES} waves, arena ${ADDRESSES.DarwinArena}`);
await prepare(players, unfunded);

const results: Result[] = [];
const plan = waves(WAVES);

// Extra: an open match withdrawn before anyone joins must refund the stake.
{
  const p = players[0];
  const before = await settledBalance(p);
  const r = await withTableLock(2, async () => {
    const receipt = await send(p.arena, "joinTable", 2);
    const id = eventId(p.arena, receipt, "MatchCreated")!;
    await send(p.arena, "cancel", id);
    return id;
  });
  const after = await settledBalance(p);
  results.push({ wave: 0, scenario: "open match cancelled -> refund", table: 2, id: r.toString(), ok: after === before, deltaA: fmt(after - before), expectedDeltaA: "+0.00" });
  log("battery", `w0 #${r} cancel: ${after === before ? "PASS" : "FAIL"}`);
}

// Extra: join race. A waits at a table, B and C join at the same instant: exactly one fills A's
// match, the other must transparently open a new match (no revert), which it then withdraws.
// Nobody drafts in A's match: draw by timeout, every stake refunded.
if (players.length >= 3) {
  const [A, B, C] = players.slice(-3);
  const t0 = Date.now();
  const before = await Promise.all([A, B, C].map(settledBalance));
  const res: Result = { wave: 0, scenario: "join race: two players join the same waiting match", table: 0, ok: false };
  try {
    const id = await withTableLock(0, async () => {
      const ra = await send(A.arena, "joinTable", 0);
      const opened = eventId(A.arena, ra, "MatchCreated")!;
      const [rb, rc] = await Promise.all([send(B.arena, "joinTable", 0), send(C.arena, "joinTable", 0)]);
      const joined = [eventId(B.arena, rb, "MatchJoined"), eventId(C.arena, rc, "MatchJoined")];
      const created = [eventId(B.arena, rb, "MatchCreated"), eventId(C.arena, rc, "MatchCreated")];
      const winners = joined.filter((x) => x === opened).length;
      const loser = created[0] !== undefined ? B : C;
      const loserMatch = created[0] ?? created[1];
      if (winners !== 1 || loserMatch === undefined) throw new Error(`race: ${winners} joins, created ${created.join(",")}`);
      await send(loser.arena, "cancel", loserMatch);
      return opened;
    });
    res.id = id.toString();
    for (;;) {
      const m = await A.arena.getMatch(id);
      if (Number(m.status) === Status.Finalized) {
        res.outcome = OUTCOMES[Number(m.outcome)];
        break;
      }
      if (Date.now() - t0 > 15 * 60_000) throw new Error("timeout");
      await sleep(6000);
    }
    const after = await Promise.all([A, B, C].map(settledBalance));
    res.ok = res.outcome === "DRAW" && after.every((v, i) => v === before[i]);
    if (!res.ok) res.error = `balances ${before.map(String)} -> ${after.map(String)}`;
  } catch (e) {
    res.error = ((e as Error).message ?? "").slice(0, 200);
  }
  res.seconds = Math.round((Date.now() - t0) / 1000);
  results.push(res);
  log("battery", `w0 #${res.id ?? "?"} join race: ${res.ok ? "PASS" : "FAIL"} ${res.error ?? ""}`);
}

for (let w = 0; w < plan.length; w++) {
  // as many duels as there are free pairs (the unfunded scenario only needs one funded player)
  const wave = plan[w].slice(0, Math.floor(PLAYERS / 2));
  log("battery", `wave ${w + 1}/${plan.length}: ${wave.length} concurrent duels`);
  const free = [...players];
  const jobs = wave.map((sc) => {
    const A = free.shift()!;
    const B = sc.unfundedB ? unfunded : free.shift()!;
    return runDuel(w + 1, sc, A, B);
  });
  results.push(...(await Promise.all(jobs)));
}

const ethEnd = await provider.getBalance(deployerAddr);
const pass = results.filter((r) => r.ok).length;
const summary = {
  network: NETWORK,
  arena: ADDRESSES.DarwinArena,
  stakeToken: ADDRESSES.StakeToken,
  players: PLAYERS,
  duels: results.length,
  pass,
  fail: results.length - pass,
  outcomes: Object.fromEntries(OUTCOMES.map((o) => [o, results.filter((r) => r.outcome === o).length])),
  mutations: Object.fromEntries(KINDS.map((k) => [k, results.flatMap((r) => r.mutations ?? []).filter((m) => m.startsWith(k)).length])),
  rebalances: results.reduce((s, r) => s + (r.rebalances?.[0] ?? 0) + (r.rebalances?.[1] ?? 0), 0),
  basketsMinted: results.filter((r) => r.basketMinted).length,
  deployerEthSpent: formatEther(ethStart - ethEnd),
  deployerEthLeft: formatEther(ethEnd),
  finishedAt: new Date().toISOString(),
};
const outDir = join(import.meta.dirname, "..", "battery-results");
mkdirSync(outDir, { recursive: true });
const file = join(outDir, `${NETWORK}-${summary.finishedAt.replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
log("battery", `results written to ${file}`);
process.exit(summary.fail ? 1 : 0);
