/**
 * Runs the keeper and the bot side by side (each with its own wallet, so their nonces never
 * collide). ROLE=keeper or ROLE=bot runs only one of them.
 */
import { Bot } from "./bot";
import { NETWORK, log } from "./env";
import { Keeper, short } from "./keeper";

const ROLE = process.env.ROLE ?? "all";
const TICK_MS = Number(process.env.TICK_MS ?? 4000);

async function loop(name: string, actor: { init(): Promise<void>; tick(): Promise<void> }) {
  for (;;) {
    try {
      await actor.init();
      break;
    } catch (e) {
      log(name, `init failed, retrying: ${short(e)}`);
      await new Promise((r) => setTimeout(r, TICK_MS));
    }
  }
  for (;;) {
    try {
      await actor.tick();
    } catch (e) {
      log(name, `tick failed: ${short(e)}`);
    }
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

// a dropped RPC connection inside a background promise must not kill the keeper
process.on("unhandledRejection", (e) => log("ops", `ignored background error: ${short(e)}`));
log("ops", `network ${NETWORK}, role ${ROLE}`);
const jobs: Promise<void>[] = [];
if (ROLE === "all" || ROLE === "keeper") jobs.push(loop("keeper", new Keeper()));
if (ROLE === "all" || ROLE === "bot") jobs.push(loop("bot", new Bot()));
await Promise.all(jobs);
