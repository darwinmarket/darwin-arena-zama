"use client";

// Practice bot: a real second player that runs in the player's own browser, so a judge alone can
// play a full duel with nothing running on our side. It has its own ephemeral key (localStorage),
// gets gas once from the player's wallet, claims test cUSDC from the faucet (USDCMock minted and
// wrapped into Zama's cUSDCMock), joins the player's table, submits an encrypted basket through
// the relayer SDK exactly like a human, and sometimes rebalances. It signs its own transactions.
import { sendTransaction, waitForTransactionReceipt } from "@wagmi/core";
import { createPublicClient, createWalletClient, http, parseEther, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ArenaFaucetAbi, ConfidentialTokenWrapperAbi, DarwinArenaAbi } from "./abis";
import { ADDRESSES, CHAIN, MatchStatus, RPC_URL } from "./config";
import { encryptBasket } from "./fhe";
import { wagmiConfig } from "./wagmi";

const KEY = `darwin-arena:practice-bot:${CHAIN.id}`;
export const PRACTICE_BOT_NAME = "Practice Bot";
/** Gas the player's wallet sends the bot once (FHE transactions are cheap on Sepolia). */
const GAS_TOP_UP = parseEther("0.003");
const MIN_GAS = parseEther("0.001");
const TX_GAS_CAP = 16_000_000n;

function botKey(): Hex {
  let k = localStorage.getItem(KEY) as Hex | null;
  if (!k) {
    k = generatePrivateKey();
    localStorage.setItem(KEY, k);
  }
  return k;
}

export function practiceBot() {
  const account = privateKeyToAccount(botKey());
  const transport = http(RPC_URL);
  const pub = createPublicClient({ chain: CHAIN, transport });
  const wallet = createWalletClient({ chain: CHAIN, transport, account });

  async function write(address: Hex, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []) {
    const req = { address, abi, functionName, args, account } as never;
    const estimate = await pub.estimateContractGas(req);
    const gas = estimate * 2n > TX_GAS_CAP ? TX_GAS_CAP : estimate * 2n;
    const hash = await wallet.writeContract({ ...(req as object), gas } as never);
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`practice bot: ${functionName} reverted`);
    return receipt;
  }

  const read = (address: Hex, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []) =>
    pub.readContract({ address, abi, functionName, args } as never) as Promise<unknown>;

  return {
    address: account.address,

    /** One-time gas for this browser's session key (autopilot + practice bot), from the player's wallet. */
    async fundGas(onStep: (s: string) => void) {
      if ((await pub.getBalance({ address: account.address })) < MIN_GAS) {
        onStep("Funding this browser's session key (0.003 SepETH, once)…");
        const hash = await sendTransaction(wagmiConfig, { to: account.address, value: GAS_TOP_UP });
        await waitForTransactionReceipt(wagmiConfig, { hash });
      }
    },

    /** Gas, stake from the faucet, arena approval, name. */
    async prepare(onStep: (s: string) => void) {
      await this.fundGas(onStep);
      const last = (await read(ADDRESSES.ArenaFaucet, ArenaFaucetAbi, "lastClaim", [account.address])) as bigint;
      if (last === 0n || BigInt(Math.floor(Date.now() / 1000)) > last + 3600n) {
        onStep("Practice bot claims test cUSDC…");
        await write(ADDRESSES.ArenaFaucet, ArenaFaucetAbi, "claim");
      }
      const approved = (await read(ADDRESSES.StakeToken, ConfidentialTokenWrapperAbi, "isOperator", [account.address, ADDRESSES.DarwinArena])) as boolean;
      if (!approved) {
        onStep("Practice bot approves the arena…");
        await write(ADDRESSES.StakeToken, ConfidentialTokenWrapperAbi, "setOperator", [ADDRESSES.DarwinArena, Math.floor(Date.now() / 1000) + 30 * 86_400]);
      }
      const profile = (await read(ADDRESSES.DarwinArena, DarwinArenaAbi, "getProfile", [account.address])) as { name: string };
      if (profile.name !== PRACTICE_BOT_NAME) await write(ADDRESSES.DarwinArena, DarwinArenaAbi, "setName", [PRACTICE_BOT_NAME]);
    },

    async join(table: number) {
      await write(ADDRESSES.DarwinArena, DarwinArenaAbi, "joinTable", [table]);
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
