// FHE client of the front, behind one small interface:
//  - Sepolia: Zama relayer SDK (loaded from Zama's CDN, see layout.tsx), encryption through the
//    relayer, user decryption with an EIP-712 session, public decryption through the KMS;
//  - localhost: @fhevm/mock-utils against a `hardhat node` running the FHEVM mock.
import { ADDRESSES, CHAIN, IS_LOCAL, SEPOLIA_RPC } from "./config";

export const RELAYER_SDK_URL = "https://cdn.zama.org/relayer-sdk-js/0.4.1/relayer-sdk-js.umd.cjs";

type ClearValue = bigint | boolean | string;
export interface Eip712 {
  domain: Record<string, unknown>;
  types: Record<string, readonly { name: string; type: string }[]>;
  message: Record<string, unknown>;
  primaryType?: string;
}
interface EncryptedInput {
  add8(v: number | bigint): EncryptedInput;
  add64(v: number | bigint): EncryptedInput;
  encrypt(): Promise<{ handles: Uint8Array[]; inputProof: Uint8Array }>;
}
export interface FheInstance {
  createEncryptedInput(contract: string, user: string): EncryptedInput;
  generateKeypair(): { publicKey: string; privateKey: string };
  createEIP712(publicKey: string, contracts: string[], start: number, days: number): Eip712;
  userDecrypt(
    pairs: { handle: string; contractAddress: string }[],
    privateKey: string,
    publicKey: string,
    signature: string,
    contracts: string[],
    user: string,
    start: number,
    days: number,
  ): Promise<Record<string, ClearValue>>;
  publicDecrypt(handles: string[]): Promise<{ clearValues: Record<string, ClearValue>; decryptionProof: `0x${string}` }>;
}

declare global {
  interface Window {
    relayerSDK?: {
      initSDK: () => Promise<boolean>;
      createInstance: (cfg: Record<string, unknown>) => Promise<FheInstance>;
      SepoliaConfig: Record<string, unknown>;
    };
  }
}

let instance: Promise<FheInstance> | null = null;

export function getFhe(): Promise<FheInstance> {
  instance ??= (IS_LOCAL ? createLocal() : createSepolia()).catch((e) => {
    instance = null; // allow a retry
    throw e;
  });
  return instance;
}

async function waitForSdk(timeoutMs = 20_000) {
  const t0 = Date.now();
  while (!window.relayerSDK) {
    if (Date.now() - t0 > timeoutMs) throw new Error("Zama relayer SDK failed to load");
    await new Promise((r) => setTimeout(r, 100));
  }
  return window.relayerSDK;
}

async function createSepolia(): Promise<FheInstance> {
  const sdk = await waitForSdk();
  await sdk.initSDK();
  return sdk.createInstance({ ...sdk.SepoliaConfig, network: SEPOLIA_RPC });
}

async function createLocal(): Promise<FheInstance> {
  const [{ MockFhevmInstance, contracts }, { JsonRpcProvider }, { initSDK }] = await Promise.all([
    import("@fhevm/mock-utils"),
    import("ethers"),
    import("@zama-fhe/relayer-sdk/web"),
  ]);
  // the mock reuses the SDK's KMS keypair / EIP-712 helpers, which live in WASM
  await initSDK();
  const provider = new JsonRpcProvider("http://127.0.0.1:8545", CHAIN.id, { staticNetwork: true, cacheTimeout: -1 });
  const meta = (await provider.send("fhevm_relayer_metadata", [])) as {
    ACLAddress: `0x${string}`;
    KMSVerifierAddress: `0x${string}`;
  };
  const repo = await contracts.FhevmContractsRepository.create(provider, {
    aclContractAddress: meta.ACLAddress,
    kmsContractAddress: meta.KMSVerifierAddress,
  });
  const cfg = repo.getFhevmInstanceConfig({ chainId: CHAIN.id, relayerUrl: "http://127.0.0.1:8545" });
  const mock = await MockFhevmInstance.create(provider, provider, cfg as Parameters<typeof MockFhevmInstance.create>[2], {
    inputVerifierProperties: repo.inputVerifier.inputVerifierProperties,
    kmsVerifierProperties: repo.kmsVerifier.kmsVerifierProperties,
  });
  return mock as unknown as FheInstance;
}

