import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

/**
 * Sepolia mirrors of confidential tokens that Zama's registry lists on Ethereum mainnet only.
 * Built exactly like Zama's Sepolia mocks: an underlying with the mainnet name/symbol/decimals and
 * a capped public mint, wrapped by the OpenZeppelin ERC-7984 wrapper (6 decimals, `rate()`).
 *
 *   cWBTC   mirrors mainnet 0xd86aE89C089B380f064Fe01899B4071F1eb6Bb3d (WBTC, 8 decimals, rate 100)
 *   cPENDLE mirrors mainnet 0x8900123F7e17709C1D80eda1E611A9503Cf1B3df (PENDLE, 18 decimals, rate 1e12)
 */
export const MIRRORS = [
  { key: "cWBTC", underlying: ["Wrapped BTC", "WBTC", 8], wrapper: ["Confidential WBTC (Mirror)", "cWBTCMirror"] },
  { key: "cPENDLE", underlying: ["Pendle", "PENDLE", 18], wrapper: ["Confidential PENDLE (Mirror)", "cPENDLEMirror"] },
] as const;

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy, log } = hre.deployments;
  for (const m of MIRRORS) {
    const u = await deploy(`${m.key}Underlying`, { contract: "MintableERC20Mock", from: deployer, args: [...m.underlying], log: true });
    const w = await deploy(m.key, { contract: "ConfidentialTokenWrapper", from: deployer, args: [u.address, ...m.wrapper], log: true });
    log(`${m.key} ${w.address} (underlying ${u.address})`);
  }
};

export default func;
func.id = "deploy_confidential_mirrors";
func.tags = ["Mirrors"];
