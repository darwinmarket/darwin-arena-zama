"use client";

// Keys that live in this browser, each sending its transactions through its own queue: sent one
// at a time, with a locally tracked nonce, so nothing races for a nonce (mined in parallel). Nonce clashes (e.g. a second
// tab using the same key) and RPC hiccups are retried invisibly.
//
//  - the session key: the practice bot's seat and the autopilot (permissionless keeper duties,
//    price pushes). Its storage key is historical (it started as the bot's key).
//  - the delegate key: the player's delegate for a match (contract v8). The stake transaction
//    names it, then it submits the basket, rebalances, leaves an open table and decrypts the
//    player's values, so the stake is the only transaction the player signs.
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CHAIN, RPC_URL } from "./config";

const TX_GAS_CAP = 16_000_000n;
const TIP = 100_000_000n; // 0.1 gwei
const RETRYABLE = /nonce|underpriced|already known|replacement|timeout|fetch failed|network/i;

function browserKey(storageKey: string) {
  let clients: ReturnType<typeof makeClients> | null = null;
  // one transaction at a time; an urgent one (the bot's seat) goes before anything still waiting
  const waiting: { run: () => Promise<void>; urgent: boolean }[] = [];
  let busy = false;
  let nextNonce: number | null = null;

  function makeClients(key: Hex) {
    const account = privateKeyToAccount(key);
    const transport = http(RPC_URL);
    return {
      account,
      pub: createPublicClient({ chain: CHAIN, transport }),
      wallet: createWalletClient({ chain: CHAIN, transport, account }),
    };
  }

  function key(create = true): Hex | null {
    if (typeof localStorage === "undefined") return null;
    let k = localStorage.getItem(storageKey) as Hex | null;
    if (!k && create) {
      k = generatePrivateKey();
      localStorage.setItem(storageKey, k);
    }
    return k;
  }

  function getClients(create = false) {
    const k = key(create);
    if (!k) return null;
    if (!clients || clients.account.address !== privateKeyToAccount(k).address) clients = makeClients(k);
    return clients;
  }

  /** Sends one transaction from this key, serialized with every other one of the same key. */
  function write(
    target: { address: Hex; abi: readonly unknown[] },
    functionName: string,
    args: readonly unknown[] = [],
    value = 0n,
    /** Fixed gas: skips the estimate, which a lagging public node may fail right after our last tx. */
    fixedGas?: bigint,
    /** Jumps ahead of every transaction still waiting (not the one in flight). */
    urgent = false,
  ) {
    const run = async () => {
      const c = getClients(true)!;
      for (let attempt = 0; ; attempt++) {
        try {
          const req = { address: target.address, abi: target.abi, functionName, args, account: c.account, value } as never;
          const estimate = fixedGas ? fixedGas / 2n : await c.pub.estimateContractGas(req);
          const gas = estimate * 2n > TX_GAS_CAP ? TX_GAS_CAP : estimate * 2n;
          const pending = await c.pub.getTransactionCount({ address: c.account.address, blockTag: "pending" });
          const nonce = nextNonce === null ? pending : Math.max(nextNonce, pending);
          // Sepolia's suggested tip is a few wei and such a transaction can sit out a block or two
          // (a mutation every 15 s then lands late): a 0.1 gwei tip gets the next block
          const block = await c.pub.getBlock();
          const fees = { maxPriorityFeePerGas: TIP, maxFeePerGas: (block.baseFeePerGas ?? 0n) * 2n + TIP };
          const hash = await c.wallet.writeContract({ ...(req as object), gas, nonce, ...fees } as never);
          nextNonce = nonce + 1;
          return { c, hash };
        } catch (e) {
          nextNonce = null; // resync from the chain
          const msg = `${(e as Error).message ?? ""}`;
          if (attempt < 2 && RETRYABLE.test(msg)) {
            await new Promise((r) => setTimeout(r, 3000));
            continue;
          }
          throw e;
        }
      }
    };
    // The queue is held only until the transaction is sent (its nonce taken), not until it is
    // mined: a due mutation no longer waits a whole block behind a price push in flight (match 24:
    // a mutation landed 27 s late and the player's rebalance bounced on it meanwhile).
    const mined = async ({ c, hash }: Awaited<ReturnType<typeof run>>) => {
      const receipt = await c.pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (receipt.status !== "success") throw new Error(`${functionName} reverted`);
      return receipt;
    };
    return new Promise<Awaited<ReturnType<typeof mined>>>((resolve, reject) => {
      const job = {
        run: () =>
          run().then(
            (sent) => void mined(sent).then(resolve, reject),
            reject,
          ),
        urgent,
      };
      if (urgent) waiting.splice(waiting.filter((j) => j.urgent).length, 0, job);
      else waiting.push(job);
      void pump();
    });
  }

  async function pump() {
    if (busy) return;
    busy = true;
    try {
      for (let job = waiting.shift(); job; job = waiting.shift()) await job.run();
    } finally {
      busy = false;
    }
  }

  return { key, clients: getClients, write };
}

const session = browserKey(`darwin-arena:practice-bot:${CHAIN.id}`);
const delegate = browserKey(`darwin-arena:delegate:${CHAIN.id}`);

/** Session key: practice bot + autopilot. */
export const sessionKey = session.key;
export const sessionClients = session.clients;
export const sessionWrite = session.write;

/** Delegate key: the player's hands for a match (v8), named in the stake transaction. */
export const delegateClients = delegate.clients;
export const delegateWrite = delegate.write;
