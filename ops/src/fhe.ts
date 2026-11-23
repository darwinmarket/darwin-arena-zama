/**
 * Thin FHE client used by the keeper and the bot:
 *  - Sepolia: Zama relayer SDK (encryption through the relayer, public decryption through the KMS)
 *  - localhost: @fhevm/mock-utils against a `hardhat node` running the FHEVM mock
 * Both expose the same relayer-SDK interface.
 */
import { MockFhevmInstance, contracts as mockContracts } from "@fhevm/mock-utils";
import type { FhevmInstance } from "@zama-fhe/relayer-sdk/node";
import { CHAIN_ID, NETWORK, RPC_URL, provider } from "./env";

let instance: Promise<FhevmInstance> | undefined;

export function fhe(): Promise<FhevmInstance> {
  instance ??= NETWORK === "sepolia" ? createSepolia() : createLocal();
  return instance;
}

async function createSepolia(): Promise<FhevmInstance> {
  const { createInstance, SepoliaConfig } = await import("@zama-fhe/relayer-sdk/node");
  return createInstance({ ...SepoliaConfig, network: RPC_URL });
}

async function createLocal(): Promise<FhevmInstance> {
  // The hardhat node (FHEVM mock) tells us where its host contracts live.
  const meta = (await provider.send("fhevm_relayer_metadata", [])) as { ACLAddress: `0x${string}`; KMSVerifierAddress: `0x${string}` };
  const repo = await mockContracts.FhevmContractsRepository.create(provider, {
    aclContractAddress: meta.ACLAddress,
    kmsContractAddress: meta.KMSVerifierAddress,
  });
  const cfg = repo.getFhevmInstanceConfig({ chainId: CHAIN_ID, relayerUrl: RPC_URL });
  const mock = await MockFhevmInstance.create(provider, provider, cfg as Parameters<typeof MockFhevmInstance.create>[2], {
    inputVerifierProperties: repo.inputVerifier.inputVerifierProperties,
    kmsVerifierProperties: repo.kmsVerifier.kmsVerifierProperties,
  });
  return mock as unknown as FhevmInstance;
}

/** Encrypts six 8-bit weights for `contract`, bound to `user`. */
export async function encryptWeights(contract: string, user: string, weights: number[]) {
  const input = (await fhe()).createEncryptedInput(contract, user);
  for (const w of weights) input.add8(w);
  const enc = await input.encrypt();
  const hex = (b: Uint8Array) => ("0x" + Buffer.from(b).toString("hex")) as `0x${string}`;
  return { handles: enc.handles.map(hex), proof: hex(enc.inputProof) };
}

/** Public decryption with the KMS proof, ready to be passed back on-chain. */
export async function publicDecrypt(handles: string[]) {
  const res = await (await fhe()).publicDecrypt(handles);
  const values = handles.map((h) => {
    const v = (res.clearValues as Record<string, bigint | boolean | string>)[h];
    if (v === undefined) throw new Error(`no clear value for ${h}`);
    return typeof v === "boolean" ? (v ? 1n : 0n) : BigInt(v);
  });
  return { values, proof: res.decryptionProof };
}
