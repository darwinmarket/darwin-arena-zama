// Sepolia blocks land on a fixed 12 s slot grid. A transaction that must execute at or after a
// time `at` (applyMutation, settle) is best sent a few seconds before the first slot at or after
// `at`: the previous slot is already built so it cannot land early, and it is in the mempool in
// time for that slot (sent right at `at`, it often missed it and waited one more block).

export const SLOT_SECONDS = 12;
/** How long before its slot a transaction must be in the mempool to make it. */
export const SLOT_LEAD = 8;

/** First slot time >= `at`, given the timestamp of any block (the grid's phase). */
export function firstSlotAtOrAfter(at: number, anyBlockTs: number): number {
  const d = (((anyBlockTs - at) % SLOT_SECONDS) + SLOT_SECONDS) % SLOT_SECONDS;
  return at + d;
}

/** When to send a transaction that must not execute before `at`. */
export function sendTimeFor(at: number, anyBlockTs: number | null): number {
  if (anyBlockTs === null) return at;
  return Math.max(at - SLOT_SECONDS + SLOT_LEAD + 1, firstSlotAtOrAfter(at, anyBlockTs) - SLOT_LEAD);
}
