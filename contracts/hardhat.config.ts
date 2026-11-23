import "@fhevm/hardhat-plugin";
import "@nomicfoundation/hardhat-chai-matchers";
import "@nomicfoundation/hardhat-ethers";
import "@nomicfoundation/hardhat-verify";
import "@typechain/hardhat";
import "hardhat-deploy";
import "hardhat-gas-reporter";
import type { HardhatUserConfig } from "hardhat/config";
import "solidity-coverage";
import { existsSync, readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

import "./tasks/accounts";
import "./tasks/arena";

const MNEMONIC: string = process.env.MNEMONIC ?? "test test test test test test test test test test test junk";

/** Sepolia deployer key: env DEPLOYER_KEY, or the file ~/.config/zama/deployer.key (never committed). */
function deployerKey(): string | undefined {
  if (process.env.DEPLOYER_KEY) return process.env.DEPLOYER_KEY;
  const file = process.env.DEPLOYER_KEY_FILE ?? join(homedir(), ".config", "zama", "deployer.key");
  if (!existsSync(file)) return undefined;
  const key = readFileSync(file, "utf8").trim();
  return key.startsWith("0x") ? key : `0x${key}`;
}

const SEPOLIA_RPC_URL = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const key = deployerKey();

const config: HardhatUserConfig = {
  defaultNetwork: "hardhat",
  namedAccounts: {
    deployer: 0,
  },
  etherscan: {
    apiKey: process.env.ETHERSCAN_API_KEY ?? "",
  },
  sourcify: { enabled: true },
  gasReporter: {
    currency: "USD",
    enabled: process.env.REPORT_GAS ? true : false,
    excludeContracts: [],
  },
  networks: {
    hardhat: {
      accounts: {
        mnemonic: MNEMONIC,
      },
      chainId: 31337,
      // the test harness (DarwinArenaHarness) adds hooks on top of the production contract
      allowUnlimitedContractSize: true,
    },
    localhost: {
      accounts: {
        mnemonic: MNEMONIC,
      },
      chainId: 31337,
      url: "http://127.0.0.1:8545",
    },
    sepolia: {
      accounts: key ? [key] : [],
      chainId: 11155111,
      url: SEPOLIA_RPC_URL,
    },
  },
  paths: {
    artifacts: "./artifacts",
    cache: "./cache",
    sources: "./contracts",
    tests: "./test",
  },
  solidity: {
    version: "0.8.27",
    settings: {
      metadata: {
        bytecodeHash: "none",
      },
      optimizer: {
        enabled: true,
        runs: 50,
      },
      viaIR: true,
      evmVersion: "cancun",
    },
  },
  typechain: {
    outDir: "types",
    target: "ethers-v6",
  },
};

export default config;
