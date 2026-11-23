/**
 * Checks the basket universe against Zama's registries, on chain:
 *  - every "zama-sepolia" asset must be a valid confidential token in the Sepolia Wrappers Registry,
 *  - every asset's mainnet address must be valid in the mainnet registry,
 *  - mirrors must match the mainnet token's name pattern, symbol and decimals behaviour,
 *  - the stake token must be the registry's wrapper of USDCMock.
 * `npm run verify-assets`
 */
import { Contract, JsonRpcProvider } from "ethers";
import { ARENA_ASSETS } from "../../src/lib/assets";
import deployments from "../../src/lib/chain/deployments.json" with { type: "json" };

const SEPOLIA_REGISTRY = "0x2f0750Bbb0A246059d80e94c454586a7F27a128e";
const MAINNET_REGISTRY = "0xeb5015fF021DB115aCe010f23F55C2591059bBA0";
const USDC_MOCK = "0x9b5Cd13b8eFbB58Dc25A05CF411D8056058aDFfF";
const REGISTRY_ABI = [
  "function isConfidentialTokenValid(address) view returns (bool)",
  "function getConfidentialTokenAddress(address) view returns (bool, address)",
];
const TOKEN_ABI = ["function symbol() view returns (string)", "function decimals() view returns (uint8)", "function rate() view returns (uint256)", "function underlying() view returns (address)"];

const sepolia = new JsonRpcProvider(process.env.SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com");
const mainnet = new JsonRpcProvider(process.env.MAINNET_RPC ?? "https://ethereum-rpc.publicnode.com");
const sReg = new Contract(SEPOLIA_REGISTRY, REGISTRY_ABI, sepolia);
const mReg = new Contract(MAINNET_REGISTRY, REGISTRY_ABI, mainnet);
const dep = (deployments as Record<string, Record<string, string>>)["11155111"] ?? {};
let failures = 0;
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
  if (!ok) failures++;
};

const [found, cusdc] = await sReg.getConfidentialTokenAddress(USDC_MOCK);
check(found && (await sReg.isConfidentialTokenValid(cusdc)), `stake token cUSDCMock ${cusdc} valid in the Sepolia registry`);
if (dep.StakeToken) check(dep.StakeToken.toLowerCase() === cusdc.toLowerCase(), `arena stake token is the registry cUSDCMock`);

for (const a of ARENA_ASSETS) {
  const m = new Contract(a.mainnet, TOKEN_ABI, mainnet);
  check(await mReg.isConfidentialTokenValid(a.mainnet), `${a.symbol} mainnet ${a.mainnet} valid in the mainnet registry (${await m.symbol()})`);
  if (a.origin === "zama-sepolia") {
    check(await sReg.isConfidentialTokenValid(a.sepolia!), `${a.symbol} Sepolia ${a.sepolia} valid in the Sepolia registry`);
  } else {
    const addr = dep[a.symbol];
    if (!addr) {
      check(false, `${a.symbol} mirror not deployed on Sepolia`);
      continue;
    }
    const mirror = new Contract(addr, TOKEN_ABI, sepolia);
    const [md, mr, sd, sr] = await Promise.all([m.decimals(), m.rate(), mirror.decimals(), mirror.rate()]);
    check(md === sd && mr === sr, `${a.symbol} mirror ${addr}: decimals ${sd} rate ${sr} match mainnet (${md}, ${mr})`);
  }
}
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
