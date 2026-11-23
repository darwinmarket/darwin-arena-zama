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

/** Zama Protocol confidential token registry ("Wrappers Registry") on Sepolia. */
export const SEPOLIA_WRAPPERS_REGISTRY = "0x2f0750Bbb0A246059d80e94c454586a7F27a128e";
/** USDCMock, the publicly mintable underlying of Zama's cUSDCMock on Sepolia. */
export const SEPOLIA_USDC_MOCK = "0x9b5Cd13b8eFbB58Dc25A05CF411D8056058aDFfF";

const REGISTRY_ABI = [
  "function getConfidentialTokenAddress(address token) view returns (bool, address)",
  "function isConfidentialTokenValid(address confidentialToken) view returns (bool)",
];

const FAUCET_AMOUNT = 100_000_000; // 100 USDC (6 decimals)
const FAUCET_COOLDOWN = 3600;

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy, execute, read, log } = hre.deployments;
  const treasury = process.env.TREASURY ?? deployer;

  // Stake token: Zama's official cUSDCMock on Sepolia (resolved and checked through the registry),
  // the same OpenZeppelin wrapper over a local USDCMock elsewhere.
  let stakeToken: string;
  if (hre.network.name === "sepolia") {
    const registry = await hre.ethers.getContractAt(REGISTRY_ABI, SEPOLIA_WRAPPERS_REGISTRY);
    const [found, wrapper] = await registry.getConfidentialTokenAddress(SEPOLIA_USDC_MOCK);
    if (!found || !(await registry.isConfidentialTokenValid(wrapper))) throw new Error("cUSDCMock not valid in the registry");
    stakeToken = wrapper;
    log(`cUSDCMock (Zama registry) ${stakeToken}`);
  } else {
    const usdc = await deploy("USDCMock", { contract: "MintableERC20Mock", from: deployer, args: ["USDCMock", "USDCMock", 6], log: true });
    const wrapper = await deploy("cUSDCMock", {
      contract: "ConfidentialTokenWrapper",
      from: deployer,
      args: [usdc.address, "Confidential USDC (Mock)", "cUSDCMock"],
      log: true,
    });
    stakeToken = wrapper.address;
  }

  const faucet = await deploy("ArenaFaucet", { from: deployer, args: [stakeToken, FAUCET_AMOUNT, FAUCET_COOLDOWN], log: true });
  const oracle = await deploy("ArenaPriceOracle", { from: deployer, args: [deployer], log: true });
  const arena = await deploy("DarwinArena", {
    from: deployer,
    args: [deployer, stakeToken, oracle.address, treasury, TABLE_STAKES, TIMING],
    log: true,
  });

  // Price updaters: the deployer, plus the keeper address if provided.
  const updaters = [deployer, ...(process.env.KEEPER_ADDRESS ? [process.env.KEEPER_ADDRESS] : [])];
  for (const u of updaters) {
    if (!(await read("ArenaPriceOracle", "isUpdater", u))) {
      await execute("ArenaPriceOracle", { from: deployer, log: true }, "setUpdater", u, true);
    }
  }
  log(`stake   ${stakeToken}`);
  log(`faucet  ${faucet.address}`);
  log(`oracle  ${oracle.address}`);
  log(`arena   ${arena.address}`);
};

export default func;
func.id = "deploy_darwin_arena_v2";
func.tags = ["DarwinArena"];