// ---------------------------------------------------------------- encryption off the main thread
// The input proof takes ~10 s of single-threaded WASM: on the page it froze the race (cars, clock)
// for every stake, lock and rebalance, the practice bot's included. A Web Worker running its own
// copy of the SDK does it instead; the page only waits. Falls back to the page's instance.

type EncOp = ["add8" | "add64", number | bigint];
type EncResult = { handles: Uint8Array[]; inputProof: Uint8Array };

const WORKER_MAIN = `
let inst;
const ready = self.relayerSDK.initSDK();
self.onmessage = async ({ data }) => {
  const { id, network, contract, user, ops } = data;
  try {
    await ready;
    inst ??= await self.relayerSDK.createInstance({ ...self.relayerSDK.SepoliaConfig, network });
    const input = inst.createEncryptedInput(contract, user);
    for (const [op, v] of ops) input[op](v);
    const result = await input.encrypt();
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: String((e && e.message) || e) });
  }
};`;

// Two workers: the player's and the practice bot's encryptions run side by side (one worker ran
// them back to back: 9.7 s for two instead of 6.3 s, and the player's lock missed a draft).
const POOL = 2;
const encWorkers: (Promise<Worker> | null)[] = Array(POOL).fill(null);
const busyEnc = Array(POOL).fill(0);
const pendingEnc = new Map<number, { resolve: (r: EncResult) => void; reject: (e: Error) => void }>();
let encSeq = 0;

function getEncWorker(slot: number): Promise<Worker> {
  encWorkers[slot] ??= (async () => {
    const res = await fetch(RELAYER_SDK_URL);
    if (!res.ok) throw new Error(`relayer SDK: HTTP ${res.status}`);
    // the UMD bundle expects `window`; the CDN serves it as .cjs, which importScripts refuses
    const code = `self.window = self;\n${await res.text()}\n${WORKER_MAIN}`;
    const w = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
    w.onmessage = ({ data }: MessageEvent<{ id: number; result?: EncResult; error?: string }>) => {
      const p = pendingEnc.get(data.id);
      if (!p) return;
      pendingEnc.delete(data.id);
      if (data.result) p.resolve(data.result);
      else p.reject(new Error(data.error ?? "encryption failed"));
    };
    w.onerror = (e) => {
      for (const p of pendingEnc.values()) p.reject(new Error(e.message || "encryption worker crashed"));
      pendingEnc.clear();
      encWorkers[slot] = null;
    };
    return w;
  })().catch((e) => {
    encWorkers[slot] = null;
    throw e;
  });
  return encWorkers[slot]!;
}

/** Warms the encryption workers (SDK + WASM load) before the first stake. */
export function prewarmEncryption() {
  if (IS_LOCAL || typeof Worker === "undefined") return;
  for (let i = 0; i < POOL; i++) void getEncWorker(i).catch(() => {});
}

async function encrypt(contract: string, user: string, ops: EncOp[]): Promise<EncResult> {
  if (!IS_LOCAL && typeof Worker !== "undefined") {
    const slot = busyEnc.indexOf(Math.min(...busyEnc));
    busyEnc[slot]++;
    try {
      const w = await getEncWorker(slot);
      const id = ++encSeq;
      return await new Promise<EncResult>((resolve, reject) => {
        pendingEnc.set(id, { resolve, reject });
        w.postMessage({ id, network: SEPOLIA_RPC, contract, user, ops });
      });
    } catch {
      // worker unavailable: encrypt on the page as before
    } finally {
      busyEnc[slot]--;
    }
  }
  const input = (await getFhe()).createEncryptedInput(contract, user);
  for (const [op, v] of ops) input[op](v);
  return input.encrypt();
}

const toHex = (b: Uint8Array) =>
  ("0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")) as `0x${string}`;

/** Encrypts six weights (units of 5 %) for the arena, bound to `user`. */
export async function encryptBasket(user: string, weights: number[]) {
  const enc = await encrypt(ADDRESSES.DarwinArena, user, weights.map((w): EncOp => ["add8", w]));
  return {
    handles: enc.handles.map(toHex) as unknown as readonly [
      `0x${string}`,
      `0x${string}`,
      `0x${string}`,
      `0x${string}`,
      `0x${string}`,
      `0x${string}`,
    ],
    proof: toHex(enc.inputProof),
  };
}

