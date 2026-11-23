"use client";

// Step 3: the live duel.
// HUD: both players, your live score (decrypted locally), the rival's score stays ENCRYPTED, the
// clock, and a tug-of-war driven by the public "who leads" beacon decrypted at each mutation.
// The chart is your score; mutations appear on the timeline as "?" until they fire on chain.
// Your basket is decrypted from the chain (it changes on SWAP or rebalance); the rival's never is.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { GiChemicalDrop, GiPadlock, GiScales, GiSnowflake1, GiCycle } from "react-icons/gi";
import type { IconType } from "react-icons";
import { Avatar } from "@/components/PlayerCard";
import { GameTimer, TimeDrain, fmtClock } from "@/components/game/GameTimer";
import { RankEmblem } from "@/components/game/emblems";
import { TokenCoin } from "@/components/game/TokenCoin";
import { Panel, pct } from "@/components/ui";
import { leadHandle, mutationHandles, rebalance as rebalanceTx, scoreHandles, weightHandles, type OnChainMatch, friendlyError } from "@/lib/chain/arena";
import { ADDRESSES, ASSET_ORDER, MUTATION_KINDS, MatchStatus, NO_ASSET, SCORE_PERCENT_DIVISOR } from "@/lib/chain/config";
import { publicDecrypt } from "@/lib/chain/fhe";
import {
  toPlayer,
  useArenaTiming,
  useDecrypt,
  useLivePrices,
  useMarketAt,
  useNow,
  useOnChainProfile,
  useOracleStatus,
  useRoundPrices,
  useWallet,
} from "@/lib/chain/hooks";
import { ASSETS, MAX_REBALANCES } from "@/lib/mock";
import { useProfile } from "@/lib/store";
import { TOKENS } from "@/lib/tokens";
import type { BasketLeg, Mutation, MutationKind, Player } from "@/lib/types";
import { toWeights } from "./Draft";

const ME_COLOR = "#2de2ff";
const OPP_COLOR = "#ff3fb4";

const MUTATION_ART: Record<MutationKind, { icon: IconType; color: string; title: string }> = {
  DOUBLE: { icon: GiChemicalDrop, color: "#ffc861", title: "Double weight" },
  FREEZE: { icon: GiSnowflake1, color: "#7fe9ff", title: "Freeze" },
  SWAP: { icon: GiCycle, color: "#c07bff", title: "Swap" },
};

export interface DuelOutcome {
  myScore: number;
  oppScore: number;
  myBasket: BasketLeg[];
}

interface FeedItem {
  t: number;
  text: string;
  tone: "info" | "mutation" | "me";
}

type Lead = "me" | "rival" | "even" | null;

/** Six on-chain weights (units of 5 %) -> legs in percent. */
const toLegs = (w: number[]): BasketLeg[] =>
  ASSET_ORDER.map((symbol, i) => ({ symbol, weight: w[i] * 5 })).filter((l) => l.weight > 0);

const MUTATION_LABEL = (kind: MutationKind, symbol: string, freeze: number) =>
  kind === "DOUBLE" ? `${symbol} weight x2` : kind === "FREEZE" ? `${symbol} frozen for ${freeze}s` : `Players swap their ${symbol} weights`;

