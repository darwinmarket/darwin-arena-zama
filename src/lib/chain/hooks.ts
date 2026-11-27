"use client";

// React hooks over the arena: wallet, confidential balance, profiles, live match state, prices.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { delegateClients } from "./sessionKey";
import { handleOf } from "@/lib/handles";
import { useCallback, useEffect, useState } from "react";
import type { Hex } from "viem";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { ARENA_ASSETS } from "../assets";
import { asset } from "@/lib/asset";
import { krakenGbpUsd } from "./market";
import { rankFromPoints } from "../rank";
import type { Player } from "../types";
import * as arena from "./arena";
import { ASSET_ORDER, CHAIN, MatchStatus, PRICE_DECIMALS, USDC_DECIMALS } from "./config";
import { hasSession, userDecrypt } from "./fhe";
import { ADDRESSES } from "./config";

// ---------------------------------------------------------------- wallet

/** Event that opens the wallet picker. */
export const CONNECT_EVENT = "darwin-arena:connect";

export function useWallet() {
  const { address, isConnected, chainId } = useAccount();
  const { connector: active } = useAccount();
  const { connectAsync, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const wrongChain = isConnected && chainId !== CHAIN.id;
  // wallets announced by the browser (EIP-6963): MetaMask, Rabby, Phantom... The generic
  // "Injected" entry is whatever owns window.ethereum (often Phantom): shown only when alone.
  const wallets = connectors.some((c) => c.type !== "injected" || c.id !== "injected") ? connectors.filter((c) => c.id !== "injected") : connectors;
  /** Opens the wallet picker (TopBar), which connects the chosen wallet. */
  const connect = useCallback(async () => {
    window.dispatchEvent(new Event(CONNECT_EVENT));
  }, []);
  const connectWith = useCallback(
    async (id: string) => {
      const connector = connectors.find((c) => c.id === id) ?? connectors[0];
      if (!connector) throw new Error("No browser wallet found. Install MetaMask or Rabby.");
      await connectAsync({ connector, chainId: CHAIN.id });
    },
    [connectAsync, connectors],
  );
  const switchChain = useCallback(async () => {
    try {
      await switchChainAsync({ chainId: CHAIN.id });
    } catch (e) {
      if (/phantom/i.test(active?.name ?? ""))
        throw new Error("Phantom only reaches Sepolia in Testnet mode: Settings > Developer settings > Testnet mode. Or disconnect and pick MetaMask or Rabby.");
      throw e;
    }
  }, [switchChainAsync, active]);
  return {
    address: address as Hex | undefined,
    isConnected,
    wrongChain,
    connect,
    connectWith,
    wallets: wallets.map((c) => ({ id: c.id, name: c.name, icon: c.icon })),
    walletName: active?.name,
    disconnect,
    switchChain,
    connecting: isPending,
  };
}

/**
 * Decrypts the player's own values. Match values (basket, score) are also readable by the match's
 * delegate key (v8), which signs its decryption session itself: no prompt. Anything else (the
 * cUSDC balance, an older match) falls back to the wallet (one EIP-712 signature per day).
 */
export function useDecrypt() {
  const { address } = useAccount();
  return useCallback(
    async (items: { handle: string; contract: string }[]) => {
      if (!address) throw new Error("connect a wallet first");
      const d = delegateClients(false);
      if (d && items.every((i) => i.contract.toLowerCase() === ADDRESSES.DarwinArena.toLowerCase())) {
        try {
          return await userDecrypt(d.account.address, (typed) =>
            d.account.signTypedData({
              domain: typed.domain,
              types: { UserDecryptRequestVerification: [...typed.types.UserDecryptRequestVerification] },
              primaryType: "UserDecryptRequestVerification",
              message: typed.message,
            } as Parameters<typeof d.account.signTypedData>[0]),
          items);
        } catch {
          // not this delegate's match: the wallet decrypts
        }
      }
      return userDecrypt(address, arena.signDecryptSession, items);
    },
    [address],
  );
}

// ---------------------------------------------------------------- confidential balance

/**
 * cUSDC balance: the handle is public, the amount is not. It is decrypted in the browser once
 * the player has signed a decryption session (`reveal`); afterwards it refreshes on its own.
 */
export function useCusdcBalance() {
  const { address } = useAccount();
  const decrypt = useDecrypt();
  const [revealed, setRevealed] = useState(false);
  const handle = useQuery({
    queryKey: ["cusdc-handle", address],
    queryFn: () => arena.balanceHandle(address!),
    enabled: !!address,
    refetchInterval: 6000,
  });
  useEffect(() => {
    if (address && hasSession(address)) setRevealed(true);
  }, [address]);
  const value = useQuery({
    queryKey: ["cusdc-value", handle.data],
    queryFn: async () => {
      const [v] = await decrypt([{ handle: handle.data!, contract: ADDRESSES.StakeToken }]);
      return Number(v) / 10 ** USDC_DECIMALS;
    },
    enabled: !!handle.data && revealed,
    staleTime: Infinity,
    retry: false,
    // a new handle (after a stake or a prize) keeps the last amount on screen while it decrypts
    placeholderData: (prev) => prev,
  });
  // While decrypting, tell "waiting for the wallet signature" from "the relayer is decrypting":
  // the session lands in storage the moment the player signs.
  const [signed, setSigned] = useState(false);
  useEffect(() => {
    if (!address || !value.isFetching) return;
    const tick = () => setSigned(hasSession(address));
    tick();
    const t = setInterval(tick, 400);
    return () => clearInterval(t);
  }, [address, value.isFetching]);
  const stage: "locked" | "signing" | "decrypting" | "ready" | "error" = !revealed
    ? "locked"
    : value.isFetching
      ? signed ? "decrypting" : "signing"
      : value.error
        ? "error"
        : value.data === undefined
          ? "decrypting"
          : "ready";
  return {
    value: value.data,
    loading: value.isFetching,
    stage,
    revealed,
    reveal: () => {
      if (value.error) void value.refetch();
      else setRevealed(true);
    },
    error: value.error as Error | null,
  };
}

export function useOperatorApproved() {
  const { address } = useAccount();
  return useQuery({
    queryKey: ["operator", address],
    queryFn: () => arena.isOperator(address!),
    enabled: !!address,
  });
}

// ---------------------------------------------------------------- profiles

const BANNER_COLORS = ["grey", "teal", "red", "purple"] as const;

export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** On-chain profile shaped as the front's Player (banner and showcase are cosmetic). */
export function toPlayer(address: string, profile?: arena.OnChainProfile | null): Player {
  const points = Number(profile?.points ?? 0);
  const rank = rankFromPoints(points);
  const color = BANNER_COLORS[parseInt(address.slice(-2), 16) % 4];
  return {
    id: address,
    name: profile?.name || handleOf(address),
    avatar: "",
    rank,
    bannerId: `${rank.tier}-${color}`,
    showcase: [null, null, null, null],
  };
}

export function useOnChainProfile(address?: string) {
  return useQuery({
    queryKey: ["profile", address],
    queryFn: () => arena.getProfile(address as Hex),
    enabled: !!address && address !== "0x0000000000000000000000000000000000000000",
    refetchInterval: 15_000,
  });
}

// ---------------------------------------------------------------- matches

/**
 * A match only moves forward. The public RPC is load-balanced and a node a block or two behind can
 * answer with an older state (seen on Sepolia: a draft under way read back as not joined yet, and
 * the play page flashed back to the lobby for 3 s while recording the demo). Such a read is
 * dropped and the newer state kept.
 */
function matchIsBehind(next: arena.OnChainMatch, prev: arena.OnChainMatch) {
  const n = (m: arena.OnChainMatch) => [
    Number(m.status),
    Number(m.mutationsRevealed),
    Number(m.mutationsApplied),
    Number(m.rebalances[0]) + Number(m.rebalances[1]),
    Number(m.submitted[0]) + Number(m.submitted[1]),
    Number(m.lastRoundId),
  ];
  const a = n(next);
  const b = n(prev);
  return a.some((v, i) => v < b[i]);
}

export function useMatch(id: bigint | null, interval = 3000) {
  return useQuery({
    queryKey: ["match", id?.toString()],
    queryFn: async () => {
      const m = await arena.getMatch(id!);
      // a node that has not seen the match yet returns an empty struct (status None, table 0): the
      // lobby flashed "Find an opponent / Race for 1 cUSDC" between the stake and the countdown
      if (Number(m.status) === MatchStatus.None) throw new Error("match not visible on this node yet");
      return m;
    },
    retry: 8,
    retryDelay: 1000,
    enabled: id !== null && id > 0n,
    refetchInterval: interval,
    structuralSharing: (prev: unknown, next: unknown) =>
      prev && next && matchIsBehind(next as arena.OnChainMatch, prev as arena.OnChainMatch) ? prev : next,
  });
}

/** The player's latest match if it is still in progress (to resume after a reload). */
export function useActiveMatchId() {
  const { address } = useAccount();
  return useQuery({
    queryKey: ["active-match", address],
    queryFn: async () => {
      const history = await arena.historyOf(address!);
      const last = history.at(-1);
      if (!last) return null;
      const m = await arena.getMatch(last);
      const s = Number(m.status);
      return s === MatchStatus.Open || s === MatchStatus.Drafting || s === MatchStatus.Live || s === MatchStatus.Settled
        ? last
        : null;
    },
    enabled: !!address,
    staleTime: 0,
  });
}

export function useHistory(address?: string) {
  return useQuery({
    queryKey: ["history", address],
    queryFn: async () => {
      const ids = await arena.historyOf(address as Hex);
      const recent = [...ids].reverse().slice(0, 12);
      return Promise.all(recent.map(async (id) => ({ id, match: await arena.getMatch(id) })));
    },
    enabled: !!address,
    refetchInterval: 20_000,
  });
}

export function useArenaTiming() {
  return useQuery({
    queryKey: ["timing"],
    queryFn: async () => {
      const [offsets, freeze, grace, grid, draft] = await Promise.all([
        arena.mutationOffsets(),
        arena.freezeSeconds(),
        arena.settleGrace(),
        arena.gridSeconds(),
        arena.draftSeconds(),
      ]);
      return { offsets: offsets.map(Number), freeze: Number(freeze), grace: Number(grace), grid: Number(grid), draft: Number(draft) };
    },
    staleTime: Infinity,
  });
}

export function useInvalidate() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries(), [qc]);
}

