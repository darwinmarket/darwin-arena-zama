/** Sends test ETH from the deployer: `npm run fund -- <address> <eth>`. */
import { formatEther, parseEther } from "ethers";
import { log, provider, wallet } from "./env";

const [to, amount = "0.05"] = process.argv.slice(2);
if (!to) throw new Error("usage: npm run fund -- <address> [eth]");
await (await wallet("deployer").sendTransaction({ to, value: parseEther(amount) })).wait();
log("fund", `${to} now has ${formatEther(await provider.getBalance(to))} ETH`);
