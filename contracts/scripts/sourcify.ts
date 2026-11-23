/**
 * Verifies the Sepolia deployments on Sourcify (API v2, no API key needed).
 * Usage: npx ts-node scripts/sourcify.ts
 */
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const CHAIN_ID = 11155111;
const root = join(__dirname, "..");
const depDir = join(root, "deployments", "sepolia");

interface BuildInfo {
  solcLongVersion: string;
  input: unknown;
  output: { contracts: Record<string, Record<string, unknown>> };
}

const buildInfos: BuildInfo[] = readdirSync(join(root, "artifacts", "build-info")).map((f) =>
  JSON.parse(readFileSync(join(root, "artifacts", "build-info", f), "utf8")),
);

function findSource(contractName: string): { file: string; info: BuildInfo } {
  for (const info of buildInfos) {
    for (const [file, contracts] of Object.entries(info.output.contracts)) {
      if (contracts[contractName] && !file.startsWith("contracts/test/")) return { file, info };
    }
  }
  throw new Error(`no build info for ${contractName}`);
}

async function main() {
  for (const f of readdirSync(depDir).filter((x) => x.endsWith(".json"))) {
    const dep = JSON.parse(readFileSync(join(depDir, f), "utf8"));
    const name = f.replace(".json", "");
    // hardhat-deploy stores the artifact name in `contractName` only for aliased deployments
    const contractName =
      name === "cWBTC" || name === "cPENDLE" ? "ConfidentialTokenWrapper" : name.endsWith("Underlying") ? "MintableERC20Mock" : name;
    let found: { file: string; info: BuildInfo };
    try {
      found = findSource(contractName);
    } catch {
      console.log(name.padEnd(20), "skipped (no longer in the sources)");
      continue;
    }
    const { file, info } = found;
    const body = {
      stdJsonInput: info.input,
      compilerVersion: info.solcLongVersion,
      contractIdentifier: `${file}:${contractName}`,
      creationTransactionHash: dep.transactionHash,
    };
    const res = await fetch(`https://sourcify.dev/server/v2/verify/${CHAIN_ID}/${dep.address}`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "darwin-arena-deploy/0.1" },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { verificationId?: string; customCode?: string; message?: string };
    console.log(name.padEnd(20), dep.address, res.status, json.verificationId ?? json.customCode ?? json.message);
  }
}

main();