/** Encrypts a stake amount (6 decimals) for the stake token, bound to `user` (the sender). */
export async function encryptStake(user: string, amount: bigint) {
  const enc = await encrypt(ADDRESSES.StakeToken, user, [["add64", amount]]);
  return { handle: toHex(enc.handles[0]), proof: toHex(enc.inputProof) };
}

// ---------------------------------------------------------------- user decryption session

interface Session {
  user: string;
  publicKey: string;
  privateKey: string;
  signature: string;
  start: number;
  days: number;
}
const SESSION_DAYS = 1;
const sessionKey = (user: string) => `darwin-arena:fhe-session:${CHAIN.id}:${user.toLowerCase()}`;
const DECRYPT_CONTRACTS = () => [ADDRESSES.DarwinArena, ADDRESSES.StakeToken];

export function hasSession(user: string): boolean {
  return !!loadSession(user);
}

function loadSession(user: string): Session | null {
  try {
    const raw = sessionStorage.getItem(sessionKey(user));
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (s.start + s.days * 86_400 - 600 < Date.now() / 1000) return null;
    return s;
  } catch {
    return null;
  }
}

/**
 * One wallet signature per day authorises decrypting your own data (basket, score, balance)
 * for the arena and the token. The keypair never leaves the browser tab.
 */
export async function ensureSession(user: string, sign: (typed: Eip712) => Promise<string>): Promise<Session> {
  const existing = loadSession(user);
  if (existing) return existing;
  const fhe = await getFhe();
  const kp = fhe.generateKeypair();
  const start = Math.floor(Date.now() / 1000);
  const typed = fhe.createEIP712(kp.publicKey, DECRYPT_CONTRACTS(), start, SESSION_DAYS);
  const signature = await sign(typed);
  const s: Session = { user, publicKey: kp.publicKey, privateKey: kp.privateKey, signature, start, days: SESSION_DAYS };
  sessionStorage.setItem(sessionKey(user), JSON.stringify(s));
  return s;
}

const ZERO = /^0x0+$/;

/** Decrypts handles the user is allowed to read. Zero handles decrypt to 0 without a request. */
export async function userDecrypt(
  user: string,
  sign: (typed: Eip712) => Promise<string>,
  items: { handle: string; contract: string }[],
): Promise<bigint[]> {
  const live = items.filter((i) => !ZERO.test(i.handle));
  const out = new Map<string, bigint>();
  if (live.length) {
    const s = await ensureSession(user, sign);
    const fhe = await getFhe();
    const res = await fhe.userDecrypt(
      live.map((i) => ({ handle: i.handle, contractAddress: i.contract })),
      s.privateKey,
      s.publicKey,
      s.signature.replace("0x", ""),
      DECRYPT_CONTRACTS(),
      user,
      s.start,
      s.days,
    );
    for (const i of live) out.set(i.handle, toBig(res[i.handle]));
  }
  return items.map((i) => out.get(i.handle) ?? 0n);
}

/** Public decryption (mutations, leader beacon, outcome) with the KMS proof. */
const publicCache = new Map<string, Promise<{ values: bigint[]; proof: `0x${string}` }>>();

/**
 * Public decryption by the KMS, with its proof. Results are cached per handle set (public values
 * never change), so the autopilot can start a decryption ahead of time and the UI can reuse it.
 */
export function publicDecrypt(handles: string[]) {
  const key = handles.join(",");
  let p = publicCache.get(key);
  if (!p) {
    p = getFhe()
      .then((fhe) => fhe.publicDecrypt(handles))
      .then((res) => ({ values: handles.map((h) => toBig(res.clearValues[h])), proof: res.decryptionProof }));
    p.catch(() => publicCache.delete(key)); // let a failed attempt be retried
    publicCache.set(key, p);
  }
  return p;
}

function toBig(v: ClearValue | undefined): bigint {
  if (v === undefined) throw new Error("missing decrypted value");
  if (typeof v === "boolean") return v ? 1n : 0n;
  return BigInt(v);
}
