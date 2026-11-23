"use client";

// Dashboard data from the chain: profile counters and match history shaped as the front's types.
import { useMemo } from "react";
import type { Match, Stats } from "../types";
import type { OnChainMatch, OnChainProfile } from "./arena";
import { MatchStatus, OUTCOME, SCORE_PERCENT_DIVISOR, TABLE_STAKES, scorePercent } from "./config";
import { shortAddress, useHistory, useOnChainProfile } from "./hooks";

export function toStats(p?: OnChainProfile | null): Stats {
  const played = Number(p?.played ?? 0);
  const wins = Number(p?.wins ?? 0);
  const losses = Number(p?.losses ?? 0);
  return {
    wins,
    losses,
    survived: Number(p?.mutationsSurvived ?? 0),
    extinct: losses,
    winrate: played ? Math.round((wins / played) * 100) : 0,
    streak: Number(p?.streak ?? 0),
    avgReturn: played ? Number(p?.totalScore ?? 0) / played / SCORE_PERCENT_DIVISOR : 0,
    bestBasket: played ? Number(p?.bestScore ?? 0) / SCORE_PERCENT_DIVISOR : 0,
  };
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export function toMatch(id: bigint, m: OnChainMatch, player: string): Match | null {
  if (Number(m.status) !== MatchStatus.Finalized) return null;
  const side = m.players[0].toLowerCase() === player.toLowerCase() ? 0 : 1;
  const code = Number(m.outcome);
  const won = code === (side === 0 ? OUTCOME.AWins : OUTCOME.BWins);
  const lost = code === (side === 0 ? OUTCOME.BWins : OUTCOME.AWins);
  const d = new Date(Number(m.createdAt) * 1000);
  return {
    id: id.toString(),
    result: won ? "VICTORY" : lost ? "DEFEAT" : "DRAW",
    myScore: scorePercent(m.finalScores[side]),
    oppScore: scorePercent(m.finalScores[1 - side]),
    stake: TABLE_STAKES[m.table],
    date: `${d.getDate()} ${MONTHS[d.getMonth()]}`,
    opponent: shortAddress(m.players[1 - side]),
    basket: [], // baskets stay encrypted; the owner decrypts on demand
  };
}

/** Stats + finalized matches of a player, and the address of their last opponent. */
export function usePlayerRecord(address?: string) {
  const { data: profile } = useOnChainProfile(address);
  const { data: history } = useHistory(address);
  return useMemo(() => {
    const matches = (history ?? [])
      .map(({ id, match }) => (address ? toMatch(id, match, address) : null))
      .filter((m): m is Match => m !== null);
    const last = (history ?? []).find(({ match }) => Number(match.status) === MatchStatus.Finalized);
    const lastOpponent = last && address ? (last.match.players[0].toLowerCase() === address.toLowerCase() ? last.match.players[1] : last.match.players[0]) : undefined;
    return { profile, stats: toStats(profile), matches, lastOpponent };
  }, [profile, history, address]);
}
