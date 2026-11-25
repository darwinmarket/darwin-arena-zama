import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

/** Table stakes in cUSDC (6 decimals): Rookie Pit, The Arena, High Rollers. */
export const TABLE_STAKES = [1_000_000, 5_000_000, 20_000_000];

/**
 * Duel timing: a one minute race. The draft stays at 90 s because on Sepolia a basket needs a
 * relayer encryption, a wallet signature and a 12 s block. The three mutations become publicly
 * decryptable when the second basket locks; the 15 s starting grid covers most of the ~30 s the
 * KMS needs, so they are announced early in the race, before the first one is due at 0:20.
 */
export const TIMING = {
  draftSeconds: Number(process.env.DRAFT_SECONDS ?? 90),
  duelSeconds: Number(process.env.DUEL_SECONDS ?? 60),
  freezeSeconds: 10,
  settleGrace: 60,
  mutationOffsets: [20, 35, 50],
  gridSeconds: Number(process.env.GRID_SECONDS ?? 15),
};

/** Zama Protocol confidential token registry ("Wrappers Registry") on Sepolia. */
export const SEPOLIA_WRAPPERS_REGISTRY = "0x2f0750Bbb0A246059d80e94c454586a7F27a128e";
/** USDCMock, the publicly mintable underlying of Zama's cUSDCMock on Sepolia. */
export const SEPOLIA_USDC_MOCK = "0x9b5Cd13b8eFbB58Dc25A05CF411D8056058aDFfF";

const REGISTRY_ABI = [
  "function getConfidentialTokenAddress(address token) view returns (bool, address)",
  "function isConfidentialTokenValid(address confidentialToken) view returns (bool)",
];

/** Pyth contract on Ethereum Sepolia (accepts Hermes updates, verified with a live update). */
export const SEPOLIA_PYTH = "0xDd24F84d36BF92C65F92307595335bdFab5Bbd21";
/** Pyth feed ids, in asset order: ETH, WBTC, ZAMA, XAUT, PENDLE, GBP (all vs USD). */
export const PYTH_FEEDS = [
  "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
  "0xc9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33",
  "0xe0d1c08b433ac422d7c09c2027e1aebcc3fcfbfcc64ef7fa33e50319e63e5597",
  "0x44465e17d2e9d390e70c999d5a11fda4f092847fcd2e3e5aa089d96c98a30e67",
  "0x9a4df90b25497f66b1afb012467e316e801ca3d839456db028892fe8c70c8016",
  "0x84c2dde9633d93d1bcad84e7dc41c9d56578b7ec52fabedc1f335d673df0a7c1",
];

const FAUCET_AMOUNT = 1_000_000_000; // 1000 USDC (6 decimals)
const FAUCET_COOLDOWN = 0; // test tokens: claim as often as you like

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

  const faucet = await deploy("ArenaFaucet", { from: deployer, args: [stakeToken, FAUCET_AMOUNT, FAUCET_COOLDOWN, FAUCET_AMOUNT * 1000], log: true });
  // Pyth: the official contract on Sepolia, Pyth's MockPyth elsewhere
  const pyth =
    hre.network.name === "sepolia"
      ? SEPOLIA_PYTH
      : (await deploy("MockPyth", { from: deployer, args: [120, 1], log: true })).address;
  const oracle = await deploy("ArenaPriceOracle", { from: deployer, args: [deployer, pyth, PYTH_FEEDS], log: true });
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
func.id = "deploy_darwin_arena_v8";
func.tags = ["DarwinArena"];