// ---------------------------------------------------------------- prices

const BINANCE = ARENA_ASSETS.map((a) => a.binance);

/** Live samples kept in this tab, so a later anchor can be read from the very same source. */
const samples: { t: number; prices: Record<string, number> }[] = [];
function sampleAt(ts: number): Record<string, number> | undefined {
  // the first sample at or after `ts` (within 6 s), else the last one before it (within 3 s)
  const after = samples.find((x) => x.t >= ts && x.t - ts <= 6);
  if (after) return after.prices;
  const before = [...samples].reverse().find((x) => x.t < ts && ts - x.t <= 3);
  return before?.prices;
}

/**
 * Live prices for the race: order-book mids (bid+ask)/2 from Binance, which move at half a tick
 * (a ZAMA tick is ~0.02 %, a PENDLE tick ~0.08 %: last-trade prices sat still for a whole
 * minute), and GBP/USD from Kraken. The on-chain oracle is the fallback. On-chain scoring only
 * ever uses oracle rounds.
 */
export function useLivePrices(interval = 4000) {
  return useQuery({
    queryKey: ["live-prices"],
    queryFn: async (): Promise<Record<string, number>> => {
      try {
        const symbols = BINANCE.filter((b) => b !== "GBPUSDT");
        const url = `https://api.binance.com/api/v3/ticker/bookTicker?symbols=${encodeURIComponent(JSON.stringify(symbols))}`;
        const [rows, gbp] = await Promise.all([
          fetch(url).then((r) => r.json() as Promise<{ symbol: string; bidPrice: string; askPrice: string }[]>),
          krakenGbpUsd().catch(() => NaN),
        ]);
        const by = new Map(rows.map((r) => [r.symbol, (Number(r.bidPrice) + Number(r.askPrice)) / 2]));
        by.set("GBPUSDT", gbp);
        const prices = Object.fromEntries(ASSET_ORDER.map((s, i) => [s, by.get(BINANCE[i]) ?? NaN]));
        samples.push({ t: Math.floor(Date.now() / 1000), prices });
        if (samples.length > 600) samples.shift();
        return prices;
      } catch {
        const [, , prices] = await arena.latestRound();
        return Object.fromEntries(ASSET_ORDER.map((s, i) => [s, Number(prices[i]) / 10 ** PRICE_DECIMALS]));
      }
    },
    refetchInterval: interval,
  });
}

