// Gas drip for the browser's session key, so a player never signs a gas transfer: the session key
// runs the overdue keeper duties and plays the practice bot. Server-side key (DRIP_KEY, never
// NEXT_PUBLIC), Sepolia test ETH only, a small amount and only when the address is nearly empty.
import { NextResponse, type NextRequest } from "next/server";
import { createPublicClient, createWalletClient, http, isAddress, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { SEPOLIA_RPC } from "@/lib/chain/config";

export const dynamic = "force-dynamic";

// a browser key reserves gasLimit x maxFee per transaction (up to 7 M x ~0.1 gwei = 0.0007 ETH):
// enough for a few matches, refilled when it runs low
const AMOUNT = parseEther("0.01");
const LOW = parseEther("0.004");
const RESERVE = parseEther("0.02"); // stop dripping before the drip wallet runs dry
const WINDOW_MS = 10 * 60_000;
// a browser has two keys (session + delegate) funded at the same moment, plus retries; a judge may
// try a few fresh browsers from one network: the per-address window is the real guard
const PER_CLIENT = 8;
const recent = new Map<string, number>(); // address -> next allowed time
const clients = new Map<string, { count: number; reset: number }>();

export async function POST(req: NextRequest) {
  const key = process.env.DRIP_KEY?.trim();
  if (!key) return NextResponse.json({ ok: false, reason: "no-key" }, { status: 503 });
  const { address } = (await req.json().catch(() => ({}))) as { address?: string };
  if (!address || !isAddress(address)) return NextResponse.json({ ok: false, reason: "bad-address" }, { status: 400 });

  const client = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  const now = Date.now();
  const c = clients.get(client);
  if ((recent.get(address.toLowerCase()) ?? 0) > now || (c && now < c.reset && c.count >= PER_CLIENT))
    return NextResponse.json({ ok: false, reason: "rate-limited" }, { status: 429 });

  const pub = createPublicClient({ chain: sepolia, transport: http(SEPOLIA_RPC) });
  if ((await pub.getBalance({ address })) >= LOW) return NextResponse.json({ ok: true, funded: false });
  const account = privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex);
  if ((await pub.getBalance({ address: account.address })) < RESERVE + AMOUNT)
    return NextResponse.json({ ok: false, reason: "drip-empty" }, { status: 503 });

  recent.set(address.toLowerCase(), now + WINDOW_MS);
  if (!c || now >= c.reset) clients.set(client, { count: 1, reset: now + WINDOW_MS });
  else c.count++;
  const wallet = createWalletClient({ chain: sepolia, transport: http(SEPOLIA_RPC), account });
  try {
    const hash = await serialized(() => send(pub, wallet, address as Hex));
    return NextResponse.json({ ok: true, funded: true, hash });
  } catch (e) {
    recent.delete(address.toLowerCase()); // let the browser retry
    return NextResponse.json({ ok: false, reason: String((e as Error).message ?? e).slice(0, 120) }, { status: 503 });
  }
}

// A new player's two keys ask for gas at the same moment: two sends from the drip key raced for
// one nonce and one failed (HTTP 500, then the player was asked to fund the key from their wallet).
// Sends are chained within an instance, and a nonce clash with another instance is retried.
let chain: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

async function send(
  pub: ReturnType<typeof createPublicClient>,
  wallet: ReturnType<typeof createWalletClient>,
  to: Hex,
): Promise<Hex> {
  const tip = 100_000_000n; // 0.1 gwei: next block
  let tried = -1;
  for (let attempt = 0; ; attempt++) {
    try {
      const block = await pub.getBlock();
      const pending = await pub.getTransactionCount({ address: wallet.account!.address, blockTag: "pending" });
      // another instance took this nonce and the node we read from has not seen it yet: next one
      const nonce = Math.max(pending, tried + 1);
      tried = nonce;
      return await wallet.sendTransaction({
        account: wallet.account!,
        chain: sepolia,
        to,
        value: AMOUNT,
        nonce,
        maxPriorityFeePerGas: tip,
        maxFeePerGas: (block.baseFeePerGas ?? 0n) * 2n + tip,
      });
    } catch (e) {
      // viem wraps the node's reason ("replacement transaction underpriced") in a generic message
      const err = e as { message?: string; details?: string; cause?: { message?: string; details?: string } };
      const why = [err.message, err.details, err.cause?.message, err.cause?.details].join(" ");
      if (attempt >= 4 || !/nonce|underpriced|already known|replacement/i.test(why)) throw e;
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    }
  }
}
