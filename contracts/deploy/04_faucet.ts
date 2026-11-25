import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

// Faucet v3: a ready reserve of encrypted cUSDC, so a click is one confidential transfer (no mint,
// no wrap). No cooldown, 1000 cUSDC per click; it refills itself by 1,000,000 cUSDC (the mock's
// per-mint cap) when low, and starts with PREFILL chunks.
const FAUCET_AMOUNT = 1_000_000_000; // 1000 USDC (6 decimals)
const FAUCET_COOLDOWN = 0;
const REFILL_AMOUNT = 1_000_000_000_000; // 1,000,000 USDC
const PREFILL = 10; // 10,000,000 cUSDC ready = 10,000 claims

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy, execute, read, log } = hre.deployments;
  const stakeToken = (await read("DarwinArena", "token")) as string;
  const faucet = await deploy("ArenaFaucet", {
    from: deployer,
    args: [stakeToken, FAUCET_AMOUNT, FAUCET_COOLDOWN, REFILL_AMOUNT],
    log: true,
  });
  if (BigInt(String(await read("ArenaFaucet", "reserve"))) === 0n) {
    for (let i = 0; i < PREFILL; i++) await execute("ArenaFaucet", { from: deployer, log: true }, "refill", 1);
  }
  log(`faucet  ${faucet.address} (${FAUCET_AMOUNT / 1e6} cUSDC per claim, reserve ${BigInt(String(await read("ArenaFaucet", "reserve"))) / 1_000_000n} cUSDC)`);
};

export default func;
func.id = "deploy_arena_faucet_v3";
func.tags = ["Faucet"];
