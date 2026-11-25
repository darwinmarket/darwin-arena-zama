"use client";

// Practice bot: a real second player that runs in the player's own browser, so a judge alone can
// play a full duel with nothing running on our side. It has its own ephemeral key (localStorage),
// gets test gas once from the server drip (the player's wallet only as a fallback), claims test cUSDC from the faucet (USDCMock minted and
// wrapped into Zama's cUSDCMock), joins the player's table, submits an encrypted basket through
// the relayer SDK exactly like a human, and sometimes rebalances. It signs its own transactions.
import { sendTransaction, waitForTransactionReceipt } from "@wagmi/core";
import { encodeAbiParameters, parseEther, parseEventLogs, zeroAddress, type Hex, type Log } from "viem";
import { asset } from "@/lib/asset";
import { privateKeyToAccount } from "viem/accounts";
import { ArenaFaucetAbi, ConfidentialTokenWrapperAbi, DarwinArenaAbi } from "./abis";
import { ADDRESSES, CHAIN, MatchStatus } from "./config";
import { JOIN_GAS } from "./arena";
import { encryptBasket, encryptStake } from "./fhe";
import { sessionClients, sessionWrite } from "./sessionKey";
import { wagmiConfig } from "./wagmi";

const KEY = `darwin-arena:practice-bot:${CHAIN.id}`;
export const PRACTICE_BOT_NAME = "Practice Bot";

