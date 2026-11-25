import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

// Faucet v2: no cooldown and 1000 cUSDC per click. The underlying USDCMock mints on demand, so the
// faucet never runs dry; it is test money, a player may click it as often as they like.
const FAUCET_AMOUNT = 1_000_000_000; // 1000 USDC (6 decimals)
const FAUCET_COOLDOWN = 0;

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy, read, log } = hre.deployments;
  const stakeToken = (await read("DarwinArena", "token")) as string;
  const faucet = await deploy("ArenaFaucet", { from: deployer, args: [stakeToken, FAUCET_AMOUNT, FAUCET_COOLDOWN], log: true });
  log(`faucet  ${faucet.address} (${FAUCET_AMOUNT / 1e6} cUSDC per claim, no cooldown)`);
};

export default func;
func.id = "deploy_arena_faucet_v2";
func.tags = ["Faucet"];