/**
 * Market prices at a past second (Binance 1 s candles, open price), keyed by symbol. Used to
 * anchor the live score: the move since an oracle checkpoint is measured market-to-market, so
 * the chart does not jump when the oracle's price and the market's differ slightly.
 */
export function useMarketAt(ts?: number) {
  return useQuery({
    queryKey: ["market-at", ts],
    queryFn: async (): Promise<Record<string, number>> => {
      // same source as the live prices when this tab sampled that second (mid vs mid, no spread
      // jump); after a reload, Binance 1 s candles
      const seen = sampleAt(ts!);
      if (seen) return seen;
      const rows = await Promise.all(
        BINANCE.map((sym) =>
          fetch(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=1s&startTime=${ts! * 1000}&limit=1`)
            .then((r) => r.json() as Promise<[number, string][]>)
            .then((k) => Number(k[0]?.[1]))
            .catch(() => NaN),
        ),
      );
      return Object.fromEntries(ASSET_ORDER.map((s, i) => [s, rows[i]]));
    },
    // only once that second is in the past: asked during the starting grid, Binance has no candle
    // yet, and the empty answer would be cached for the whole race (score stuck at 0)
    enabled: ts !== undefined && ts > 0 && ts < Math.floor(Date.now() / 1000) - 1,
    staleTime: Infinity,
  });
}

/**
 * Live Pyth prices (through our /api/pyth route), keyed by symbol, for the feeds the API key
 * covers. Much finer than exchange tickers (a Binance tick on ZAMA is ~0.2 %, GBPUSDT is dead),
 * and the same source as the oracle rounds the contract scores with.
 */
export function useLivePyth(interval = 2500) {
  return useQuery({
    queryKey: ["live-pyth"],
    queryFn: async (): Promise<Record<string, number>> => {
      const res = await fetch(asset("/api/pyth"), { cache: "no-store" });
      const body = (await res.json()) as { ok?: boolean; prices?: { id: string; price: number }[] };
      if (!body.ok || !body.prices) return {};
      const byFeed = new Map(body.prices.map((p) => [p.id.toLowerCase(), p.price]));
      return Object.fromEntries(
        ARENA_ASSETS.map((a) => [a.symbol, byFeed.get(a.pythFeed.toLowerCase())]).filter(([, p]) => typeof p === "number" && (p as number) > 0),
      );
    },
    refetchInterval: interval,
  });
}

/** Oracle round prices as floats, keyed by symbol. */
export function useRoundPrices(roundId?: bigint) {
  return useQuery({
    queryKey: ["round", roundId?.toString()],
    queryFn: async () => {
      const [ts, prices] = await arena.getRound(roundId!);
      return {
        timestamp: Number(ts),
        prices: Object.fromEntries(ASSET_ORDER.map((s, i) => [s, Number(prices[i]) / 10 ** PRICE_DECIMALS])) as Record<string, number>,
      };
    },
    enabled: roundId !== undefined,
    staleTime: Infinity,
    // a race's first round can be asked for before it is pushed: keep asking
    retry: 60,
    retryDelay: 2000,
  });
}

const SOURCES = ["keeper", "Pyth", "public fallback"] as const;

/** Latest oracle round and which source priced it (keeper, Pyth, public fallback). */
/** Latest oracle prices (the prices the duel is scored with), keyed by symbol. */
export function useOraclePrices(interval = 10_000) {
  return useQuery({
    queryKey: ["oracle-prices"],
    queryFn: async () => {
      const [, , prices] = await arena.latestRound();
      return Object.fromEntries(ASSET_ORDER.map((s, i) => [s, Number(prices[i]) / 10 ** PRICE_DECIMALS])) as Record<string, number>;
    },
    refetchInterval: interval,
  });
}

export function useOracleStatus(interval = 6000) {
  return useQuery({
    queryKey: ["oracle-status"],
    queryFn: async () => {
      const [id, ts] = await arena.latestRound();
      const source = await arena.roundSource(id);
      return { id: Number(id), timestamp: Number(ts), source: SOURCES[Number(source)] ?? "unknown" };
    },
    refetchInterval: interval,
  });
}

/** Wall clock in seconds, ticking. Sepolia block timestamps track wall time closely. */
export function useNow(tickMs = 1000) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), tickMs);
    return () => clearInterval(t);
  }, [tickMs]);
  return now;
}
