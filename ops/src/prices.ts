/**
 * Market data for the six arena assets (the underlyings of the confidential tokens, each with a
 * Pyth reference feed listed in src/lib/assets.ts), from public endpoints: Binance spot, with
 * CoinGecko as fallback. Prices are integers with 10 decimals, the ArenaPriceOracle format.
 */
import { ARENA_ASSETS } from "../../src/lib/assets";

export const ASSETS = ARENA_ASSETS.map((a) => a.symbol);
export const PRICE_DECIMALS = 10;

const BINANCE = ARENA_ASSETS.map((a) => a.binance);
const COINGECKO = ARENA_ASSETS.map((a) => a.coingecko);

/** Decimal string -> bigint with 10 decimals, without float rounding. */
export function toFixed10(value: string | number): bigint {
  const s = typeof value === "number" ? value.toFixed(PRICE_DECIMALS + 2) : value;
  const [int, frac = ""] = s.split(".");
  return BigInt(int + (frac + "0".repeat(PRICE_DECIMALS)).slice(0, PRICE_DECIMALS));
}

async function fromBinance(): Promise<bigint[]> {
  const url = `https://api.binance.com/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(BINANCE))}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`binance ${res.status}`);
  const rows = (await res.json()) as { symbol: string; price: string }[];
  const bySymbol = new Map(rows.map((r) => [r.symbol, r.price]));
  return BINANCE.map((s) => {
    const p = bySymbol.get(s);
    if (!p) throw new Error(`binance missing ${s}`);
    return toFixed10(p);
  });
}

async function fromCoinGecko(): Promise<bigint[]> {
  // crypto ids through /simple/price, fiat (gbp) through the BTC-based exchange rates
  const ids = COINGECKO.filter((id) => id !== "gbp");
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(",")}&vs_currencies=usd`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`coingecko ${res.status}`);
  const data = (await res.json()) as Record<string, { usd: number }>;
  if (COINGECKO.includes("gbp")) {
    const fx = (await (await fetch("https://api.coingecko.com/api/v3/exchange_rates", { signal: AbortSignal.timeout(8000) })).json()) as {
      rates: Record<string, { value: number }>;
    };
    data.gbp = { usd: fx.rates.usd.value / fx.rates.gbp.value };
  }
  return COINGECKO.map((id) => {
    const p = data[id]?.usd;
    if (!p) throw new Error(`coingecko missing ${id}`);
    return toFixed10(p);
  });
}

export async function fetchPrices(): Promise<{ prices: bigint[]; source: string }> {
  try {
    return { prices: await fromBinance(), source: "binance" };
  } catch (e) {
    return { prices: await fromCoinGecko(), source: `coingecko (binance: ${(e as Error).message})` };
  }
}

// `npm run prices`: print the current feed
if (import.meta.url === `file://${process.argv[1]}`) {
  fetchPrices().then(({ prices, source }) => {
    console.log(source);
    ASSETS.forEach((a, i) => console.log(a.padEnd(5), prices[i].toString(), Number(prices[i]) / 10 ** PRICE_DECIMALS));
  });
}
