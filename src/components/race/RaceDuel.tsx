"use client";

// The live duel as a race down Wall Street (replaces the old chart screen).
// Everything comes from the match on chain (useLiveDuel): your score is decrypted locally, the
// rival's stays encrypted, so the gap between the cars follows the public "who leads" beacon
// decrypted at each mutation. Mutations are announced ahead (decrypted for both players at once),
// then fire at their time. The race lasts what the contract says (endAt - startAt).
import { useCallback, useEffect, useRef, useState } from "react";
import { GiPadlock, GiRadarSweep, GiScales } from "react-icons/gi";
import { Corners, GLASS } from "@/components/game/Hud";
import { GameTimer, fmtClock } from "@/components/game/GameTimer";
import { TokenCoin } from "@/components/game/TokenCoin";
import {
  MUTATION_ART,
  MutationToast,
  NextMutation,
  RebalanceSheet,
  ScoreChart,
  useLiveDuel,
  type DuelOutcome,
  type Lead,
} from "@/components/play/Duel";
import {
  BasketStrip,
  BeaconPill,
  CarTag,
  Driver,
  FinishFlash,
  ME,
  MutationBanner,
  OPP,
  RaceTrack,
  StartLights,
  type RaceMutation,
} from "@/components/race/RaceHud";
import {
  RaceScene,
  type RacePhase,
  type RaceState,
} from "@/components/race/RaceScene";
import { pctFine } from "@/components/ui";
import type { OnChainMatch } from "@/lib/chain/arena";
import { ASSET_ORDER } from "@/lib/chain/config";
import { MAX_REBALANCES } from "@/lib/mock";
import type { BasketLeg } from "@/lib/types";

/** The beacon only says who leads: the cars show a fixed gap, never the margin. */
const BEACON_GAP = 0.04;
const beaconDiff = (lead: Lead) =>
  lead === "me" ? BEACON_GAP : lead === "rival" ? -BEACON_GAP : 0;

