/**
 * Drives every unfinished match of an arena to its end (draft timeout, mutations with KMS proofs,
 * settle, finalize with KMS proof) so no stake stays escrowed, e.g. after a keeper outage or for
 * a previous deployment: `ARENA=0x… NETWORK=sepolia npm run sweep`.
 */
import { Keeper, Status } from "./keeper";
import { contracts, log, wallet } from "./env";

const { arena } = contracts(wallet("keeper"));
const keeper = new Keeper();
await keeper.init();
for (let round = 0; round < 80; round++) {
  const count: bigint = await arena.matchCount();
  let open = 0;
  for (let id = 1n; id <= count; id++) {
    const s = Number((await arena.getMatch(id)).status);
    if (s === Status.Drafting || s === Status.Live || s === Status.Settled) open++;
  }
  if (!open) break;
  log("sweep", `round ${round}: ${open} unfinished matches`);
  await keeper.tick();
  await new Promise((r) => setTimeout(r, 6000));
}
log("sweep", "done");
process.exit(0);
