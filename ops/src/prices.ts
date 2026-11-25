/**
 * Market data for the six arena assets (the underlyings of the confidential tokens, each with a
 * Pyth reference feed listed in src/lib/assets.ts), from public endpoints: Binance spot, with
 * CoinGecko as fallback. Prices are integers with 10 decimals, the ArenaPriceOracle format.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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
  // Binance GBPUSDT is a dead pair (stale at 1.18 while GBP/USD is ~1.31): GBP comes from the
  // CoinGecko exchange rates instead, the same source as the CoinGecko fallback
  const gbp = BINANCE.includes("GBPUSDT") ? await gbpUsd() : null;
  return BINANCE.map((s) => {
    if (s === "GBPUSDT" && gbp) return toFixed10(gbp);
    const p = bySymbol.get(s);
    if (!p) throw new Error(`binance missing ${s}`);
    return toFixed10(p);
  });
}

async function gbpUsd(): Promise<number> {
  const fx = (await (await fetch("https://api.coingecko.com/api/v3/exchange_rates", { signal: AbortSignal.timeout(8000) })).json()) as {
    rates: Record<string, { value: number }>;
  };
  return fx.rates.usd.value / fx.rates.gbp.value;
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

/** Pyth API key from env PYTH_API_KEY or ~/.config/zama/pyth.key (never logged). */
function pythKey(): string | undefined {
  if (process.env.PYTH_API_KEY) return process.env.PYTH_API_KEY.trim();
  const file = join(homedir(), ".config", "zama", "pyth.key");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : undefined;
}

const notEntitled = new Set<string>();

/**
 * Signed Pyth Hermes update for the feeds the API key is entitled to (posted on chain with
 * oracle.pushPyth); feeds answered with 403 "Not entitled" are skipped and priced by the bounded
 * fallback instead.
 */
export async function fetchPythUpdate(): Promise<string[] | null> {
  const key = pythKey();
  if (!key) return null;
  for (let attempt = 0; attempt < ARENA_ASSETS.length; attempt++) {
    const feeds = ARENA_ASSETS.map((a) => a.pythFeed.toLowerCase()).filter((f) => !notEntitled.has(f));
    if (!feeds.length) return null;
    const res = await fetch(`https://hermes.pyth.network/v2/updates/price/latest?${feeds.map((f) => `ids[]=${f}`).join("&")}&encoding=hex`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 403) {
      const m = /feed (0x)?([0-9a-fA-F]{64})/.exec(await res.text());
      if (!m) return null;
      notEntitled.add(`0x${m[2].toLowerCase()}`);
      continue;
    }
    if (!res.ok) throw new Error(`hermes ${res.status}`);
    const body = (await res.json()) as { binary: { data: string[] } };
    return body.binary.data.map((d) => `0x${d}`);
  }
  return null;
}

/** Market prices clamped to +/-0.99 % of the last round (the oracle's fallback bound). */
export async function boundedFallback(last: readonly bigint[]): Promise<bigint[]> {
  const { prices } = await fetchPrices();
  return prices.map((p, i) => {
    const lo = (last[i] * 9_901n) / 10_000n;
    const hi = (last[i] * 10_099n) / 10_000n;
    return p < lo ? lo : p > hi ? hi : p;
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
