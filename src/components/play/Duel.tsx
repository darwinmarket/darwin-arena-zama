"use client";

// Step 3, the live duel: its state and the shared pieces (the screen itself is the race,
// components/race/RaceDuel.tsx).
// Your live score is decrypted locally, the rival's stays ENCRYPTED; the public "who leads" beacon
// is decrypted at each mutation. The three mutations are drawn encrypted at the join, become publicly
// decryptable when both baskets lock (the KMS works during the starting grid), are announced to both
// players at once and fire at their time. Your basket is decrypted from the chain (it changes on SWAP or
// rebalance); the rival's never is.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { GiChemicalDrop, GiPadlock, GiSnowflake1, GiCycle } from "react-icons/gi";
import type { IconType } from "react-icons";
import { fmtClock } from "@/components/game/GameTimer";
import { TokenCoin } from "@/components/game/TokenCoin";
import { getRound, leadHandle, mutationHandles, rebalance as rebalanceTx, roundAtOrBefore, scoreAt, weightHandles, type OnChainMatch, friendlyError } from "@/lib/chain/arena";
import { ADDRESSES, ASSET_ORDER, MUTATION_KINDS, MatchStatus, NO_ASSET, PRICE_DECIMALS, SCORE_PERCENT_DIVISOR, START_MAX_AGE } from "@/lib/chain/config";
import { publicDecrypt } from "@/lib/chain/fhe";
import {
  toPlayer,
  useArenaTiming,
  useDecrypt,
  useLivePrices,
  useLivePyth,
  useMarketAt,
  useNow,
  useOnChainProfile,
  useOracleStatus,
  useRoundPrices,
  useWallet,
} from "@/lib/chain/hooks";
import { MAX_REBALANCES } from "@/lib/mock";
import { useProfile } from "@/lib/store";
import { TOKENS } from "@/lib/tokens";
import type { BasketLeg, Mutation, MutationKind } from "@/lib/types";
import { toWeights } from "./Draft";

export const ME_COLOR = "#2de2ff";
export const OPP_COLOR = "#ff3fb4";

export const MUTATION_ART: Record<MutationKind, { icon: IconType; color: string; title: string }> = {
  DOUBLE: { icon: GiChemicalDrop, color: "#ffc861", title: "Double weight" },
  FREEZE: { icon: GiSnowflake1, color: "#7fe9ff", title: "Freeze" },
  SWAP: { icon: GiCycle, color: "#c07bff", title: "Swap" },
};

export interface DuelOutcome {
  myScore: number;
  oppScore: number;
  myBasket: BasketLeg[];
}

export interface FeedItem {
  t: number;
  text: string;
  tone: "info" | "mutation" | "me";
}

export type Lead = "me" | "rival" | "even" | null;

/** Six on-chain weights (units of 5 %) -> legs in percent. */
const ZERO_HANDLE = /^0x0+$/;

export const toLegs = (w: number[]): BasketLeg[] =>
  ASSET_ORDER.map((symbol, i) => ({ symbol, weight: w[i] * 5 })).filter((l) => l.weight > 0);

const MUTATION_LABEL = (kind: MutationKind, symbol: string, freeze: number) =>
  kind === "DOUBLE" ? `${symbol} weight x2` : kind === "FREEZE" ? `${symbol} frozen for ${freeze}s` : `Players swap their ${symbol} weights`;

