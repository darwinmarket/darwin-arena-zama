"use client";

// The browser's session key (practice bot + autopilot) sends all its transactions through this
// single queue: one at a time, with a locally tracked nonce, so the practice bot, the autopilot
// and price pushes never race each other for a nonce. Nonce clashes (e.g. a second tab using the
// same key) and RPC hiccups are retried invisibly.
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CHAIN, RPC_URL } from "./config";

const STORAGE_KEY = `darwin-arena:practice-bot:${CHAIN.id}`;
const TX_GAS_CAP = 16_000_000n;

export function sessionKey(create = true): Hex | null {
  let k = localStorage.getItem(STORAGE_KEY) as Hex | null;
  if (!k && create) {
    k = generatePrivateKey();
    localStorage.setItem(STORAGE_KEY, k);
  }
  return k;
}

let clients: ReturnType<typeof makeClients> | null = null;
function makeClients(key: Hex) {
  const account = privateKeyToAccount(key);
  const transport = http(RPC_URL);
  return {
    account,
    pub: createPublicClient({ chain: CHAIN, transport }),
    wallet: createWalletClient({ chain: CHAIN, transport, account }),
  };
}

export function sessionClients(create = false) {
  const key = sessionKey(create);
  if (!key) return null;
  if (!clients || clients.account.address !== privateKeyToAccount(key).address) clients = makeClients(key);
  return clients;
}

const TIP = 100_000_000n; // 0.1 gwei
let queue: Promise<unknown> = Promise.resolve();
let nextNonce: number | null = null;

const RETRYABLE = /nonce|underpriced|already known|replacement|timeout|fetch failed|network/i;

/** Sends one transaction from the session key, serialized with every other one. */
export function sessionWrite(
  target: { address: Hex; abi: readonly unknown[] },
  functionName: string,
  args: readonly unknown[] = [],
  value = 0n,
  /** Fixed gas: skips the estimate, which a lagging public node may fail right after our last tx. */
  fixedGas?: bigint,
) {
  const run = async () => {
    const c = sessionClients(true)!;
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
        const receipt = await c.pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
        if (receipt.status !== "success") throw new Error(`${functionName} reverted`);
        return receipt;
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
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}
