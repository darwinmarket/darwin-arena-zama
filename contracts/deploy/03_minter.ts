import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

/** Zama's own confidential tokens on Sepolia (verified in the Wrappers Registry). */
const ZAMA_SEPOLIA: Record<string, string> = {
  cWETH: "0x46208622DA27d91db4f0393733C8BA082ed83158",
  cZAMA: "0xf2D628d2598aF4eAF94CB76a437Ff86CA78FfbFB",
  cXAUt: "0xe4FcF848739845BC81Dee1d5352cf3844F0a60C7",
  ctGBP: "0xfCE5c7069c5525eF6c8C2b2E35A745bA20a2F7CC",
};
const ORDER = ["cWETH", "cWBTC", "cZAMA", "cXAUt", "cPENDLE", "ctGBP"];
/** USD value of 5 % of a minted basket (a full basket is worth about 10 USD at mint time). */
const USD_PER_UNIT = 0.5;

/**
 * BasketMinter: winners mint their basket as real confidential tokens. On Sepolia, four of the six
 * tokens are Zama's wrappers and two are our mirrors (02_mirrors). Locally, stand-ins are deployed.
 * Unit amounts are priced from the arena oracle; reserves are funded by `ops: npm run fund-minter`.
 */
const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy, get, execute, read, log } = hre.deployments;

  const addresses: string[] = [];
  for (const symbol of ORDER) {
    if (hre.network.name === "sepolia" && ZAMA_SEPOLIA[symbol]) {
      addresses.push(ZAMA_SEPOLIA[symbol]);
    } else if (symbol === "cWBTC" || symbol === "cPENDLE") {
      addresses.push((await get(symbol)).address);
    } else {
      const u = await deploy(`${symbol}Underlying`, { contract: "MintableERC20Mock", from: deployer, args: [`${symbol.slice(1)} (local)`, symbol.slice(1), 18], log: true });
      const w = await deploy(symbol, { contract: "ConfidentialTokenWrapper", from: deployer, args: [u.address, `Confidential ${symbol.slice(1)} (local)`, symbol], log: true });
      addresses.push(w.address);
    }
  }

  // reference prices (10 decimals) when the oracle has no round yet (fresh local chain)
  let prices = [17_220_000_000_000n, 614_000_000_000_000n, 597_000_000n, 36_120_000_000_000n, 13_100_000_000n, 11_800_000_000n];
  if (Number(await read("ArenaPriceOracle", "roundCount")) > 0) {
    prices = ((await read("ArenaPriceOracle", "latest")) as [bigint, bigint, bigint[]])[2].map(BigInt);
  }
  // wrappers have 6 decimals, oracle prices 10 decimals: units = USD x 1e6 x 1e10 / price
  const units = prices.map((p) => BigInt(Math.round(USD_PER_UNIT * 1e6)) * 10n ** 10n / p);
  const arena = await get("DarwinArena");
  const minter = await deploy("BasketMinter", { from: deployer, args: [deployer, arena.address, addresses, units], log: true });
  if ((await read("DarwinArena", "basketMinter")) !== minter.address) {
    await execute("DarwinArena", { from: deployer, log: true }, "setBasketMinter", minter.address);
  }
  log(`BasketMinter ${minter.address} units ${units.join(",")}`);
};

export default func;
func.id = "deploy_basket_minter_v3";
func.tags = ["BasketMinter"];
func.dependencies = ["DarwinArena", "Mirrors"];
