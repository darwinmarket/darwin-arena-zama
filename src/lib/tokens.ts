// Visual identity of the playable assets: the confidential tokens of the Zama ecosystem
// (see lib/assets.ts for addresses, origins and price feeds). Logos of the underlying assets
// (public/tokens), brand colours, class and risk profile.

export type TokenClass = "Blue chip" | "Ecosystem" | "Gold" | "DeFi" | "FX";

export interface TokenMeta {
  logo: string;
  underlying: string;
  color: string; // main brand colour
  accent: string; // second colour (ring gradient)
  klass: TokenClass;
  volatility: 1 | 2 | 3 | 4 | 5;
}

export const TOKENS: Record<string, TokenMeta> = {
  cWETH: { logo: "/tokens/weth.png", underlying: "WETH", color: "#627EEA", accent: "#C5D0FF", klass: "Blue chip", volatility: 3 },
  cWBTC: { logo: "/tokens/wbtc.png", underlying: "WBTC", color: "#F7931A", accent: "#FFD9A0", klass: "Blue chip", volatility: 2 },
  cZAMA: { logo: "/tokens/zama.png", underlying: "ZAMA", color: "#FFD208", accent: "#FFF6B8", klass: "Ecosystem", volatility: 5 },
  cXAUt: { logo: "/tokens/xaut.png", underlying: "XAUt", color: "#D4AF37", accent: "#FFF1B5", klass: "Gold", volatility: 1 },
  cPENDLE: { logo: "/tokens/pendle.png", underlying: "PENDLE", color: "#1BE3C2", accent: "#C9FFF4", klass: "DeFi", volatility: 4 },
  ctGBP: { logo: "/tokens/tgbp.svg", underlying: "tGBP", color: "#C8102E", accent: "#9EB6FF", klass: "FX", volatility: 1 },
};

export const TOKEN_CLASSES: TokenClass[] = ["Blue chip", "Ecosystem", "Gold", "DeFi", "FX"];

/** Mini-historique de prix déterministe (mock), orienté selon la variation 24 h. */
export function sparkline(symbol: string, change: number, n = 28): number[] {
  let seed = [...symbol].reduce((s, c) => s * 31 + c.charCodeAt(0), 7) >>> 0;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const vol = TOKENS[symbol]?.volatility ?? 3;
  const pts: number[] = [];
  let v = 0;
  for (let i = 0; i < n; i++) {
    v += (rand() - 0.5) * vol * 0.6 + change / n;
    pts.push(v);
  }
  return pts;
}

export function formatPrice(p: number) {
  if (p < 0.001) return `$${p.toFixed(7)}`;
  if (p < 1) return `$${p.toFixed(4)}`;
  return `$${p.toFixed(2)}`;
}
