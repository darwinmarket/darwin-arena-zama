// The basket universe: confidential tokens of the Zama ecosystem (ERC-7984 wrappers listed in
// Zama's Wrappers Registry). Index = position of the encrypted weight on chain.
//
// "zama-sepolia": Zama's own Sepolia contract, read from the Sepolia registry
//                 (0x2f0750Bbb0A246059d80e94c454586a7F27a128e).
// "mirror":       the token only exists in the mainnet registry
//                 (0xeb5015fF021DB115aCe010f23F55C2591059bBA0); we deploy a faithful Sepolia mirror
//                 (same underlying name/symbol/decimals, same OpenZeppelin wrapper).
// Every asset has a Pyth reference feed; the keeper pushes the same market price to the arena oracle.

export type AssetOrigin = "zama-sepolia" | "mirror";

export interface ArenaAsset {
  symbol: string; // confidential token symbol shown in the game
  name: string;
  underlying: string; // what it wraps
  origin: AssetOrigin;
  /** Zama's Sepolia wrapper, or null when we deploy a mirror (address in deployments.json). */
  sepolia: `0x${string}` | null;
  /** The confidential token in Zama's Ethereum mainnet registry. */
  mainnet: `0x${string}`;
  pythFeed: `0x${string}`;
  binance: string;
  coingecko: string;
}

export const ARENA_ASSETS: ArenaAsset[] = [
  {
    symbol: "cWETH",
    name: "Confidential WETH",
    underlying: "WETH",
    origin: "zama-sepolia",
    sepolia: "0x46208622DA27d91db4f0393733C8BA082ed83158",
    mainnet: "0xda9396b82634Ea99243cE51258B6A5Ae512D4893",
    pythFeed: "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    binance: "ETHUSDT",
    coingecko: "ethereum",
  },
  {
    symbol: "cWBTC",
    name: "Confidential WBTC",
    underlying: "WBTC",
    origin: "mirror",
    sepolia: null,
    mainnet: "0xd86aE89C089B380f064Fe01899B4071F1eb6Bb3d",
    pythFeed: "0xc9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33",
    binance: "WBTCUSDT",
    coingecko: "wrapped-bitcoin",
  },
  {
    symbol: "cZAMA",
    name: "Confidential ZAMA",
    underlying: "ZAMA",
    origin: "zama-sepolia",
    sepolia: "0xf2D628d2598aF4eAF94CB76a437Ff86CA78FfbFB",
    mainnet: "0x80CB147Fd86dC6dEe3Eee7e4Cee33d1397d98071",
    pythFeed: "0xe0d1c08b433ac422d7c09c2027e1aebcc3fcfbfcc64ef7fa33e50319e63e5597",
    binance: "ZAMAUSDT",
    coingecko: "zama",
  },
  {
    symbol: "cXAUt",
    name: "Confidential XAUt (gold)",
    underlying: "XAUt",
    origin: "zama-sepolia",
    sepolia: "0xe4FcF848739845BC81Dee1d5352cf3844F0a60C7",
    mainnet: "0x73cc9aF9d6BEFdb3c3fAf8a5E8c05Cb95FdaEEf1",
    pythFeed: "0x44465e17d2e9d390e70c999d5a11fda4f092847fcd2e3e5aa089d96c98a30e67",
    binance: "XAUTUSDT",
    coingecko: "tether-gold",
  },
  {
    symbol: "cPENDLE",
    name: "Confidential PENDLE",
    underlying: "PENDLE",
    origin: "mirror",
    sepolia: null,
    mainnet: "0x8900123F7e17709C1D80eda1E611A9503Cf1B3df",
    pythFeed: "0x9a4df90b25497f66b1afb012467e316e801ca3d839456db028892fe8c70c8016",
    binance: "PENDLEUSDT",
    coingecko: "pendle",
  },
  {
    symbol: "ctGBP",
    name: "Confidential tGBP",
    underlying: "tGBP",
    origin: "zama-sepolia",
    sepolia: "0xfCE5c7069c5525eF6c8C2b2E35A745bA20a2F7CC",
    mainnet: "0xa873750ccBafD5ec7Dd13bfD5237d7129832eDD9",
    pythFeed: "0x84c2dde9633d93d1bcad84e7dc41c9d56578b7ec52fabedc1f335d673df0a7c1",
    binance: "GBPUSDT",
    coingecko: "gbp", // fiat: resolved through CoinGecko exchange rates
  },
];

export const ASSET_SYMBOLS = ARENA_ASSETS.map((a) => a.symbol);
