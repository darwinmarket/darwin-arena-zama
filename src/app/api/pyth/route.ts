// Server-only proxy to Pyth Hermes. The Pyth API key (PYTH_API_KEY, never NEXT_PUBLIC) stays on
// the server; the browser gets the *signed* update for our six feeds and posts it on chain itself
// (ArenaPriceOracle.pushPyth -> Pyth.updatePriceFeeds, verified with Wormhole signatures), so
// trusting this route is not required: a forged update would be rejected by the Pyth contract.
import { NextResponse, type NextRequest } from "next/server";
import { ARENA_ASSETS } from "@/lib/assets";

export const dynamic = "force-dynamic";

const HERMES = process.env.PYTH_HERMES_URL ?? "https://hermes.pyth.network";
const FEEDS = ARENA_ASSETS.map((a) => a.pythFeed); // whitelist: only our feeds, in asset order
const CACHE_MS = 3000;
const RATE_LIMIT = 60; // requests per minute per client (live race prices every 2.5 s + autopilot pushes)
const hits = new Map<string, { count: number; reset: number }>();
let cache: { at: number; body: unknown } | null = null;
/** Feeds the API key is not entitled to (Hermes answers 403 "Not entitled: feed <id>"). */
const notEntitled = new Set<string>();

export async function GET(req: NextRequest) {
  const key = process.env.PYTH_API_KEY?.trim();
  if (!key) return NextResponse.json({ ok: false, reason: "no-key" }, { status: 503 });

  const client = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  const now = Date.now();
  const h = hits.get(client);
  if (!h || now > h.reset) hits.set(client, { count: 1, reset: now + 60_000 });
  else if (++h.count > RATE_LIMIT) return NextResponse.json({ ok: false, reason: "rate-limited" }, { status: 429 });

  if (cache && now - cache.at < CACHE_MS) return NextResponse.json(cache.body);

  try {
    for (let attempt = 0; attempt < FEEDS.length; attempt++) {
      const feeds = FEEDS.filter((f) => !notEntitled.has(f.toLowerCase()));
      if (!feeds.length) return NextResponse.json({ ok: false, reason: "no-entitled-feed" }, { status: 502 });
      const url = `${HERMES}/v2/updates/price/latest?${feeds.map((f) => `ids[]=${f}`).join("&")}&parsed=true&encoding=hex`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, cache: "no-store", signal: AbortSignal.timeout(6000) });
      if (res.status === 403) {
        const m = /feed (0x)?([0-9a-fA-F]{64})/.exec(await res.text());
        if (!m) return NextResponse.json({ ok: false, reason: "hermes-403" }, { status: 502 });
        notEntitled.add(`0x${m[2].toLowerCase()}`);
        continue;
      }
      if (!res.ok) return NextResponse.json({ ok: false, reason: `hermes-${res.status}` }, { status: 502 });
      const data = (await res.json()) as {
        binary: { data: string[] };
        parsed: { id: string; price: { price: string; expo: number; publish_time: number } }[];
      };
      const body = {
        ok: true,
        updateData: data.binary.data.map((d) => `0x${d}`),
        feeds,
        publishTime: Math.min(...data.parsed.map((p) => p.price.publish_time)),
        prices: data.parsed.map((p) => ({ id: `0x${p.id}`, price: Number(p.price.price) * 10 ** p.price.expo })),
      };
      cache = { at: now, body };
      return NextResponse.json(body);
    }
    return NextResponse.json({ ok: false, reason: "no-entitled-feed" }, { status: 502 });
  } catch (e) {
    return NextResponse.json({ ok: false, reason: (e as Error).name }, { status: 502 });
  }
}