/** Everything the live duel screen needs, read from the match on chain and decrypted locally. */
export function useLiveDuel({
  matchId,
  match,
  basket,
  onEnd,
}: {
  matchId: bigint;
  match: OnChainMatch;
  basket: BasketLeg[];
  onEnd: (o: DuelOutcome) => void;
}) {
  const { me } = useProfile();
  const { address } = useWallet();
  const decrypt = useDecrypt();
  const now = useNow();
  const { data: timing } = useArenaTiming();
  const { data: live } = useLivePrices(2000);
  // The chain does not take an idle oracle's old price as the start price (no game for a while:
  // the last round can be an hour old): the race then counts from the next round. Mirror it, so
  // the live score never counts a move the chain skips (DarwinArena.START_MAX_AGE).
  const { data: startRound } = useRoundPrices(match.startRoundId);
  const idleStart = !!startRound && startRound.timestamp + START_MAX_AGE < Number(match.startAt);
  const startId = idleStart ? match.startRoundId + 1n : match.startRoundId;
  const { data: freshStart } = useRoundPrices(idleStart ? startId : undefined);
  const start = idleStart ? freshStart : startRound;
  // the live part is measured from the round of the score decrypted so far, not from the match's
  // latest checkpoint: decrypting a new checkpoint takes seconds, and measuring from it before its
  // score is known drops the moves in between (seen at the bell, right after the last mutation)
  const [checkpointState, setCheckpointState] = useState<{ score: number; round: bigint | null }>({ score: 0, round: null });
  const checkpointId = checkpointState.round !== null && checkpointState.round > startId ? checkpointState.round : startId;
  const { data: checkpoint } = useRoundPrices(checkpointId);
  const { data: oracleStatus } = useOracleStatus();
  // market prices at the checkpoint and at the start: the live part of the score and the per-asset
  // moves are measured market-to-market (no jump when oracle and market prices differ slightly)
  // the chain counts scores from the green light (grid moves skipped): anchor there at the latest
  const { data: checkpointMarket } = useMarketAt(checkpoint ? Math.max(checkpoint.timestamp, Number(match.startAt)) : undefined);
  // Market return of an asset since a past second; 1 (no move) when the market has no data there
  // (an illiquid pair such as Binance GBPUSDT has no candles): the oracle price then stands still.
  // Preferred: live Pyth price over the checkpoint round's price (oracle rounds are Pyth prices,
  // so the levels agree and the move is exactly what the next round will score); otherwise the
  // exchange ticker's return since the checkpoint second.
  const { data: pyth } = useLivePyth(2500);
  const marketRatio = (at: Record<string, number> | undefined, s: string) => {
    const p = pyth?.[s];
    const c = checkpoint?.prices[s];
    if (p && c) {
      const rp = p / c;
      if (Number.isFinite(rp) && rp > 0.9 && rp < 1.1) return rp;
    }
    const r = live && at ? live[s] / at[s] : NaN;
    return Number.isFinite(r) && r > 0 ? r : 1;
  };

  const side = match.players[0] === address ? 0 : 1;
  const rivalAddress = match.players[1 - side];
  const { data: rivalProfile } = useOnChainProfile(rivalAddress);
  const rival = toPlayer(rivalAddress, rivalProfile);

  const startAt = Number(match.startAt);
  const endAt = Number(match.endAt);
  const duration = endAt - startAt;
  const elapsed = Math.max(0, Math.min(duration, now - startAt));
  const left = duration - elapsed;
  const offsets = timing?.offsets ?? [20, 35, 50];
  const freezeSeconds = timing?.freeze ?? 10;
  const applied = Number(match.mutationsApplied);
  const myRebalances = Number(match.rebalances[side]);
  const rivalRebalances = Number(match.rebalances[1 - side]);

  // ---------------------------------------------------------------- mutations
  // All three mutations are publicly decryptable from the lock: once the KMS answers (during the
  // grid or the first seconds of the race) they are announced together, then fire at their time.
  const revealed = Number(match.mutationsRevealed);
  const { data: announcedAll } = useQuery({
    queryKey: ["announced", matchId.toString()],
    queryFn: async () => {
      const handles = await Promise.all([0, 1, 2].map((k) => mutationHandles(matchId, k)));
      const { values } = await publicDecrypt(handles.flat());
      return [0, 1, 2].map((k) => ({ kind: MUTATION_KINDS[Number(values[2 * k])] as MutationKind, symbol: ASSET_ORDER[Number(values[2 * k + 1])] }));
    },
    enabled: revealed === 3 && applied < 3,
    staleTime: Infinity,
    retry: 20,
    retryDelay: 2000,
  });
  const mutations: (Mutation & { fired: boolean; announced?: boolean })[] = offsets.map((at, k) => {
    if (k < applied) {
      const kind = MUTATION_KINDS[Number(match.mutationKinds[k])] as MutationKind;
      const symbol = ASSET_ORDER[Number(match.mutationAssets[k])];
      return { at, kind, symbol, label: MUTATION_LABEL(kind, symbol, freezeSeconds), fired: true };
    }
    const a = announcedAll?.[k];
    // decrypted and due: shown as fired at its time, the chain counts it from there even if its
    // transaction lands a block later
    if (a) return { ...a, at, label: MUTATION_LABEL(a.kind, a.symbol, freezeSeconds), fired: now >= startAt + at, announced: true };
    return { at, kind: "DOUBLE", symbol: "?", label: "Encrypted mutation", fired: false };
  });
  const firedCount = mutations.filter((m) => m.fired).length;
  const next = firedCount < 3 ? mutations[firedCount] : null;
  const frozenAsset = Number(match.frozenAsset);
  const frozen = frozenAsset !== NO_ASSET && now < Number(match.frozenUntil) ? ASSET_ORDER[frozenAsset] : undefined;
  const doubled = ASSET_ORDER.filter((_, i) => Number(match.multipliers[i]) > 1);
  // A rebalance is open from the green light and must land before the bell; leave room for the
  // encryption + a Sepolia block (measured: mined about one block, 12 s, after it is signed).
  const REBALANCE_GUARD = 12;
  const nextMutationAt = applied < 3 ? startAt + offsets[applied] : Infinity;
  const onGrid = now < startAt;
  const pendingMutation = onGrid;
  const mutationResolving = applied < 3 && now >= nextMutationAt;
  const windowLeft = Math.max(0, left - REBALANCE_GUARD);

  // ---------------------------------------------------------------- my basket (decrypted)
  // the basket locked in this tab (passed down, or saved by the draft) until the chain's copy is
  // decrypted: the match can turn Live before the draft hands its basket over
  const localBasket = () => {
    if (basket.length) return basket;
    try {
      return JSON.parse(sessionStorage.getItem(`darwin-arena:basket:${matchId}`) ?? "[]") as BasketLeg[];
    } catch {
      return [];
    }
  };
  const [myWeights, setMyWeights] = useState<number[]>(() => toWeights(localBasket()));
  useEffect(() => {
    setMyWeights((w) => (w.some((x) => x > 0) ? w : toWeights(localBasket())));
  }, [basket]); // eslint-disable-line react-hooks/exhaustive-deps
  // handles last decrypted, and the rebalance count they reflect: a rebalance always writes new
  // ciphertexts, so the same handles after a new rebalance mean a lagging RPC node, read again
  const seenWeights = useRef<{ key: string; rebalances: number } | null>(null);
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 8 && !cancelled; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 2500));
        const handles = await weightHandles(matchId, address);
        // a lagging RPC node can still answer with the pre-lock (zero) handles: they decrypt to an
        // empty basket, which must not replace the one locked in this tab
        if (handles.every((h) => ZERO_HANDLE.test(h))) continue;
        const key = handles.join(",");
        const seen = seenWeights.current;
        if (seen && seen.key === key && myRebalances > seen.rebalances) continue;
        const values = await decrypt(handles.map((h) => ({ handle: h, contract: ADDRESSES.DarwinArena })));
        if (cancelled || !values.some((v) => v > 0n)) continue;
        seenWeights.current = { key, rebalances: myRebalances };
        setMyWeights(values.map(Number));
        return;
      }
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [address, matchId, applied, myRebalances, decrypt]);
  const myBasket = useMemo(() => toLegs(myWeights), [myWeights]);

  // ---------------------------------------------------------------- my score
  // On-chain checkpoint (decrypted) + the current segment estimated from live prices, exactly the
  // contract's formula: sum(weight x multiplier x return), frozen asset excluded.
  const checkpointScore = checkpointState.score;
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    (async () => {
      // the handles must come from a node that has the checkpoint: read with the match, in one call
      for (let attempt = 0; attempt < 8 && !cancelled; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 2000));
        const { match: m, pos, neg } = await scoreAt(matchId, address).catch(() => ({ match: null, pos: "", neg: "" }));
        if (!m || m.lastRoundId < match.lastRoundId) continue; // lagging node: read again
        if (ZERO_HANDLE.test(pos) && ZERO_HANDLE.test(neg)) continue;
        const [p, n] = await decrypt([
          { handle: pos, contract: ADDRESSES.DarwinArena },
          { handle: neg, contract: ADDRESSES.DarwinArena },
        ]);
        if (!cancelled) setCheckpointState({ score: Number(p - n) / SCORE_PERCENT_DIVISOR, round: m.lastRoundId });
        return;
      }
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [address, matchId, match.lastRoundId, decrypt]);

  // At the bell the settlement scores up to the last oracle round before it, not the market at the
  // bell: from then on the segment is measured on that round, so the podium's number is the one
  // the verdict will publish (the live market can have moved since that round).
  const { data: bellRound } = useQuery({
    queryKey: ["bell-round", matchId.toString()],
    queryFn: async () => {
      await new Promise((r) => setTimeout(r, 1500)); // the bell's block is mined on every node
      const id = await roundAtOrBefore(BigInt(endAt));
      const [, prices] = await getRound(id);
      return { id, prices: Object.fromEntries(ASSET_ORDER.map((s, i) => [s, Number(prices[i]) / 10 ** PRICE_DECIMALS])) as Record<string, number> };
    },
    enabled: endAt > 0 && now >= endAt,
    staleTime: Infinity,
    retry: 4,
    retryDelay: 1500,
  });
  const segment = useMemo(() => {
    if (!checkpoint || now < startAt) return 0;
    if (bellRound) {
      if (bellRound.id <= checkpointId) return 0;
      return ASSET_ORDER.reduce((acc, s, i) => {
        if (s === frozen) return acc;
        const r = bellRound.prices[s] / checkpoint.prices[s] - 1;
        return Number.isFinite(r) ? acc + ((myWeights[i] * Number(match.multipliers[i])) / 20) * r * 100 : acc;
      }, 0);
    }
    if (!live) return 0;
    return ASSET_ORDER.reduce((acc, s, i) => {
      if (s === frozen) return acc;
      const r = marketRatio(checkpointMarket, s) - 1;
      return acc + ((myWeights[i] * Number(match.multipliers[i])) / 20) * r * 100;
    }, 0);
  }, [live, pyth, checkpoint, checkpointId, bellRound, checkpointMarket, myWeights, match.multipliers, frozen, now < startAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const my = left > 0 ? checkpointScore + segment : checkpointScore + segment;

  // % move of every asset since the duel started (public market data)
  const moves = useMemo<Record<string, number>>(() => {
    if (!live || !start) return {};
    return Object.fromEntries(
      ASSET_ORDER.map((s) => {
        // oracle move up to the checkpoint, then the market's move since (not while frozen)
        const sinceCheckpoint = s === frozen ? 1 : marketRatio(checkpointMarket, s);
        const oracleMove = checkpoint ? checkpoint.prices[s] / start.prices[s] : 1;
        return [s, (oracleMove * sinceCheckpoint - 1) * 100];
      }),
    );
  }, [live, pyth, start, checkpoint, frozen, checkpointMarket]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- leader beacon (public)
  const [lead, setLead] = useState<Lead>(null);
  useEffect(() => {
    if (applied === 0) return;
    let cancelled = false;
    (async () => {
      const h = await leadHandle(matchId);
      const { values } = await publicDecrypt([h]);
      const code = Number(values[0]);
      const mine = side === 0 ? 1 : 2;
      if (!cancelled) setLead(code === 0 ? "even" : code === mine ? "me" : "rival");
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [applied, matchId, side]);

  // ---------------------------------------------------------------- chart history + feed
  // kept per match in sessionStorage, so a reload mid-duel keeps the curve drawn so far
  const historyKey = `darwin-arena:history:${matchId}`;
  const [history, setHistory] = useState<{ t: number; my: number; opp: number }[]>(() => {
    try {
      const saved = typeof window !== "undefined" ? sessionStorage.getItem(historyKey) : null;
      if (saved) return (JSON.parse(saved) as { t: number; my: number }[]).map((p) => ({ ...p, opp: NaN }));
    } catch {}
    return [{ t: 0, my: 0, opp: NaN }];
  });
  useEffect(() => {
    sessionStorage.setItem(historyKey, JSON.stringify(history.map(({ t, my }) => ({ t, my }))));
  }, [history, historyKey]);
  useEffect(() => {
    setHistory((h) => (h[h.length - 1].t >= elapsed ? h : [...h, { t: elapsed, my, opp: NaN }]));
  }, [elapsed, my]);

  // when each rebalance was first seen (the feed must not follow the clock)
  const rebalanceSeen = useRef<{ me: number[]; rival: number[] }>({ me: [], rival: [] });
  while (rebalanceSeen.current.me.length < myRebalances) rebalanceSeen.current.me.push(elapsed);
  while (rebalanceSeen.current.rival.length < rivalRebalances) rebalanceSeen.current.rival.push(elapsed);

  const feed: FeedItem[] = useMemo(() => {
    const items: FeedItem[] = [{ t: 0, text: "Duel started: both baskets are encrypted on chain", tone: "info" }];
    mutations.forEach((m) => m.fired && items.push({ t: m.at, text: m.label, tone: "mutation" }));
    rebalanceSeen.current.me.forEach((t, i) =>
      items.push({ t, text: `You rebalanced (${i + 1}/${MAX_REBALANCES}), new weights encrypted`, tone: "me" }),
    );
    rebalanceSeen.current.rival.forEach((t) =>
      items.push({ t, text: `${rival.name} rebalanced: you cannot see what changed`, tone: "info" }),
    );
    if (lead) items.push({ t: mutations[applied - 1]?.at ?? 0, text: lead === "me" ? "Beacon: you lead" : lead === "rival" ? `Beacon: ${rival.name} leads` : "Beacon: dead even", tone: "info" });
    if (announcedAll)
      items.push({
        t: 0,
        text: `Pit board, all three mutations decrypted: ${mutations.map((m) => `${m.label} at ${fmtClock(m.at)}`).join(", ")}`,
        tone: "mutation",
      });
    if (next?.announced && left > 0)
      items.push({
        t: 0,
        text: mutationResolving ? `${next.label}: firing on chain…` : `Announced for ${fmtClock(next.at)}: ${next.label}`,
        tone: "mutation",
      });
    else if (mutationResolving && left > 0)
      items.push({ t: offsets[applied], text: `Mutation ${applied + 1}/3 is due: decrypting it on chain…`, tone: "mutation" });
    if (left === 0) items.push({ t: duration, text: "Bell! Encrypted comparison and payout on chain…", tone: "info" });
    return items.sort((a, b) => b.t - a.t);
  }, [mutations, myRebalances, rivalRebalances, lead, left, duration, elapsed, rival.name, applied, mutationResolving, announcedAll]); // eslint-disable-line react-hooks/exhaustive-deps

  // Toasts: when a mutation is announced (with its countdown), then when it fires
  const [toast, setToast] = useState<{ mutation: Mutation; title: string } | null>(null);
  const seen = useRef(firedCount);
  const seenAnnounce = useRef<number>(-1);
  useEffect(() => {
    if (firedCount > seen.current) {
      setToast({ mutation: mutations[firedCount - 1], title: "Mutation fired" });
      seen.current = firedCount;
      const t = setTimeout(() => setToast(null), 4500);
      return () => clearTimeout(t);
    }
    if (announcedAll && firedCount < 3 && seenAnnounce.current < firedCount) {
      seenAnnounce.current = firedCount;
      setToast({ mutation: mutations[firedCount], title: `Incoming at ${fmtClock(offsets[firedCount])}` });
      const t = setTimeout(() => setToast(null), 6000);
      return () => clearTimeout(t);
    }
  }, [firedCount, announcedAll]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- end of duel
  const ended = useRef(false);
  useEffect(() => {
    // at the bell: the result screen takes over (with this score) while the chain settles
    // (a few seconds after the bell at most, so the score handed over is measured on the bell's round)
    if (!ended.current && (Number(match.status) >= MatchStatus.Settled || (left === 0 && (bellRound || now >= endAt + 6)))) {
      ended.current = true;
      onEnd({ myScore: my, oppScore: NaN, myBasket });
    }
  }, [match.status, left, my, myBasket, onEnd, bellRound, now, endAt]);

  // ---------------------------------------------------------------- rebalance
  const [editing, setEditing] = useState(false);
  const [rebalancing, setRebalancing] = useState<string | null>(null);
  const [rebalanceError, setRebalanceError] = useState<string | null>(null);
  // A rebalance prepared while a mutation resolves is queued and sent as soon as it lands.
  const [queued, setQueued] = useState<BasketLeg[] | null>(null);
  // a rebalance bounced by a due mutation waits until that mutation has landed (resending at once
  // bounced again and again, re-encrypting each time: ~30 s of "Encrypting…" in match 24)
  const [queuedBehind, setQueuedBehind] = useState<number | null>(null);
  const appliedRef = useRef(applied);
  appliedRef.current = applied;
  const canEdit = myRebalances < MAX_REBALANCES && windowLeft > 0 && !rebalancing && !queued;
  const sendRebalance = async (legs: BasketLeg[]) => {
    if (!address) return;
    setRebalanceError(null);
    setRebalancing("Encrypting your new weights…");
    try {
      await rebalanceTx(matchId, address, toWeights(legs));
      setMyWeights(toWeights(legs)); // mined: show it now, the chain's copy is decrypted next
    } catch (e) {
      // signed too late: the mutation became due first. Keep the basket and send it right after.
      if (/MutationPending/.test(String((e as Error).message ?? "")) || friendlyError(e) === "A mutation is resolving on chain, try again in a few seconds") {
        setQueuedBehind(appliedRef.current);
        setQueued(legs);
        return;
      }
      setRebalanceError(friendlyError(e));
    } finally {
      setRebalancing(null);
    }
  };
  const confirmRebalance = (legs: BasketLeg[]) => {
    setEditing(false);
    if (pendingMutation) setQueued(legs);
    else void sendRebalance(legs);
  };
  useEffect(() => {
    if (!queued || pendingMutation || rebalancing) return;
    if (left === 0) return setQueued(null);
    if (queuedBehind !== null && applied <= queuedBehind) return;
    const legs = queued;
    setQueued(null);
    setQueuedBehind(null);
    void sendRebalance(legs);
  }, [queued, queuedBehind, applied, pendingMutation, rebalancing, left]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    me,
    rival,
    now,
    timing,
    oracleStatus,
    startAt,
    duration,
    elapsed,
    left,
    offsets,
    applied,
    myRebalances,
    mutations,
    next,
    frozen,
    doubled,
    pendingMutation,
    windowLeft,
    myBasket,
    my,
    moves,
    lead,
    history,
    feed,
    toast,
    editing,
    setEditing,
    rebalancing,
    rebalanceError,
    queued,
    canEdit,
    confirmRebalance,
  };
}

/* ================= Shared pieces ================= */

export function ScoreChart({
  history,
  elapsed,
  duration,
  mutations,
}: {
  history: { t: number; my: number; opp: number }[];
  elapsed: number;
  duration: number;
  mutations: (Mutation & { fired: boolean; announced?: boolean })[];
}) {
  const DUEL_SECONDS = duration || 60;
  const MUTATIONS = mutations;
  const W = 1000;
  const H = 220;
  const PAD = 8;
  const vals = history.flatMap((p) => [p.my, p.opp]).filter((v) => Number.isFinite(v));
  // zoom on the actual moves: a short duel often stays within a tenth of a percent
  const ext = Math.max(0.05, ...vals.map(Math.abs)) * 1.25;
  const x = (t: number) => (t / DUEL_SECONDS) * W;
  const y = (v: number) => H / 2 - (v / ext) * (H / 2 - PAD);
  const path = (k: "my" | "opp") => history.filter((p) => Number.isFinite(p[k])).map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p[k]).toFixed(1)}`).join(" ");
  const area = (k: "my" | "opp") => `${path(k)} L${x(history[history.length - 1].t)} ${H / 2} L0 ${H / 2} Z`;
  const last = history[history.length - 1];

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-56 w-full">
        <defs>
          {[["me", ME_COLOR], ["opp", OPP_COLOR]].map(([id, c]) => (
            <linearGradient key={id} id={`area-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={c} stopOpacity="0.28" />
              <stop offset="0.5" stopColor={c} stopOpacity="0" />
              <stop offset="1" stopColor={c} stopOpacity="0.28" />
            </linearGradient>
          ))}
        </defs>
        {/* grille */}
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={W * f} x2={W * f} y1="0" y2={H} stroke="rgba(255,255,255,0.05)" />
        ))}
        <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="rgba(255,255,255,0.25)" strokeDasharray="6 6" />
        {/* mutations sur la frise */}
        {MUTATIONS.map((m) => {
          const art = MUTATION_ART[m.kind];
          const done = m.fired || m.announced;
          return (
            <line
              key={m.at}
              x1={x(m.at)}
              x2={x(m.at)}
              y1="0"
              y2={H}
              stroke={done ? art.color : "rgba(255,255,255,0.18)"}
              strokeDasharray="4 5"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
        {history.some((p) => Number.isFinite(p.opp)) && <path d={area("opp")} fill="url(#area-opp)" />}
        <path d={area("my")} fill="url(#area-me)" />
        {history.some((p) => Number.isFinite(p.opp)) && (
          <path d={path("opp")} fill="none" stroke={OPP_COLOR} strokeWidth="2.5" vectorEffect="non-scaling-stroke" style={{ filter: `drop-shadow(0 0 4px ${OPP_COLOR})` }} />
        )}
        <path d={path("my")} fill="none" stroke={ME_COLOR} strokeWidth="2.5" vectorEffect="non-scaling-stroke" style={{ filter: `drop-shadow(0 0 4px ${ME_COLOR})` }} />
        {/* curseur du temps */}
        <line x1={x(elapsed)} x2={x(elapsed)} y1="0" y2={H} stroke="rgba(255,255,255,0.35)" vectorEffect="non-scaling-stroke" />
      </svg>

      {/* points de tête (en HTML pour rester ronds malgré l'étirement du SVG) */}
      {(["my"] as const).map((k) => (
        <span
          key={k}
          className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#0b0716]"
          style={{
            left: `${(last.t / DUEL_SECONDS) * 100}%`,
            top: `${(y(last[k]) / H) * 100}%`,
            background: k === "my" ? ME_COLOR : OPP_COLOR,
            boxShadow: `0 0 10px ${k === "my" ? ME_COLOR : OPP_COLOR}`,
          }}
        />
      ))}

      {/* icônes des mutations : masquées tant qu'elles ne sont pas tombées */}
      {MUTATIONS.map((m) => {
        const art = MUTATION_ART[m.kind];
        const done = m.fired || m.announced;
        const Icon = art.icon;
        return (
          <div
            key={m.at}
            className="absolute -top-1 grid h-7 w-7 -translate-x-1/2 place-items-center rounded-lg border bg-[#0b0716] font-display text-xs font-bold"
            style={{
              left: `${(m.at / DUEL_SECONDS) * 100}%`,
              borderColor: done ? art.color : "rgba(255,255,255,0.2)",
              color: done ? art.color : "rgba(255,255,255,0.4)",
              boxShadow: m.fired ? `0 0 12px ${art.color}88` : undefined,
              opacity: m.announced ? 0.85 : 1,
            }}
            title={m.fired ? m.label : m.announced ? `Announced: ${m.label}` : "Hidden mutation"}
          >
            {done ? <Icon className="h-4 w-4" /> : "?"}
          </div>
        );
      })}

      <div className="mt-1 flex justify-between font-mono text-[11px] text-white/35">
        <span>0:00</span>
        <span>{fmtClock(DUEL_SECONDS / 2)}</span>
        <span>{fmtClock(DUEL_SECONDS)}</span>
      </div>
    </div>
  );
}

export function MutationToast({ mutation, title }: { mutation: Mutation; title: string }) {
  const art = MUTATION_ART[mutation.kind];
  const Icon = art.icon;
  return (
    <div className="arena-toast pointer-events-none fixed bottom-6 right-6 z-40 w-80">
      <div
        className="relative overflow-hidden rounded-2xl border bg-[#0b0716]/95 p-4 backdrop-blur-xl"
        style={{ borderColor: art.color, boxShadow: `0 0 40px -8px ${art.color}` }}
      >
        <div className="flex items-center gap-3">
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl" style={{ background: `${art.color}22`, color: art.color }}>
            <Icon className="h-7 w-7" />
          </div>
          <div>
            <div className="font-display text-[10px] font-bold uppercase tracking-[0.3em]" style={{ color: art.color }}>
              {title}
            </div>
            <div className="font-display text-lg font-bold leading-tight">{mutation.label}</div>
          </div>
        </div>
        {/* durée d'affichage */}
        <div className="arena-toast-bar absolute inset-x-0 bottom-0 h-0.5" style={{ background: art.color }} />
      </div>
    </div>
  );
}

export function RebalanceSheet({
  basket,
  frozen,
  onCancel,
  onConfirm,
}: {
  basket: BasketLeg[];
  frozen?: string;
  onCancel: () => void;
  onConfirm: (b: BasketLeg[]) => void;
}) {
  const [legs, setLegs] = useState(basket);
  const total = legs.reduce((s, l) => s + l.weight, 0);
  const nudge = (symbol: string, d: number) =>
    setLegs((ls) => ls.map((x) => (x.symbol === symbol ? { ...x, weight: Math.max(5, Math.min(100, x.weight + d)) } : x)));
  return (
    <div className="fixed inset-0 z-50 grid place-items-end bg-black/50 backdrop-blur-sm md:place-items-center" onClick={onCancel}>
      <div
        className="arena-pop w-full max-w-md rounded-t-3xl border border-white/10 bg-[#120a24] p-6 md:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="font-display text-xl font-bold uppercase tracking-wider">Rebalance</h3>
          <span className={`font-display font-bold ${total === 100 ? "text-[#3dff8a]" : "text-[#ffc861]"}`}>{total}% of 100%</span>
        </div>
        {legs.map((l) => {
          const locked = frozen === l.symbol;
          return (
            <div key={l.symbol} className="mb-2.5 flex items-center gap-3 rounded-xl bg-white/5 px-3 py-2">
              <TokenCoin symbol={l.symbol} size={32} glow={false} />
              <span className="flex-1 font-display font-bold">{l.symbol}</span>
              {locked ? (
                <span className="flex items-center gap-1 font-display text-xs font-bold uppercase text-[#7fe9ff]">
                  <GiPadlock className="h-3.5 w-3.5" /> Frozen
                </span>
              ) : (
                <>
                  <button onClick={() => nudge(l.symbol, -5)} className="h-8 w-8 rounded-lg bg-white/10 font-bold hover:bg-white/20">
                    −
                  </button>
                  <span className="w-12 text-center font-display text-lg font-bold" style={{ color: TOKENS[l.symbol]?.accent }}>
                    {l.weight}%
                  </span>
                  <button onClick={() => nudge(l.symbol, 5)} className="h-8 w-8 rounded-lg bg-white/10 font-bold hover:bg-white/20">
                    +
                  </button>
                </>
              )}
            </div>
          );
        })}
        <div className="mt-4 flex gap-3">
          <button onClick={onCancel} className="rounded-2xl border border-white/15 px-5 font-display font-bold uppercase">
            Cancel
          </button>
          <button
            disabled={total !== 100}
            onClick={() => onConfirm(legs)}
            className="flex-1 rounded-2xl bg-gradient-to-r from-[#ffc861] to-[#ff8a3d] py-3 font-display font-bold uppercase tracking-wider text-[#1a0c02] disabled:opacity-40"
          >
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

/** Under the clock: the next mutation, encrypted until it is announced, then with its countdown. */
export function NextMutation({ next, inSeconds }: { next: Mutation & { announced?: boolean }; inSeconds: number }) {
  if (!next.announced) {
    return (
      <span className="flex items-center gap-1.5 font-display text-xs font-bold uppercase tracking-widest text-white/50">
        <GiPadlock className="h-3.5 w-3.5" /> Next mutation {inSeconds > 0 ? `in ${fmtClock(inSeconds)}` : "firing…"}
      </span>
    );
  }
  const art = MUTATION_ART[next.kind];
  const Icon = art.icon;
  return (
    <span
      className="arena-pop flex items-center gap-1.5 rounded-full border px-3 py-0.5 font-display text-xs font-bold uppercase tracking-wider"
      style={{ borderColor: `${art.color}88`, color: art.color, background: `${art.color}14`, boxShadow: `0 0 18px -6px ${art.color}` }}
    >
      <Icon className="h-4 w-4" /> {next.label} {inSeconds > 0 ? `in ${fmtClock(inSeconds)}` : "firing"}
    </span>
  );
}
