/**
 * Funds the BasketMinter reserves: for each confidential token, mint its public underlying
 * (Zama's Sepolia mocks and our mirrors all expose a capped public `mint`) and wrap it straight
 * to the minter. `npm run fund-minter` (MINTS=400 baskets of reserve by default).
 */
import { Contract } from "ethers";
import { BasketMinterAbi, ConfidentialTokenWrapperAbi, MintableERC20MockAbi } from "../../src/lib/chain/abis";
import { ADDRESSES, log, send, wallet } from "./env";

const MINTS = BigInt(process.env.MINTS ?? 400);
const MAX_UNITS_PER_ASSET = 20n; // a single asset can weigh at most 100 % = 20 units

const deployer = wallet("deployer");
const minterAddress = (ADDRESSES as unknown as Record<string, string>).BasketMinter;
if (!minterAddress) throw new Error("BasketMinter not deployed on this network");
const minter = new Contract(minterAddress, BasketMinterAbi, deployer);
const tokens: string[] = await minter.tokens();
const units: bigint[] = await minter.unitAmounts();

for (let i = 0; i < tokens.length; i++) {
  const wrapper = new Contract(tokens[i], ConfidentialTokenWrapperAbi, deployer);
  const underlying = new Contract(await wrapper.underlying(), MintableERC20MockAbi, deployer);
  const rate: bigint = await wrapper.rate();
  const decimals = BigInt(await underlying.decimals());
  const cap = 1_000_000n * 10n ** decimals;
  let need = units[i] * MAX_UNITS_PER_ASSET * MINTS * rate;
  const symbol: string = await wrapper.symbol();
  const total = need;
  while (need > 0n) {
    const amount = need > cap ? cap : need;
    await send(underlying, "mint", deployer.address, amount);
    await send(underlying, "approve", tokens[i], amount);
    await send(wrapper, "wrap", minterAddress, amount);
    need -= amount;
  }
  log("fund-minter", `${symbol}: wrapped ${total / rate} base units into the minter reserve`);
}
