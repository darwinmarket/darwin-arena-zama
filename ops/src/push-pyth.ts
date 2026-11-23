/** Posts one Pyth Hermes update to the oracle (`npm run push-pyth`): a trustless price round. */
import { Contract } from "ethers";
import { contracts, log, send, wallet } from "./env";
import { boundedFallback, fetchPrices, fetchPythUpdate } from "./prices";

const { oracle } = contracts(wallet("deployer"));
const update = await fetchPythUpdate();
if (!update) throw new Error("no Pyth API key (PYTH_API_KEY or ~/.config/zama/pyth.key)");
const pyth = new Contract(await oracle.pyth(), ["function getUpdateFee(bytes[]) view returns (uint256)"], oracle.runner);
// first round of a fresh oracle: anchor with a keeper round, then the Pyth round
if (Number(await oracle.roundCount()) === 0) {
  await send(oracle, "pushPrices", (await fetchPrices()).prices);
  await new Promise((r) => setTimeout(r, 21_000));
}
const [, , last] = await oracle.latest();
await send(oracle, "pushPyth", update, await boundedFallback(last), { value: await pyth.getUpdateFee(update) });
const [id, , prices] = await oracle.latest();
log("push-pyth", `round ${id}: ${prices.map((p: bigint) => (Number(p) / 1e10).toPrecision(6)).join(", ")}`);
