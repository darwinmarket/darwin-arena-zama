// Public market data used next to the oracle.

/** Kraken GBP/USD mid (Binance GBPUSDT is a dead pair: no trades, empty book). */
export async function krakenGbpUsd(): Promise<number> {
  const body = (await (await fetch("https://api.kraken.com/0/public/Ticker?pair=GBPUSD")).json()) as {
    result: Record<string, { a: [string]; b: [string] }>;
  };
  const t = Object.values(body.result)[0];
  return (Number(t.a[0]) + Number(t.b[0])) / 2;
}