/** Asks the server drip for test gas (no wallet prompt). True when a transfer was sent. */
export async function dripGas(address: Hex): Promise<boolean> {
  try {
    const res = await fetch(asset("/api/gas"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
    const body = (await res.json()) as { ok?: boolean; funded?: boolean };
    return !!body.ok && !!body.funded;
  } catch {
    return false;
  }
}
/** Gas the player's wallet sends the bot once (FHE transactions are cheap on Sepolia). */
const GAS_TOP_UP = parseEther("0.003");
const MIN_GAS = parseEther("0.003"); // a fixed-gas apply or seat reserves up to 0.0007 ETH
export function practiceBot() {
  const { account, pub } = sessionClients(true)!;
  // every transaction of the session key goes through one serialized queue (no nonce races)
  const write = (address: Hex, abi: readonly unknown[], functionName: string, args: readonly unknown[] = [], fixedGas?: bigint) =>
    sessionWrite({ address, abi }, functionName, args, 0n, fixedGas);

  const read = (address: Hex, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []) =>
    pub.readContract({ address, abi, functionName, args } as never) as Promise<unknown>;

  return {
    address: account.address,

    /** One-time gas for this browser's session key (autopilot + practice bot), from the player's wallet. */
    async fundGas(onStep: (s: string) => void) {
      if ((await pub.getBalance({ address: account.address })) < MIN_GAS) {
        // the server drip first (no wallet prompt), the player's wallet only as a fallback
        if (await dripGas(account.address)) {
          for (let i = 0; i < 20 && (await pub.getBalance({ address: account.address })) < MIN_GAS; i++) await new Promise((r) => setTimeout(r, 2000));
          if ((await pub.getBalance({ address: account.address })) >= MIN_GAS) return;
        }
        onStep("Funding this browser's session key (0.003 SepETH, once)…");
        const hash = await sendTransaction(wagmiConfig, { to: account.address, value: GAS_TOP_UP });
        await waitForTransactionReceipt(wagmiConfig, { hash });
      }
    },

    async hasGas() {
      return (await pub.getBalance({ address: account.address })) >= MIN_GAS;
    },

    /** Gas, stake from the faucet, name. Each step is skipped once done (v8: no arena approval). */
    async prepare(onStep: (s: string) => void, fund = true) {
      if (fund) await this.fundGas(onStep);
      const last = (await read(ADDRESSES.ArenaFaucet, ArenaFaucetAbi, "lastClaim", [account.address])) as bigint;
      if (last === 0n || BigInt(Math.floor(Date.now() / 1000)) > last + 3600n) {
        onStep("Practice bot claims test cUSDC…");
        await write(ADDRESSES.ArenaFaucet, ArenaFaucetAbi, "claim");
      }
      const profile = (await read(ADDRESSES.DarwinArena, DarwinArenaAbi, "getProfile", [account.address])) as { name: string };
      if (profile.name !== PRACTICE_BOT_NAME) await write(ADDRESSES.DarwinArena, DarwinArenaAbi, "setName", [PRACTICE_BOT_NAME]);
    },

    /** Takes a seat; returns the match id it landed in. */
    async join(table: number): Promise<bigint> {
      // its own encrypted stake as a transfer-and-call, like a player (no delegate: it plays itself)
      const stake = ((await read(ADDRESSES.DarwinArena, DarwinArenaAbi, "tableStakes")) as readonly bigint[])[table];
      const { handle, proof } = await encryptStake(account.address, stake);
      const data = encodeAbiParameters([{ type: "uint8" }, { type: "address" }], [table, zeroAddress]);
      const receipt = (await write(ADDRESSES.StakeToken, ConfidentialTokenWrapperAbi, "confidentialTransferAndCall", [ADDRESSES.DarwinArena, handle, proof, data], JOIN_GAS)) as { logs: Log[] };
      const [ev] = parseEventLogs({ abi: DarwinArenaAbi, logs: receipt.logs, eventName: ["MatchCreated", "MatchJoined"] });
      return ev ? ev.args.id : 0n;
    },

    async cancel(id: bigint) {
      await write(ADDRESSES.DarwinArena, DarwinArenaAbi, "cancel", [id]);
    },

    /** Encrypts a random valid basket in the browser and submits it with its input proof. */
    async submit(id: bigint) {
      const { handles, proof } = await encryptBasket(account.address, randomBasket());
      await write(ADDRESSES.DarwinArena, DarwinArenaAbi, "submitBasket", [id, handles, proof]);
    },

    async rebalance(id: bigint) {
      const { handles, proof } = await encryptBasket(account.address, randomBasket());
      await write(ADDRESSES.DarwinArena, DarwinArenaAbi, "rebalance", [id, handles, proof]);
    },

    async status(id: bigint) {
      const m = (await read(ADDRESSES.DarwinArena, DarwinArenaAbi, "getMatch", [id])) as {
        status: number;
        players: readonly [Hex, Hex];
        submitted: readonly [boolean, boolean];
        rebalances: readonly [number, number];
      };
      const side = m.players[0].toLowerCase() === account.address.toLowerCase() ? 0 : m.players[1].toLowerCase() === account.address.toLowerCase() ? 1 : -1;
      const i = (side < 0 ? 0 : side) as 0 | 1;
      return { status: Number(m.status), side, submitted: side >= 0 && m.submitted[i], rebalances: side >= 0 ? Number(m.rebalances[i]) : 0 };
    },
  };
}

export type PracticeBot = ReturnType<typeof practiceBot>;

let warming: Promise<boolean> | null = null;
/**
 * Prepares the bot's seat in the background (faucet claim, arena approval, name: one 12 s block
 * each), so that summoning it later is a single joinTable. Never asks the wallet: does nothing
 * until this browser's session key has gas. Resolves true when the bot is ready.
 */
export function warmPracticeBot(): Promise<boolean> {
  if (!sessionClients(true)) return Promise.resolve(false);
  warming ??= (async () => {
    const bot = practiceBot();
    if (!(await bot.hasGas())) return false;
    await bot.prepare(() => {}, false);
    return true;
  })().then(
    (ready) => {
      if (!ready) warming = null; // try again once the session key is funded
      return ready;
    },
    (e) => {
      warming = null;
      throw e;
    },
  );
  return warming;
}
export const isPracticeBot = (address: string) =>
  typeof window !== "undefined" && !!localStorage.getItem(KEY) && privateKeyToAccount(localStorage.getItem(KEY) as Hex).address.toLowerCase() === address.toLowerCase();

/** Random valid basket: 3 to 5 legs, 20 units of 5 %, every leg at least 5 %. */
export function randomBasket(): number[] {
  const legs = 3 + Math.floor(Math.random() * 3);
  const assets = [0, 1, 2, 3, 4, 5].sort(() => Math.random() - 0.5).slice(0, legs);
  const w = [0, 0, 0, 0, 0, 0];
  for (const a of assets) w[a] = 1;
  for (let left = 20 - legs; left > 0; left--) w[assets[Math.floor(Math.random() * legs)]] += 1;
  return w;
}

export { MatchStatus };
