// Rank ladder from on-chain points (+20 per win, -16 per loss, floored at 0):
// every tier spans 150 points split into three divisions (III, II, I) of 50 points;
// Darwinian (single division) starts at 1050.
import { TIERS } from "./mock";
import type { Division, Rank } from "./types";

export const POINTS_PER_DIVISION = 50;
export const POINTS_PER_TIER = 150;
export const DARWINIAN_AT = POINTS_PER_TIER * (TIERS.length - 1);

export function rankFromPoints(points: number): Rank {
  if (points >= DARWINIAN_AT) return { tier: "Darwinian", division: null, points };
  const tier = TIERS[Math.floor(points / POINTS_PER_TIER)];
  const division = (["III", "II", "I"] as const)[Math.floor((points % POINTS_PER_TIER) / POINTS_PER_DIVISION)] as Division;
  return { tier, division, points };
}

/** Points window of the current division, for the progression bar. */
export function divisionWindow(points: number): { from: number; to: number } {
  if (points >= DARWINIAN_AT) return { from: DARWINIAN_AT, to: DARWINIAN_AT + POINTS_PER_TIER };
  const from = Math.floor(points / POINTS_PER_DIVISION) * POINTS_PER_DIVISION;
  return { from, to: from + POINTS_PER_DIVISION };
}
