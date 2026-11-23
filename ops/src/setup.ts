/**
 * One-off setup after a deployment, run with the deployer key:
 *  - funds the keeper and bot wallets with gas,
 *  - authorises the keeper as price updater and pushes a first round,
 *  - mints cUSDC to the bot, approves the arena as operator, names the bot.
 */
import { formatEther, parseEther } from "ethers";
import { ADDRESSES, NETWORK, contracts, log, provider, wallet, walletAddress } from "./env";
import { fetchPrices } from "./prices";

const GAS_TARGET = parseEther(process.env.GAS_TARGET ?? (NETWORK === "sepolia" ? "0.4" : "10"));
const BOT_CUSDC = 10_000n * 1_000_000n;

const deployer = wallet("deployer");
const { oracle, token } = contracts(deployer);
const keeper = walletAddress("keeper");
const bot = walletAddress("bot");

for (const [name, addr] of [
  ["keeper", keeper],
  ["bot", bot],
] as const) {
  const bal = await provider.getBalance(addr);
  if (bal < GAS_TARGET) {
    await (await deployer.sendTransaction({ to: addr, value: GAS_TARGET - bal })).wait();
    log("setup", `${name} ${addr} topped up to ${formatEther(GAS_TARGET)} ETH`);
  } else log("setup", `${name} ${addr} has ${formatEther(bal)} ETH`);
}

if (!(await oracle.isUpdater(keeper))) {
  await (await oracle.setUpdater(keeper, true)).wait();
  log("setup", "keeper authorised on the oracle");
}
const { prices, source } = await fetchPrices();
await (await oracle.pushPrices(prices)).wait();
log("setup", `first price round pushed (${source})`);

await (await token.mint(bot, BOT_CUSDC)).wait();
log("setup", "minted 10,000 cUSDC to the bot");

const botSigner = wallet("bot");
const { token: botToken, arena: botArena } = contracts(botSigner);
const until = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
await (await botToken.setOperator(ADDRESSES.DarwinArena, until)).wait();
await (await botArena.setName("Darwin Bot")).wait();
log("setup", "bot approved the arena and is named 'Darwin Bot'");
