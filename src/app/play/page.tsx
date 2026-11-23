"use client";

// The game flow: Lobby -> Draft -> Duel -> Result, driven by the on-chain match status.
// A reload resumes the player's match in progress.
import { useCallback, useEffect, useState } from "react";
import { Draft } from "@/components/play/Draft";
import { Duel, type DuelOutcome } from "@/components/play/Duel";
import { Lobby } from "@/components/play/Lobby";
import { Result } from "@/components/play/Result";
import { MatchStatus } from "@/lib/chain/config";
import { useActiveMatchId, useArenaTiming, useMatch } from "@/lib/chain/hooks";
import { useAutopilot } from "@/lib/chain/autopilot";
import { STAKES } from "@/lib/mock";
import type { BasketLeg } from "@/lib/types";
import { TradingFloorBackground } from "@/components/brand/TradingFloorBackground";

type Step = "lobby" | "draft" | "duel" | "result";
const STEPS: Step[] = ["lobby", "draft", "duel", "result"];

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

  // Resume a match in progress after a reload
  useEffect(() => {
    if (matchId === null && active.data) {
      setMatchId(active.data);
      setIntroDone(true);
      const saved = sessionStorage.getItem(`darwin-arena:basket:${active.data}`);
      if (saved) setBasket(JSON.parse(saved));
    }
  }, [active.data, matchId]);

  const status = match ? Number(match.status) : MatchStatus.None;
  const step: Step =
    !match || status === MatchStatus.Open || status === MatchStatus.Cancelled || status === MatchStatus.None
      ? "lobby"
      : status === MatchStatus.Drafting
        ? introDone
          ? "draft"
          : "lobby"
        : status === MatchStatus.Live && !outcome
          ? "duel"
          : status === MatchStatus.Live
            ? "result"
            : "result";

  const reset = useCallback(() => {
    setMatchId(null);
    setIntroDone(false);
    setBasket([]);
    setOutcome(null);
    active.refetch();
  }, [active]);

  const stake = match ? STAKES[match.table] : 5;

  return (
    <div>
      <TradingFloorBackground dim={0.5} />
      <ol className="mb-6 flex gap-2 text-xs font-black uppercase">
        {STEPS.map((s) => (
          <li key={s} className={`rounded-lg px-3 py-1 ${s === step ? "bg-amber-500 text-black" : "bg-neutral-800 text-neutral-400"}`}>
            {s}
          </li>
        ))}
        {autopilot && <li className="ml-auto truncate rounded-lg bg-[#2de2ff]/10 px-3 py-1 normal-case text-[#2de2ff]">{autopilot}</li>}
        {matchId && <li className={`${autopilot ? "" : "ml-auto "}rounded-lg bg-neutral-800 px-3 py-1 text-neutral-400`}>Match #{matchId.toString()}</li>}
      </ol>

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
        <Duel matchId={matchId} match={match} basket={basket} stake={stake} onEnd={setOutcome} />
      )}
      {step === "result" && match && matchId && (
        <Result matchId={matchId} match={match} outcome={outcome} stake={stake} onRematch={reset} />
      )}
    </div>
  );
}