export function RaceDuel({
  matchId,
  match,
  basket,
  stake,
  onEnd,
  autopilot,
}: {
  matchId: bigint;
  match: OnChainMatch;
  basket: BasketLeg[];
  stake: number;
  onEnd: (o: DuelOutcome) => void;
  autopilot?: string | null;
}) {
  // At the bell the hook hands over the outcome: freeze it, let the cars cross the line, then
  // the podium takes over.
  const outcome = useRef<DuelOutcome | null>(null);
  const [phase, setPhase] = useState<RacePhase>("intro");
  const onBell = useCallback((o: DuelOutcome) => {
    if (outcome.current) return;
    outcome.current = o;
    setPhase("done");
  }, []);
  const d = useLiveDuel({ matchId, match, basket, onEnd: onBell });
  const {
    me,
    rival,
    startAt,
    duration,
    elapsed,
    left,
    lead,
    mutations,
    next,
    now,
  } = d;
  // the rival's score is encrypted: until a beacon, the race reads your live score against a flat
  // rival (your car pulls ahead or drops back as your basket moves); after a beacon, the leader is
  // known and the gap keeps your live magnitude
  const diff = lead
    ? Math.sign(beaconDiff(lead)) * Math.max(Math.abs(d.my), BEACON_GAP / 2)
    : d.my;

  const [count, setCount] = useState(3);
  const state = useRef<RaceState>({
    phase: "intro",
    t: 0,
    total: duration || 60,
    diff: 0,
    flash: null,
  });
  const [banner, setBanner] = useState<RaceMutation | null>(null);
  const [telemetry, setTelemetry] = useState(false);

  useEffect(() => {
    state.current.phase = phase;
  }, [phase]);
  useEffect(() => {
    state.current.diff = diff;
    state.current.total = duration || 60;
  }, [diff, duration]);

  // Entrance: the 3 2 1 only plays if the race really just started
  useEffect(() => {
    if (phase === "intro") {
      const id = setTimeout(() => setPhase("grid"), 1400);
      return () => clearTimeout(id);
    }
    if (phase === "grid") {
      if (!startAt) return;
      // the chain starts the clock after a starting grid: wait on it, then 3 2 1 lands on the green light
      const toGo = startAt - Date.now() / 1000;
      const fresh = toGo > -4;
      const id = setTimeout(
        () => setPhase(fresh ? "countdown" : "race"),
        fresh ? Math.max(1300, (toGo - 3) * 1000) : 1300,
      );
      return () => clearTimeout(id);
    }
    if (phase === "countdown") {
      if (count === 0) {
        const id = setTimeout(() => setPhase("race"), 600);
        return () => clearTimeout(id);
      }
      const id = setTimeout(() => setCount((c) => c - 1), 800);
      return () => clearTimeout(id);
    }
    if (phase === "done") {
      const id = setTimeout(
        () => outcome.current && onEnd(outcome.current),
        2600,
      );
      return () => clearTimeout(id);
    }
  }, [phase, count, startAt, onEnd]);

  // Smooth clock for the scene, set on the on-chain start time
  useEffect(() => {
    let raf = 0;
    const total = duration || 60;
    const loop = () => {
      state.current.t = startAt
        ? Math.max(0, Math.min(total, Date.now() / 1000 - startAt))
        : 0;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [startAt, duration]);

  // A mutation fires: flash + banner. An announcement stays a toast with its countdown.
  useEffect(() => {
    if (!d.toast) return;
    if (d.toast.title !== "Mutation fired") return;
    const m: RaceMutation = {
      at: d.toast.mutation.at,
      kind: d.toast.mutation.kind,
      label: d.toast.mutation.label,
      drawn: true,
    };
    setBanner(m);
    state.current.flash = {
      color: MUTATION_ART[m.kind].color,
      at: performance.now(),
    };
    const id = setTimeout(() => setBanner((b) => (b === m ? null : b)), 3200);
    return () => clearTimeout(id);
  }, [d.toast]);

  const track: RaceMutation[] = mutations.map((m) => ({
    at: m.at,
    kind: m.kind,
    label: m.label,
    drawn: m.fired,
    announced: m.announced,
  }));
  const racing = phase === "race";
  const over = phase === "done" || left === 0;
  const rebalancesLeft = MAX_REBALANCES - d.myRebalances;
  const hint = d.queued
    ? d.pendingMutation
      ? "Queued: sent at the green light"
      : "Queued: sent as soon as the mutation lands"
    : rebalancesLeft <= 0
      ? "No rebalance left: ride it out"
      : racing && d.windowLeft <= 0
        ? "Rebalances are closed: ride it out to the bell"
        : d.pendingMutation
          ? "On the grid: prepare now, sent at the green light"
          : next?.announced
            ? `${next.label} in ${fmtClock(Math.max(0, startAt + next.at - now))}: move before it fires`
            : `Window open ${fmtClock(d.windowLeft)}`;

  return (
    <div className="fixed inset-0 z-20 overflow-hidden">
      <RaceScene
        state={state}
        meColor={ME}
        oppColor={OPP}
        meLabel={
          <CarTag
            name={me.name}
            score={d.my}
            color={ME}
            lead={lead === "me"}
            you
          />
        }
        oppLabel={
          <CarTag
            name={rival.name}
            score={null}
            color={OPP}
            lead={lead === "rival"}
          />
        }
      />

      {/* ===== Top: both drivers, the clock, the beacon and the next mutation ===== */}
      <div
        className={`absolute inset-x-0 top-20 flex items-start justify-center gap-4 px-4 transition-all duration-700 sm:px-6 md:justify-between ${phase === "intro" ? "-translate-y-6 opacity-0" : ""}`}
      >
        <div className="hidden min-w-0 md:block">
          <Driver player={me} score={d.my} color={ME} lead={lead === "me"} />
        </div>
        <div className="flex flex-col items-center gap-2">
          <GameTimer
            left={left}
            total={duration}
            label={left > 0 ? "Finish in" : "Settling on chain"}
          />
          <BeaconPill lead={lead} />
          {next && left > 0 && (
            <NextMutation
              next={next}
              inSeconds={Math.max(0, startAt + next.at - now)}
            />
          )}
          <span className="rounded-full border border-[#ffc861]/40 bg-black/50 px-3 py-0.5 font-display text-[10px] font-bold uppercase tracking-widest text-[#ffc861] backdrop-blur">
            Pot {(stake * 2 * 0.95).toFixed(2)} cUSDC
          </span>
        </div>
        <div className="hidden min-w-0 md:block">
          <Driver
            player={rival}
            score={null}
            color={OPP}
            lead={lead === "rival"}
            mirrored
          />
        </div>
      </div>

      {banner && <MutationBanner m={banner} kicker="Mutation fired on chain" />}
      {phase === "countdown" && <StartLights count={count} />}
      {phase === "grid" && startAt > now && (
        <GridBoard toGo={startAt - now} mutations={mutations} />
      )}

      {/* ===== Bottom: progress, baskets, rebalance ===== */}
      <div
        className={`absolute inset-x-0 bottom-0 px-4 pb-5 transition-all duration-700 sm:px-6 ${phase === "intro" || phase === "grid" ? "translate-y-8 opacity-0" : ""}`}
      >
        <RaceTrack
          t={Math.floor(elapsed)}
          total={duration || 60}
          diff={diff}
          mutations={track}
        />
        <div className="mx-auto mt-2 flex max-w-3xl flex-wrap items-center justify-center gap-x-4 gap-y-1 text-center font-display text-[11px] font-semibold tracking-wide">
          {d.feed[0] && (
            <span className="truncate text-white/70">{d.feed[0].text}</span>
          )}
          {autopilot && (
            <span className="truncate text-[#2de2ff]">{autopilot}</span>
          )}
          {d.rebalanceError && (
            <span className="text-[#ff3b5c]">{d.rebalanceError}</span>
          )}
        </div>
        <div className="mt-3 grid items-end gap-3 md:grid-cols-[1fr_auto_1fr]">
          <BasketStrip
            title="Your basket (decrypted locally)"
            basket={d.myBasket}
            moves={d.moves}
            color={ME}
            frozen={d.frozen}
            doubled={d.doubled}
          />
          <div className="flex flex-col items-center gap-2">
            <button
              disabled={!racing || !d.canEdit || over}
              onClick={() => d.setEditing(true)}
              className={`${GLASS} group flex flex-col items-center gap-1 rounded-2xl px-6 py-3 transition hover:border-[#ffc861]/60 disabled:opacity-40`}
              title={hint}
            >
              <Corners color="#ffc861" />
              <span className="flex items-center gap-2 font-display text-base font-bold uppercase tracking-wider text-[#ffc861]">
                <GiScales className="h-5 w-5" />{" "}
                {d.rebalancing
                  ? "Encrypting…"
                  : d.queued
                    ? "Queued…"
                    : d.pendingMutation
                      ? "Prepare"
                      : "Rebalance"}
              </span>
              <span className="flex gap-1.5">
                {Array.from({ length: MAX_REBALANCES }, (_, i) => (
                  <span
                    key={i}
                    className="h-1.5 w-5 rounded-full"
                    style={{
                      background:
                        i < rebalancesLeft
                          ? "#ffc861"
                          : "rgba(255,255,255,0.12)",
                      boxShadow:
                        i < rebalancesLeft ? "0 0 8px #ffc861" : undefined,
                    }}
                  />
                ))}
              </span>
            </button>
            <span className="max-w-[16rem] text-center font-display text-[10px] uppercase tracking-wider text-white/55">
              {hint}
            </span>
            <button
              onClick={() => setTelemetry(true)}
              className="flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/50 px-3 py-1 font-display text-[10px] font-bold uppercase tracking-widest text-white/70 backdrop-blur transition hover:bg-white/10"
            >
              <GiRadarSweep className="h-3.5 w-3.5 text-[#2de2ff]" /> Telemetry
            </button>
          </div>
          <div className="hidden md:block">
            <EncryptedStrip
              name={rival.name}
              moves={d.moves}
              frozen={d.frozen}
              doubled={d.doubled}
            />
          </div>
        </div>
      </div>

      {d.toast && d.toast.title !== "Mutation fired" && (
        <MutationToast mutation={d.toast.mutation} title={d.toast.title} />
      )}

      {d.editing && (
        <RebalanceSheet
          basket={d.myBasket}
          frozen={d.frozen}
          onCancel={() => d.setEditing(false)}
          onConfirm={d.confirmRebalance}
        />
      )}

      {telemetry && (
        <div
          className="fixed inset-0 z-50 grid place-items-end bg-black/50 backdrop-blur-sm md:place-items-center"
          onClick={() => setTelemetry(false)}
        >
          <div
            className={`${GLASS} arena-pop w-full max-w-3xl rounded-t-3xl p-5 md:rounded-3xl`}
            onClick={(e) => e.stopPropagation()}
          >
            <Corners />
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-display text-lg font-bold uppercase italic tracking-wider">
                Telemetry
              </h3>
              <button
                onClick={() => setTelemetry(false)}
                className="grid h-8 w-8 place-items-center rounded-md border border-white/15 font-display font-bold hover:bg-white/10"
              >
                ✕
              </button>
            </div>
            <ScoreChart
              history={d.history}
              elapsed={elapsed}
              duration={duration}
              mutations={mutations}
            />
            {d.oracleStatus && (
              <p
                className="mt-2 text-right font-mono text-[11px] text-white/45"
                title="On-chain scoring only uses oracle rounds; the live score extrapolates with market prices"
              >
                On-chain price round #{d.oracleStatus.id} by{" "}
                <span className="text-white/70">{d.oracleStatus.source}</span>,{" "}
                {Math.max(0, now - d.oracleStatus.timestamp)} s ago
              </p>
            )}
            <ul className="mt-3 max-h-40 space-y-1.5 overflow-auto pr-1">
              {d.feed.map((f, i) => (
                <li
                  key={i}
                  className={`flex items-center gap-3 rounded-lg px-2.5 py-1.5 text-sm ${i === 0 ? "bg-white/5" : ""}`}
                >
                  <span className="font-mono text-xs text-white/40">
                    {fmtClock(f.t)}
                  </span>
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      background:
                        f.tone === "mutation"
                          ? "#ffc861"
                          : f.tone === "me"
                            ? ME
                            : "rgba(255,255,255,0.4)",
                    }}
                  />
                  <span
                    className={
                      f.tone === "mutation"
                        ? "font-semibold text-[#ffc861]"
                        : "text-white/80"
                    }
                  >
                    {f.text}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {phase === "done" && <FinishFlash win={null} />}
    </div>
  );
}

/** The rival's basket: only the public market moves, the weights stay ciphertexts. */
function EncryptedStrip({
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
    <div className={`${GLASS} rounded-2xl px-4 py-3 md:text-right`}>
      <div className="mb-2 flex items-center gap-2 font-display text-[10px] font-bold uppercase tracking-[0.25em] text-white/50 md:flex-row-reverse">
        <span
          className="h-1.5 w-5 rounded-full"
          style={{ background: OPP, boxShadow: `0 0 8px ${OPP}` }}
        />
        {name}
        <GiPadlock
          className="h-3 w-3 text-[#ff3fb4]"
          title="Six encrypted weights: only their owner can decrypt them"
        />
      </div>
      <div className="flex gap-2 md:flex-row-reverse">
        {ASSET_ORDER.map((s) => {
          const mv = moves[s] ?? 0;
          const isF = frozen === s;
          return (
            <div
              key={s}
              className="relative flex flex-1 flex-col items-center rounded-xl border px-1 py-1.5"
              style={{
                borderColor: isF ? "#7fe9ff88" : "rgba(255,255,255,0.06)",
                background: isF ? "rgba(127,233,255,0.1)" : "rgba(15,8,32,0.6)",
              }}
            >
              {doubled.includes(s) && (
                <span className="absolute -top-2 right-0 rounded bg-[#ffc861] px-1 font-display text-[9px] font-bold text-[#1a0c02]">
                  x2
                </span>
              )}
              <TokenCoin symbol={s} size={24} glow={false} />
              <span className="mt-1 font-mono text-[10px] text-white/40">
                ??%
              </span>
              <span
                className={`font-display text-[11px] font-bold tabular-nums ${isF ? "text-[#7fe9ff]" : mv >= 0 ? "text-[#3dff8a]" : "text-[#ff3b5c]"}`}
              >
                {isF ? "ice" : pctFine(mv)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** On the starting grid: the KMS decrypts the three mutations drawn at the join, for both players. */
function GridBoard({
  toGo,
  mutations,
}: {
  toGo: number;
  mutations: {
    at: number;
    label: string;
    announced?: boolean;
    fired: boolean;
  }[];
}) {
  const known = mutations.some((m) => m.announced || m.fired);
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center px-4">
      <div
        className={`${GLASS} arena-pop relative flex max-w-md flex-col items-center gap-3 rounded-2xl px-6 py-5 text-center`}
      >
        <Corners color="#ffc861" />
        <span className="font-display text-xs font-bold uppercase tracking-[0.3em] text-[#ffc861]">
          Starting grid
        </span>
        <span className="font-display text-5xl font-bold italic leading-none">
          {Math.ceil(toGo)}s
        </span>
        <span className="text-sm text-white/60">
          {known
            ? "Pit board decrypted for both drivers:"
            : "Both baskets are locked and encrypted. The Zama KMS is decrypting the three mutations for both drivers…"}
        </span>
        {known && (
          <ul className="space-y-1 font-display text-sm font-semibold">
            {mutations.map((m) => (
              <li key={m.at}>
                <span className="text-[#ffc861]">{fmtClock(m.at)}</span>{" "}
                {m.label}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