export function Duel({
  matchId,
  match,
  basket,
  stake,
  onEnd,
}: {
  matchId: bigint;
  match: OnChainMatch;
  basket: BasketLeg[];
  stake: number;
  onEnd: (o: DuelOutcome) => void;
}) {
  const { me } = useProfile();
  const { address } = useWallet();
  const decrypt = useDecrypt();
  const now = useNow();
  const { data: timing } = useArenaTiming();
  const { data: live } = useLivePrices(3000);
  const { data: start } = useRoundPrices(match.startRoundId);
  const { data: checkpoint } = useRoundPrices(match.lastRoundId);
  const { data: oracleStatus } = useOracleStatus();
  // market prices at the checkpoint and at the start: the live part of the score and the per-asset
  // moves are measured market-to-market (no jump when oracle and market prices differ slightly)
  const { data: checkpointMarket } = useMarketAt(checkpoint?.timestamp);
  // Market return of an asset since a past second; 1 (no move) when the market has no data there
  // (an illiquid pair such as Binance GBPUSDT has no candles): the oracle price then stands still.
  const marketRatio = (at: Record<string, number> | undefined, s: string) => {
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
  const offsets = timing?.offsets ?? [60, 150, 240];
  const freezeSeconds = timing?.freeze ?? 30;
  const applied = Number(match.mutationsApplied);
  const myRebalances = Number(match.rebalances[side]);
  const rivalRebalances = Number(match.rebalances[1 - side]);

  // ---------------------------------------------------------------- mutations
  // Each mutation is encrypted until it is announced (revealLead seconds ahead, to both players at
  // once), then fires at its time.
  const revealed = Number(match.mutationsRevealed);
  const { data: announced } = useQuery({
    queryKey: ["announced", matchId.toString(), applied],
    queryFn: async () => {
      const [kind, asset] = await mutationHandles(matchId, applied);
      const { values } = await publicDecrypt([kind, asset]);
      return { kind: MUTATION_KINDS[Number(values[0])] as MutationKind, symbol: ASSET_ORDER[Number(values[1])] };
    },
    enabled: revealed > applied && applied < 3,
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
    if (k === applied && announced) {
      return { ...announced, at, label: MUTATION_LABEL(announced.kind, announced.symbol, freezeSeconds), fired: false, announced: true };
    }
    return { at, kind: "DOUBLE", symbol: "?", label: "Encrypted mutation", fired: false };
  });
  const next = applied < 3 ? mutations[applied] : null;
  const frozenAsset = Number(match.frozenAsset);
  const frozen = frozenAsset !== NO_ASSET && now < Number(match.frozenUntil) ? ASSET_ORDER[frozenAsset] : undefined;
  const doubled = ASSET_ORDER.filter((_, i) => Number(match.multipliers[i]) > 1);
  // A rebalance must land before the next mutation's scheduled time (the contract rejects it while
  // a due mutation is unapplied); leave room for encryption + a Sepolia block or two.
  // Measured on Sepolia: a rebalance is mined about one block (12 s) after it is signed.
  const REBALANCE_GUARD = 12;
  const nextMutationAt = applied < 3 ? startAt + offsets[applied] : Infinity;
  const pendingMutation = applied < 3 && now >= nextMutationAt - REBALANCE_GUARD;
  const mutationResolving = applied < 3 && now >= nextMutationAt;
  const windowLeft = applied < 3 ? Math.max(0, nextMutationAt - REBALANCE_GUARD - now) : left;

  // ---------------------------------------------------------------- my basket (decrypted)
  const [myWeights, setMyWeights] = useState<number[]>(() => toWeights(basket));
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    (async () => {
      const handles = await weightHandles(matchId, address);
      const values = await decrypt(handles.map((h) => ({ handle: h, contract: ADDRESSES.DarwinArena })));
      if (!cancelled) setMyWeights(values.map(Number));
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [address, matchId, applied, myRebalances, decrypt]);
  const myBasket = useMemo(() => toLegs(myWeights), [myWeights]);

  // ---------------------------------------------------------------- my score
  // On-chain checkpoint (decrypted) + the current segment estimated from live prices, exactly the
  // contract's formula: sum(weight x multiplier x return), frozen asset excluded.
  const [checkpointScore, setCheckpointScore] = useState(0);
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    (async () => {
      const [pos, neg] = await scoreHandles(matchId, address);
      const [p, n] = await decrypt([
        { handle: pos, contract: ADDRESSES.DarwinArena },
        { handle: neg, contract: ADDRESSES.DarwinArena },
      ]);
      if (!cancelled) setCheckpointScore(Number(p - n) / SCORE_PERCENT_DIVISOR);
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [address, matchId, match.lastRoundId, decrypt]);

  const segment = useMemo(() => {
    if (!live || !checkpoint) return 0;
    return ASSET_ORDER.reduce((acc, s, i) => {
      if (s === frozen) return acc;
      const r = marketRatio(checkpointMarket, s) - 1;
      return acc + ((myWeights[i] * Number(match.multipliers[i])) / 20) * r * 100;
    }, 0);
  }, [live, checkpoint, checkpointMarket, myWeights, match.multipliers, frozen]); // eslint-disable-line react-hooks/exhaustive-deps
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
  }, [live, start, checkpoint, frozen, checkpointMarket]); // eslint-disable-line react-hooks/exhaustive-deps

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
    if (next?.announced && left > 0)
      items.push({
        t: Math.max(0, next.at - (timing?.lead ?? 0)),
        text: mutationResolving ? `${next.label}: firing on chain…` : `Announced for ${fmtClock(next.at)}: ${next.label}`,
        tone: "mutation",
      });
    else if (mutationResolving && left > 0)
      items.push({ t: offsets[applied], text: `Mutation ${applied + 1}/3 is due: decrypting it on chain…`, tone: "mutation" });
    if (left === 0) items.push({ t: duration, text: "Bell! Encrypted comparison and payout on chain…", tone: "info" });
    return items.sort((a, b) => b.t - a.t);
  }, [mutations, myRebalances, rivalRebalances, lead, left, duration, elapsed, rival.name, applied, mutationResolving, announced]); // eslint-disable-line react-hooks/exhaustive-deps

  // Toasts: when a mutation is announced (with its countdown), then when it fires
  const [toast, setToast] = useState<{ mutation: Mutation; title: string } | null>(null);
  const seen = useRef(applied);
  const seenAnnounce = useRef<number>(-1);
  useEffect(() => {
    if (applied > seen.current) {
      setToast({ mutation: mutations[applied - 1], title: "Mutation fired" });
      seen.current = applied;
      const t = setTimeout(() => setToast(null), 4500);
      return () => clearTimeout(t);
    }
    if (announced && seenAnnounce.current < applied) {
      seenAnnounce.current = applied;
      setToast({ mutation: mutations[applied], title: `Incoming at ${fmtClock(offsets[applied])}` });
      const t = setTimeout(() => setToast(null), 6000);
      return () => clearTimeout(t);
    }
  }, [applied, announced]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- end of duel
  const ended = useRef(false);
  useEffect(() => {
    // at the bell: the result screen takes over (with this score) while the chain settles
    if (!ended.current && (Number(match.status) >= MatchStatus.Settled || left === 0)) {
      ended.current = true;
      onEnd({ myScore: my, oppScore: NaN, myBasket });
    }
  }, [match.status, left, my, myBasket, onEnd]);

  // ---------------------------------------------------------------- rebalance
  const [editing, setEditing] = useState(false);
  const [rebalancing, setRebalancing] = useState<string | null>(null);
  const [rebalanceError, setRebalanceError] = useState<string | null>(null);
  // A rebalance prepared while a mutation resolves is queued and sent as soon as it lands.
  const [queued, setQueued] = useState<BasketLeg[] | null>(null);
  const canEdit = myRebalances < MAX_REBALANCES && left > 0 && !rebalancing && !queued;
  const sendRebalance = async (legs: BasketLeg[]) => {
    if (!address) return;
    setRebalanceError(null);
    setRebalancing("Encrypting… confirm in your wallet");
    try {
      await rebalanceTx(matchId, address, toWeights(legs));
    } catch (e) {
      // signed too late: the mutation became due first. Keep the basket and send it right after.
      if (/MutationPending/.test(String((e as Error).message ?? "")) || friendlyError(e) === "A mutation is resolving on chain, try again in a few seconds") {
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
    const legs = queued;
    setQueued(null);
    void sendRebalance(legs);
  }, [queued, pendingMutation, rebalancing, left]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-5">
      {/* ================= HUD ================= */}
      <div className="relative overflow-hidden rounded-3xl border border-white/10 bg-[#120a24]/90 p-5 pb-6 backdrop-blur-xl">
        <div className="grid items-center gap-4 md:grid-cols-[1fr_auto_1fr]">
          <Fighter player={me} total={my} color={ME_COLOR} leading={lead === "me"} />
          <div className="flex flex-col items-center gap-2">
            <GameTimer left={left} total={duration} label={left > 0 ? "Duel ends in" : "Settling on chain"} />
            <span className="rounded-full border border-[#ffc861]/40 bg-[#ffc861]/10 px-3 py-0.5 font-display text-xs font-bold uppercase tracking-widest text-[#ffc861]">
              Pot {(stake * 2 * 0.95).toFixed(2)} cUSDC
            </span>
            {next && left > 0 && <NextMutation next={next} inSeconds={Math.max(0, startAt + next.at - now)} />}
          </div>
          <Fighter player={rival} total={null} color={OPP_COLOR} leading={lead === "rival"} mirrored />
        </div>
        <TugOfWar lead={lead} />
        <TimeDrain left={left} total={duration} />
      </div>

      {/* ================= Chart ================= */}
      <Panel
        title="Live score"
        right={
          <div className="flex items-center gap-4 font-display text-xs font-bold uppercase tracking-wider">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-4 rounded-full" style={{ background: ME_COLOR }} /> {me.name}
            </span>
            <span className="flex items-center gap-1.5 text-white/50">
              <GiPadlock className="h-3.5 w-3.5" style={{ color: OPP_COLOR }} /> {rival.name}: encrypted
            </span>
          </div>
        }
      >
        <ScoreChart history={history} elapsed={elapsed} duration={duration} mutations={mutations} />
        {oracleStatus && (
          <p className="mt-2 text-right font-mono text-[11px] text-white/45" title="On-chain scoring only uses oracle rounds; the chart extrapolates with live market prices">
            On-chain price round #{oracleStatus.id} by <span className="text-white/70">{oracleStatus.source}</span>,{" "}
            {Math.max(0, now - oracleStatus.timestamp)} s ago
          </p>
        )}
      </Panel>

      {/* ================= Baskets ================= */}
      <div className="grid gap-5 md:grid-cols-2">
        <BasketBoard title="Your basket (decrypted locally)" basket={myBasket} moves={moves} color={ME_COLOR} frozen={frozen} doubled={doubled} />
        <EncryptedBasket name={rival.name} moves={moves} frozen={frozen} doubled={doubled} />
      </div>

      {/* ================= Actions + feed ================= */}
      <div className="grid gap-5 md:grid-cols-[1fr_1.4fr]">
        <Panel
          title="Rebalance"
          right={
            <div className="flex gap-1.5">
              {Array.from({ length: MAX_REBALANCES }, (_, i) => (
                <span
                  key={i}
                  className="h-2.5 w-6 rounded-full"
                  style={{
                    background: i < MAX_REBALANCES - myRebalances ? "#ffc861" : "rgba(255,255,255,0.1)",
                    boxShadow: i < MAX_REBALANCES - myRebalances ? "0 0 8px #ffc861" : undefined,
                  }}
                />
              ))}
            </div>
          }
        >
          <p className="mb-4 text-sm text-white/55">
            {queued
              ? `Queued: your new basket is sent the moment mutation ${applied + 1} lands.`
              : myRebalances >= MAX_REBALANCES
                ? "No rebalance left: ride it out."
                : pendingMutation
                  ? "A mutation is firing on chain. Prepare your rebalance now: it is sent as soon as it lands."
                  : next?.announced
                    ? `Announced: ${next.label} in ${fmtClock(Math.max(0, startAt + next.at - now))}. ${MAX_REBALANCES - myRebalances} left, window open for ${fmtClock(windowLeft)}: move before it fires.`
                  : `${MAX_REBALANCES - myRebalances} left. Window open for ${fmtClock(windowLeft)}. Your rival only sees that you moved, never what.`}
          </p>
          {rebalanceError && <p className="mb-3 text-sm text-[#ff3b5c]">{rebalanceError}</p>}
          <button
            disabled={!canEdit}
            onClick={() => setEditing(true)}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#ffc861] to-[#ff8a3d] py-3.5 font-display text-lg font-bold uppercase tracking-wider text-[#1a0c02] shadow-[0_10px_30px_-10px_#ffc861] transition hover:brightness-110 disabled:from-white/10 disabled:to-white/10 disabled:text-white/40 disabled:shadow-none"
          >
            <GiScales className="h-5 w-5" /> {rebalancing ?? (queued ? "Queued…" : pendingMutation ? "Prepare a rebalance" : "Rebalance")}
          </button>
        </Panel>

        <Panel title="Arena feed">
          <ul className="max-h-36 space-y-1.5 overflow-auto pr-1">
            {feed.map((f, i) => (
              <li key={i} className={`flex items-center gap-3 rounded-lg px-2.5 py-1.5 text-sm ${i === 0 ? "bg-white/5" : ""}`}>
                <span className="font-mono text-xs text-white/40">{fmtClock(f.t)}</span>
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ background: f.tone === "mutation" ? "#ffc861" : f.tone === "me" ? ME_COLOR : "rgba(255,255,255,0.4)" }}
                />
                <span className={f.tone === "mutation" ? "font-semibold text-[#ffc861]" : "text-white/80"}>{f.text}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      {toast && <MutationToast mutation={toast.mutation} title={toast.title} />}

      {editing && <RebalanceSheet basket={myBasket} frozen={frozen} onCancel={() => setEditing(false)} onConfirm={confirmRebalance} />}
    </div>
  );
}

/* ================= Sous-composants ================= */

function Fighter({
  player,
  total,
  color,
  leading,
  mirrored,
}: {
  player: Player;
  total: number | null; // null = encrypted
  color: string;
  leading: boolean;
  mirrored?: boolean;
}) {
  const up = (total ?? 0) >= 0;
  return (
    <div className={`flex items-center gap-4 ${mirrored ? "flex-row-reverse text-right" : ""}`}>
      <div className="relative">
        <Avatar player={player} size={64} />
        <div className={`absolute -bottom-2 ${mirrored ? "-left-2" : "-right-2"}`}>
          <RankEmblem tier={player.rank.tier} division={player.rank.division} size={30} />
        </div>
      </div>
      <div className="min-w-0">
        <div className={`flex items-center gap-2 ${mirrored ? "flex-row-reverse" : ""}`}>
          <span className="truncate font-display text-lg font-bold">{player.name}</span>
          {leading && (
            <span
              className="rounded-md px-1.5 py-0.5 font-display text-[10px] font-bold uppercase tracking-widest text-[#0b0716]"
              style={{ background: color }}
            >
              Leading
            </span>
          )}
        </div>
        {total === null ? (
          <div
            className={`flex items-center gap-2 font-display text-3xl font-bold uppercase leading-none tracking-wider text-white/70 ${mirrored ? "flex-row-reverse" : ""}`}
            title="Encrypted on chain: nobody can read it until the final reveal"
          >
            <GiPadlock className="h-8 w-8" style={{ color, filter: `drop-shadow(0 0 8px ${color})` }} /> Encrypted
          </div>
        ) : (
          <div
            className="font-display text-5xl font-bold tabular-nums leading-none transition-colors"
            style={{ color: up ? "#3dff8a" : "#ff3b5c", textShadow: `0 0 24px ${up ? "#3dff8a" : "#ff3b5c"}55` }}
          >
            {pct(total)}
          </div>
        )}
      </div>
    </div>
  );
}

/** Tug of war driven by the public leader beacon (decrypted at each mutation): no margins leak. */
function TugOfWar({ lead }: { lead: Lead }) {
  const split = lead === "me" ? 68 : lead === "rival" ? 32 : 50;
  const label = lead === "me" ? "YOU LEAD" : lead === "rival" ? "RIVAL LEADS" : lead === "even" ? "EVEN" : "BEACON AT 1ST MUTATION";
  return (
    <div className="mt-5">
      <div className="relative h-3 rounded-full bg-white/5">
        <div
          className="absolute inset-y-0 left-0 rounded-l-full transition-all duration-700"
          style={{ width: `${split}%`, background: `linear-gradient(90deg, ${ME_COLOR}22, ${ME_COLOR})` }}
        />
        <div
          className="absolute inset-y-0 right-0 rounded-r-full transition-all duration-700"
          style={{ width: `${100 - split}%`, background: `linear-gradient(270deg, ${OPP_COLOR}22, ${OPP_COLOR})` }}
        />
        <div
          className="absolute top-1/2 grid h-7 -translate-x-1/2 -translate-y-1/2 place-items-center whitespace-nowrap rounded-full border-2 border-white bg-[#0b0716] px-2 font-display text-[11px] font-bold tabular-nums shadow-[0_0_16px_rgba(255,255,255,0.6)] transition-all duration-700"
          style={{ left: `${split}%` }}
        >
          {label}
        </div>
      </div>
    </div>
  );
}

function ScoreChart({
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
  const DUEL_SECONDS = duration || 300;
  const MUTATIONS = mutations;
  const W = 1000;
  const H = 220;
  const PAD = 8;
  const vals = history.flatMap((p) => [p.my, p.opp]).filter((v) => Number.isFinite(v));
  // zoom on the actual moves: a five-minute duel often stays within a tenth of a percent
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

function BasketBoard({
  title,
  basket,
  moves,
  color,
  frozen,
  doubled,
}: {
  title: string;
  basket: BasketLeg[];
  moves: Record<string, number>;
  color: string;
  frozen?: string;
  doubled: string[];
}) {
  const maxContrib = Math.max(0.3, ...basket.map((l) => Math.abs((l.weight / 100) * (moves[l.symbol] ?? 0))));
  return (
    <Panel title={title} className="!pb-4" right={<span className="h-2 w-8 rounded-full" style={{ background: color, boxShadow: `0 0 10px ${color}` }} />}>
      <div className="space-y-2">
        {basket.map((l) => {
          const a = ASSETS.find((x) => x.symbol === l.symbol)!;
          const mv = moves[l.symbol] ?? 0;
          const contrib = (l.weight / 100) * mv;
          const up = mv >= 0;
          const isFrozen = frozen === l.symbol;
          const isDoubled = doubled.includes(l.symbol);
          return (
            <div
              key={l.symbol}
              className="grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl border px-3 py-2.5 transition"
              style={{
                borderColor: isFrozen ? "#7fe9ff88" : "rgba(255,255,255,0.06)",
                background: isFrozen ? "linear-gradient(90deg, rgba(127,233,255,0.12), rgba(15,8,32,0.6))" : "rgba(15,8,32,0.6)",
              }}
            >
              <TokenCoin symbol={l.symbol} size={36} />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-display font-bold">{l.symbol}</span>
                  <span className="rounded bg-white/10 px-1.5 font-display text-[11px] font-bold">{l.weight}%</span>
                  {isFrozen && (
                    <span className="flex items-center gap-1 rounded bg-[#7fe9ff]/15 px-1.5 font-display text-[10px] font-bold uppercase text-[#7fe9ff]">
                      <GiSnowflake1 className="h-3 w-3" /> Frozen
                    </span>
                  )}
                  {isDoubled && (
                    <span className="rounded bg-[#ffc861]/15 px-1.5 font-display text-[10px] font-bold uppercase text-[#ffc861]">x2</span>
                  )}
                </div>
                {/* contribution au score */}
                <div className="mt-1.5 h-1 w-full rounded-full bg-white/5">
                  <div
                    className="h-full rounded-full transition-all duration-700"
                    style={{
                      width: `${(Math.abs(contrib) / maxContrib) * 100}%`,
                      background: up ? "#3dff8a" : "#ff3b5c",
                    }}
                    title={`${a.name} adds ${pct(contrib)} to the score`}
                  />
                </div>
              </div>
              <span className={`w-16 text-right font-display text-lg font-bold tabular-nums ${up ? "text-[#3dff8a]" : "text-[#ff3b5c]"}`}>
                {pct(mv)}
              </span>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

/** The rival's basket: only the public market moves are shown, the weights stay ciphertexts. */
function EncryptedBasket({
  name,
  moves,
  frozen,
  doubled,
}: {
  name: string;
  moves: Record<string, number>;
  frozen?: string;
  doubled: string[];
}) {
  return (
    <Panel
      title={`${name}'s basket`}
      className="!pb-4"
      right={<span className="h-2 w-8 rounded-full" style={{ background: OPP_COLOR, boxShadow: `0 0 10px ${OPP_COLOR}` }} />}
    >
      <div className="mb-3 flex items-center gap-2 rounded-xl border border-[#ff3fb4]/30 bg-[#ff3fb4]/5 px-3 py-2 text-xs text-white/70">
        <GiPadlock className="h-4 w-4 shrink-0 text-[#ff3fb4]" />
        Six euint32 weights on chain. Only {name} can decrypt them: you cannot copy or counter this basket.
      </div>
      <div className="grid grid-cols-3 gap-2">
        {ASSET_ORDER.map((s) => {
          const mv = moves[s] ?? 0;
          return (
            <div key={s} className="flex items-center gap-2 rounded-xl border border-white/5 bg-[#0f0820]/60 px-2.5 py-2">
              <TokenCoin symbol={s} size={26} glow={false} />
              <div className="min-w-0">
                <div className="flex items-center gap-1 font-display text-xs font-bold">
                  {s}
                  {frozen === s && <GiSnowflake1 className="h-3 w-3 text-[#7fe9ff]" />}
                  {doubled.includes(s) && <span className="text-[10px] text-[#ffc861]">x2</span>}
                </div>
                <div className="font-mono text-[11px] text-white/40">?? %</div>
              </div>
              <span className={`ml-auto font-display text-xs font-bold ${mv >= 0 ? "text-[#3dff8a]" : "text-[#ff3b5c]"}`}>{pct(mv)}</span>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function MutationToast({ mutation, title }: { mutation: Mutation; title: string }) {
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

function RebalanceSheet({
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
function NextMutation({ next, inSeconds }: { next: Mutation & { announced?: boolean }; inSeconds: number }) {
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
      <Icon className="h-4 w-4" /> {next.label} {inSeconds > 0 ? `in ${fmtClock(inSeconds)}` : "· firing"}
    </span>
  );
}
