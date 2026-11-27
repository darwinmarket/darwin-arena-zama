"use client";

// The game flow: Lobby -> Draft -> Race -> Podium, driven by the on-chain match status.
// A reload resumes the player's match in progress.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { GiSteeringWheel } from "react-icons/gi";
import { Draft } from "@/components/play/Draft";
import { type DuelOutcome } from "@/components/play/Duel";
import { RaceDuel } from "@/components/race/RaceDuel";
import { Lobby } from "@/components/play/Lobby";
import { Result } from "@/components/play/Result";
import { MatchStatus } from "@/lib/chain/config";
import { useActiveMatchId, useArenaTiming, useMatch } from "@/lib/chain/hooks";
import { useAutopilot } from "@/lib/chain/autopilot";
import { STAKES } from "@/lib/mock";
import type { BasketLeg } from "@/lib/types";
import { StreetBackground } from "@/components/brand/StreetBackground";
import { TradingFloorBackground } from "@/components/brand/TradingFloorBackground";

type Step = "lobby" | "draft" | "duel" | "result";
const STEPS: Step[] = ["lobby", "draft", "duel", "result"];
const LABEL: Record<Step, string> = { lobby: "Pick a table", draft: "Build your basket", duel: "Race", result: "Podium" };

export default function PlayPage() {
  const [matchId, setMatchId] = useState<bigint | null>(null);
  const [introDone, setIntroDone] = useState(false); // the 3-2-1 countdown after matchmaking
  const [basket, setBasket] = useState<BasketLeg[]>([]);
  const [outcome, setOutcome] = useState<DuelOutcome | null>(null);
  const active = useActiveMatchId();
  const { data: match } = useMatch(matchId);
  const { data: timing } = useArenaTiming();
  // keeper duties nobody did in time + the practice bot's seat, from this browser
  const autopilot = useAutopilot(matchId, match, timing);

  // Resume a match in progress after a reload. Not the match just left with "Race again": the
  // cached answer (or a lagging node) still names it, which sent the player back to its podium.
  const left = useRef(new Set<bigint>());
  useEffect(() => {
    if (matchId === null && active.data && !left.current.has(active.data)) {
      setMatchId(active.data);
      setIntroDone(true);
      const saved = sessionStorage.getItem(`darwin-arena:basket:${active.data}`);
      if (saved) setBasket(JSON.parse(saved));
    }
  }, [active.data, matchId]);

  const status = match ? Number(match.status) : MatchStatus.None;
  // the 3-2-1 after matchmaking only plays once: a draft already under way stays on the draft even
  // if this page lost its state (a remount sent a live draft back to the lobby in a test)
  const draftStarted = !!match && status === MatchStatus.Drafting && Date.now() / 1000 > Number(match.draftDeadline) - (timing?.draft ?? 90) + 4;
  const introSeen = introDone || draftStarted;
  const step: Step =
    !match || status === MatchStatus.Open || status === MatchStatus.Cancelled || status === MatchStatus.None
      ? "lobby"
      : status === MatchStatus.Drafting
        ? introSeen
          ? "draft"
          : "lobby"
        : status === MatchStatus.Live && !outcome
          ? "duel"
          : status === MatchStatus.Live
            ? "result"
            : "result";

  const reset = useCallback(() => {
    if (matchId !== null) left.current.add(matchId);
    setMatchId(null);
    setIntroDone(false);
    setBasket([]);
    setOutcome(null);
    active.refetch();
  }, [active, matchId]);

  const stake = match ? STAKES[match.table] : 5;

  return (
    <div>
      {/* Trading floor for the lobby and the draft; the race and the podium happen in the street */}
      {step === "lobby" || step === "draft" ? <TradingFloorBackground dim={0.5} /> : step === "result" ? <StreetBackground dim={0.6} /> : null}
      {/* Race steps, keeper status and the way back to the dashboard */}
      <div className="mb-6 flex flex-wrap items-center gap-2">
        {STEPS.map((s, i) => {
          const on = s === step;
          const done = STEPS.indexOf(step) > i;
          return (
            <span
              key={s}
              className={`-skew-x-12 rounded-md border px-4 py-1.5 font-display text-xs font-bold uppercase italic tracking-wider ${
                on
                  ? "border-transparent bg-gradient-to-r from-[#2de2ff] to-[#ff3fb4] text-[#0b0716] shadow-[0_0_20px_-6px_#ff3fb4]"
                  : done
                    ? "border-white/20 bg-white/10 text-white/80"
                    : "border-white/10 bg-black/40 text-white/40"
              }`}
            >
              <span className="block skew-x-12">{LABEL[s]}</span>
            </span>
          );
        })}
        <span className="ml-auto flex min-w-0 items-center gap-2">
          {autopilot && (
            <span className="truncate rounded-md border border-[#2de2ff]/30 bg-[#2de2ff]/10 px-3 py-1.5 font-display text-xs font-semibold tracking-wide text-[#2de2ff]">{autopilot}</span>
          )}
          {matchId && (
            <span className="whitespace-nowrap rounded-md border border-white/10 bg-black/40 px-3 py-1.5 font-display text-xs font-bold uppercase tracking-wider text-white/50">
              Race #{matchId.toString()}
            </span>
          )}
          <Link
            href="/menu"
            className="flex -skew-x-12 items-center gap-2 rounded-md border border-white/15 bg-[#120a24]/80 px-4 py-1.5 font-display text-xs font-bold uppercase italic tracking-wider backdrop-blur transition hover:border-[#2de2ff]/60 hover:bg-white/10"
          >
            <span className="flex skew-x-12 items-center gap-2">
              <GiSteeringWheel className="h-4 w-4 text-[#2de2ff]" /> Dashboard
            </span>
          </Link>
        </span>
      </div>

      {step === "lobby" && (
        <Lobby
          matchId={matchId}
          match={match}
          onJoined={(id) => setMatchId(id)}
          onMatched={() => setIntroDone(true)}
          onCancelled={reset}
        />
      )}
      {step === "draft" && match && matchId && <Draft matchId={matchId} match={match} onLocked={setBasket} initial={basket} />}
      {step === "duel" && match && matchId && (
        <RaceDuel matchId={matchId} match={match} basket={basket} stake={stake} onEnd={setOutcome} autopilot={autopilot} />
      )}
      {step === "result" && match && matchId && (
        <Result matchId={matchId} match={match} outcome={outcome} stake={stake} onRematch={reset} />
      )}
    </div>
  );
}
