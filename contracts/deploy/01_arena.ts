import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

/** Table stakes in cUSDC (6 decimals): Rookie Pit, The Arena, High Rollers. */
export const TABLE_STAKES = [1_000_000, 5_000_000, 20_000_000];

/**
 * Duel timing. The draft is longer than the 60 s of the original design because on Sepolia a
 * basket needs a relayer encryption, a wallet signature and a 12 s block.
 */
export const TIMING = {
  draftSeconds: Number(process.env.DRAFT_SECONDS ?? 90),
  duelSeconds: Number(process.env.DUEL_SECONDS ?? 300),
  freezeSeconds: 30,
  settleGrace: 180,
  mutationOffsets: [60, 150, 240],
};

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy, execute, read, log } = hre.deployments;
  const treasury = process.env.TREASURY ?? deployer;

  const token = await deploy("ConfidentialUSDC", { from: deployer, args: [deployer], log: true });
  const oracle = await deploy("ArenaPriceOracle", { from: deployer, args: [deployer], log: true });
  const arena = await deploy("DarwinArena", {
    from: deployer,
    args: [deployer, token.address, oracle.address, treasury, TABLE_STAKES, TIMING],
    log: true,
  });

  // Price updaters: the deployer, plus the keeper address if provided.
  const updaters = [deployer, ...(process.env.KEEPER_ADDRESS ? [process.env.KEEPER_ADDRESS] : [])];
  for (const u of updaters) {
    if (!(await read("ArenaPriceOracle", "isUpdater", u))) {
      await execute("ArenaPriceOracle", { from: deployer, log: true }, "setUpdater", u, true);
    }
  }
  log(`cUSDC   ${token.address}`);
  log(`Oracle  ${oracle.address}`);
  log(`Arena   ${arena.address}`);
};

export default func;
func.id = "deploy_darwin_arena";
func.tags = ["DarwinArena"];
