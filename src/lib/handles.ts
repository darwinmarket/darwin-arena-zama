/**
 * Realistic gamer handles for test players (battery, e2e), so the on-chain leaderboard looks like
 * a real arena: crypto / trading / animal / evolution words, separators and numbers, max 24 bytes
 * (the arena's name limit). Deterministic per seed, unique within a generator.
 */
const PREFIX = [
  "degen", "zama", "apex", "lune", "kaito", "alpha", "basis", "theta", "gamma", "delta", "satoshi", "vault",
  "cipher", "shadow", "quiet", "silent", "dark", "neo", "proto", "primal", "feral", "wild", "lazy", "based",
];
const NOUN = [
  "whale", "shark", "otter", "falcon", "raptor", "lynx", "mantis", "koi", "wolf", "gecko", "orca", "hydra",
  "trader", "hodler", "maxi", "ape", "chad", "monk", "scout", "sniper", "farmer", "miner", "mutant", "primate",
];
const SOLO = ["kaito", "lune", "teknique", "mira", "zed", "nyx", "orion", "vega", "juno", "rook", "kestrel", "sable"];
const TLD = [".eth", ".zama", ""];

/** mulberry32: small, well-mixed PRNG. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function gamerHandle(seed: number): string {
  const r = rng(seed);
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
  const n = Math.floor(r() * 100);
  switch (Math.floor(r() * 5)) {
    case 0:
      return `${pick(PREFIX)}_${pick(NOUN)}`;
    case 1:
      return `${pick(PREFIX)}${pick(NOUN)}${n}`;
    case 2:
      return `${pick(SOLO)}${pick(TLD)}`;
    case 3:
      return `${pick(NOUN)}${pick(["maxi", "lord", "king", "pilled"])}`;
    default:
      return `${pick(SOLO)}${n}`;
  }
}

/** `count` distinct handles, stable for a given base seed. */
export function uniqueHandles(count: number, baseSeed = 1): string[] {
  const out = new Set<string>();
  for (let seed = baseSeed; out.size < count; seed++) {
    const h = gamerHandle(seed);
    if (h.length <= 24 && !/test|bot|battery/i.test(h)) out.add(h);
  }
  return [...out];
}

/** Default handle of an address: the same for everyone, no transaction needed. */
export const handleOf = (address: string) => gamerHandle(parseInt(address.slice(2, 10), 16) || 1);
