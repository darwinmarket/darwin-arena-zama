/**
 * Renames existing test profiles to realistic gamer handles (the arena's `setName` is callable
 * by each player at any time): the battery HD wallets and the e2e player.
 * `NETWORK=sepolia npm run rename-players`
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HDNodeWallet, Mnemonic, Wallet } from "ethers";
import { NETWORK, contracts, log, provider, send } from "./env";
import { gamerHandle, uniqueHandles } from "./handles";

const COUNT = Number(process.env.PLAYERS ?? 17);
const HANDLES = uniqueHandles(64, NETWORK === "sepolia" ? 1 : 1000);
const wallets: Wallet[] = [];

const mnemonicFile = join(homedir(), ".config", "zama", `battery-${NETWORK}.mnemonic`);
if (existsSync(mnemonicFile)) {
  const m = Mnemonic.fromPhrase(readFileSync(mnemonicFile, "utf8").trim());
  for (let i = 0; i < COUNT; i++) wallets.push(new Wallet(HDNodeWallet.fromMnemonic(m, `m/44'/60'/0'/0/${i}`).privateKey, provider));
}
const playerFile = join(homedir(), ".config", "zama", "player.key");
const extra = existsSync(playerFile) && !process.env.SKIP_E2E_PLAYER ? new Wallet(readFileSync(playerFile, "utf8").trim(), provider) : null;

await Promise.all(
  wallets.map(async (w, i) => {
    const { arena } = contracts(w);
    const name = (await arena.getProfile(w.address)).name as string;
    if (name === HANDLES[i]) return;
    if ((await provider.getBalance(w.address)) === 0n) return log("rename", `${w.address} has no gas, skipped`);
    await send(arena, "setName", HANDLES[i]);
    log("rename", `${name || "(none)"} -> ${HANDLES[i]}`);
  }),
);
if (extra) {
  const { arena } = contracts(extra);
  const handle = gamerHandle(Number(BigInt(extra.address) % 100_000n));
  await send(arena, "setName", handle);
  log("rename", `e2e player -> ${handle}`);
}
