"use client";

// Step 4: SURVIVED / EXTINCT. At the bell the contract compares the encrypted scores and pays
// the pot with encrypted transfers in the same transaction; then the outcome and final scores are
// publicly decrypted by the KMS and verified on chain (finalize), which updates the ranks.
// The baskets are never revealed: yours is decrypted locally, the rival's stays a ciphertext.
import Link from "next/link";
import { useEffect, useState } from "react";
import { PlayerCard } from "@/components/PlayerCard";
import { Panel, pct } from "@/components/ui";
import {
  HAS_MINTER,
  finalize as finalizeTx,
  friendlyError,
  isBasketMinted,
  mintBasket,
  settle as settleTx,
  weightHandles,
  type OnChainMatch,
} from "@/lib/chain/arena";
import { ADDRESSES, MatchStatus, OUTCOME, addressUrl, scorePercent } from "@/lib/chain/config";
import { toPlayer, useArenaTiming, useDecrypt, useNow, useOnChainProfile, useWallet } from "@/lib/chain/hooks";
import { ASSET_ORDER } from "@/lib/chain/config";
import type { BasketLeg } from "@/lib/types";
import { POINTS } from "@/lib/mock";
import { useProfile } from "@/lib/store";
import type { DuelOutcome } from "./Duel";

export function Result({
  matchId,
  match,
  outcome: local,
  stake,
  onRematch,
}: {
  matchId: bigint;
  match: OnChainMatch;
  outcome: DuelOutcome | null;
  stake: number;
  onRematch: () => void;
}) {
  const { me } = useProfile();
  const { address } = useWallet();
  const now = useNow();
  const { data: timing } = useArenaTiming();
  const side = match.players[0] === address ? 0 : 1;
  const rivalAddress = match.players[1 - side];
  const { data: rivalProfile } = useOnChainProfile(rivalAddress);
  const rival = toPlayer(rivalAddress, rivalProfile);
  const status = Number(match.status);
  const finalized = status === MatchStatus.Finalized;
  const code = Number(match.outcome);
  const void_ = finalized && code === OUTCOME.Void;
  const draw = finalized && code === OUTCOME.Draw;
  const won = finalized && code === (side === 0 ? OUTCOME.AWins : OUTCOME.BWins);
  const myScore = finalized ? scorePercent(match.finalScores[side]) : (local?.myScore ?? 0);
  const oppScore = finalized ? scorePercent(match.finalScores[1 - side]) : NaN;
  // Your final basket (after swaps / rebalances), decrypted locally. The rival's stays encrypted.
  const decrypt = useDecrypt();
  const [myBasket, setMyBasket] = useState<BasketLeg[]>(local?.myBasket ?? []);
  useEffect(() => {
    if (!address) return;
    weightHandles(matchId, address)
      .then((hs) => decrypt(hs.map((h) => ({ handle: h, contract: ADDRESSES.DarwinArena }))))
      .then((w) => setMyBasket(ASSET_ORDER.map((symbol, i) => ({ symbol, weight: Number(w[i]) * 5 })).filter((l) => l.weight > 0)))
      .catch(() => {});
  }, [address, matchId, decrypt]);
  const outcome = { myScore, oppScore, myBasket };
  const prize = (stake * 2 * 0.95).toFixed(2);
  const tone = !finalized ? "#ffc861" : won ? "#3dff8a" : draw || void_ ? "#ffc861" : "#ff3b5c";

  // Anyone can push the last steps if the keeper is slow: settle, then finalize with the KMS proof.
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const overdue =
    (status === MatchStatus.Live && now > Number(match.endAt) + 45 && (Number(match.mutationsApplied) === 3 || now > Number(match.endAt) + (timing?.grace ?? 180))) ||
    status === MatchStatus.Settled;
  const [settledAt, setSettledAt] = useState<number | null>(null);
  useEffect(() => {
    if (status === MatchStatus.Settled && settledAt === null) setSettledAt(now);
  }, [status, settledAt, now]);
  const canNudge = overdue && (status === MatchStatus.Live || (settledAt !== null && now - settledAt > 30));
  const nudge = async () => {
    setError(null);
    try {
      if (status === MatchStatus.Live) {
        setBusy("Settling: encrypted comparison + encrypted payouts…");
        await settleTx(matchId);
      } else {
        setBusy("Public decryption by the KMS, then on-chain proof check…");
        await finalizeTx(matchId);
      }
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <div
        className="relative overflow-hidden rounded-3xl border border-white/10 bg-[#120a24]/90 px-6 py-10 text-center backdrop-blur-xl"
        style={{ boxShadow: `0 0 80px -30px ${tone}` }}
      >
        <div className="pointer-events-none absolute inset-x-8 top-0 h-px" style={{ background: `linear-gradient(90deg, transparent, ${tone}, transparent)` }} />
        {!finalized ? (
          <>
            <div className="font-display text-5xl font-bold uppercase italic tracking-wide text-[#ffc861] [text-shadow:0_0_30px_#ffc86166]">
              {status === MatchStatus.Settled ? "Decrypting the verdict" : "The bell rang"}
            </div>
            {local && (
            <div className="mt-4 font-display text-xl text-white/80">
              Your score <span className="font-bold text-white">{pct(outcome.myScore)}</span> <span className="text-white/40">vs</span>{" "}
              <span className="text-white/50">encrypted</span>
            </div>
            )}
            <div className="mx-auto mt-4 h-1.5 w-56 overflow-hidden rounded-full bg-white/10">
              <div className="arena-indeterminate h-full w-1/3 rounded-full bg-[#ffc861]" />
            </div>
            <p className="mx-auto mt-3 max-w-xl text-sm text-white/50">
              {status === MatchStatus.Settled
                ? "The winner was chosen by an encrypted comparison and the pot already moved as encrypted transfers. The KMS is now publicly decrypting the outcome; the proof is checked on chain."
                : "Waiting for the settlement transaction: final checkpoint at the last oracle round before the bell, encrypted comparison, encrypted payouts."}
            </p>
            {canNudge && (
              <button onClick={nudge} disabled={busy !== null} className="mt-4 rounded-2xl bg-gradient-to-r from-[#ffc861] to-[#ff8a3d] px-5 py-2 font-display font-bold uppercase tracking-wider text-[#1a0c02] disabled:opacity-50">
                {busy ?? (status === MatchStatus.Live ? "Settle now" : "Finalize now")}
              </button>
            )}
            {error && <p className="mt-2 text-sm text-[#ff3b5c]">{error}</p>}
          </>
        ) : (
          <>
            <div className="arena-pop font-display text-7xl font-bold uppercase italic tracking-wide md:text-8xl" style={{ color: tone, textShadow: `0 0 40px ${tone}88` }}>
              {void_ ? "Void" : draw ? "Draw" : won ? "Survived" : "Extinct"}
            </div>
            <div className="mt-4 flex items-center justify-center gap-6 font-display">
              <ScoreBlock label="You" value={outcome.myScore} />
              <span className="text-lg text-white/40">vs</span>
              <ScoreBlock label={rival.name} value={outcome.oppScore} />
            </div>
            <div className="mt-3 text-white/60">
              {void_ ? (
                "A seat was not funded: everyone got back exactly what they paid"
              ) : draw ? (
                "Stake refunded"
              ) : (
                <span className="flex justify-center gap-4">
                  <span className="font-bold" style={{ color: tone }}>{won ? `+${prize}` : `-${stake}`} cUSDC</span>
                  <span className="text-white/40">encrypted transfer</span>
                  <span className="font-bold text-white/80">{won ? `+${POINTS.win}` : POINTS.loss} RP</span>
                </span>
              )}
            </div>
            {match.forfeit && <div className="mt-1 text-xs text-white/40">Decided by forfeit: a basket was missing at the end of the draft.</div>}
          </>
        )}
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <Panel title="Actions">
          <div className="grid grid-cols-2 gap-3">
            {won && !match.forfeit && HAS_MINTER && <MintBasket matchId={matchId} />}
            <Verify matchId={matchId} />
            <Action label="Share on X" onClick={() => shareOnX(won, outcome.myScore)} />
            {/* this browser finishes the match (settle + finalize): leaving before would stall it */}
            <Action label={finalized ? "Rematch" : "Verdict in a few seconds…"} primary disabled={!finalized} onClick={onRematch} />
            <Link href="/menu" className="col-span-2 rounded-2xl border border-white/15 bg-white/5 py-3 text-center font-display font-bold uppercase tracking-wider transition hover:bg-white/10">
              Back to dashboard
            </Link>
          </div>
        </Panel>

        {/* Aperçu de la carte de partage */}
        <Panel title="Share card">
          <div className="aspect-[16/9] rounded-2xl border border-white/10 bg-[#0b0716] p-4" style={{ boxShadow: `inset 0 0 60px -30px ${tone}` }}>
            <div className="mb-2 font-display text-xs font-bold uppercase tracking-widest text-white/50">Darwin Arena · on Zama</div>
            <PlayerCard player={me} />
            <div className="mt-3 flex items-end justify-between">
              <div>
                <div className="font-display text-3xl font-bold" style={{ color: finalized ? tone : undefined }}>
                  {finalized || local ? pct(outcome.myScore) : "…"}
                </div>
                <div className="text-xs text-white/50">
                  {!finalized ? "Verdict pending" : void_ ? "Void" : draw ? "Draw" : won ? "Survived" : "Extinct"} vs {rival.name}
                </div>
              </div>
              <div className="text-right text-xs text-white/60">
                <div className="flex flex-wrap justify-end gap-1.5">
                  {outcome.myBasket.map((l) => (
                    <span key={l.symbol} className="rounded-md bg-white/10 px-1.5 py-0.5">
                      {l.symbol} {l.weight}%
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}

/**
 * "Mint this basket": the winner receives the six Zama confidential tokens in the proportions of
 * their final basket. Amounts are computed with FHE from the encrypted weights: minting reveals
 * nothing about the basket.
 */
function MintBasket({ matchId }: { matchId: bigint }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | string>("idle");
  useEffect(() => {
    isBasketMinted(matchId).then((m) => m && setState("done")).catch(() => {});
  }, [matchId]);
  const run = async () => {
    setState("busy");
    try {
      await mintBasket(matchId);
      setState("done");
    } catch (e) {
      setState(friendlyError(e));
    }
  };
  return (
    <button
      onClick={run}
      disabled={state === "busy" || state === "done"}
      className="col-span-2 rounded-2xl bg-gradient-to-r from-[#ffc861] to-[#ff8a3d] py-3 font-display font-bold uppercase tracking-wider text-[#1a0c02] disabled:opacity-60"
      title="Receive cWETH, cWBTC, cZAMA, cXAUt, cPENDLE and ctGBP in your basket's proportions, as encrypted transfers"
    >
      {state === "idle"
        ? "Mint this basket (confidential tokens)"
        : state === "busy"
          ? "Minting with encrypted amounts…"
          : state === "done"
            ? "Basket minted to your wallet"
            : state}
    </button>
  );
}

function shareOnX(won: boolean, score: number) {
  const text = `${won ? "Survived" : "Went extinct in"} a confidential basket duel on Darwin Arena (${pct(score)}). Baskets encrypted with @zama_fhe FHE, nobody saw my weights.`;
  window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(text)}`, "_blank");
}

/** Verification: every step is a public transaction on the arena contract. */
function Verify({ matchId }: { matchId: bigint }) {
  const url = addressUrl(ADDRESSES.DarwinArena);
  return url ? (
    <a href={`${url}#events`} target="_blank" rel="noreferrer" className="rounded-2xl border border-white/15 bg-white/5 py-3 text-center font-display font-bold uppercase tracking-wider transition hover:bg-white/10" title={`Match #${matchId}: MutationApplied, MatchSettled and MatchFinalized events carry the KMS-verified values`}>
      Verify on Etherscan
    </a>
  ) : (
    <span className="rounded-2xl border border-white/10 bg-white/5 py-3 text-center font-display font-bold uppercase text-white/40">Local chain</span>
  );
}

function Action({ label, primary, disabled, onClick }: { label: string; primary?: boolean; disabled?: boolean; onClick?: () => void }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`rounded-2xl py-3 font-display font-bold uppercase tracking-wider transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60 ${
        primary
          ? "bg-gradient-to-r from-[#ff3fb4] via-[#ff6a3d] to-[#ffc861] text-[#1a0612] shadow-[0_10px_30px_-10px_#ff3fb4]"
          : "border border-white/15 bg-white/5 hover:bg-white/10"
      }`}
    >
      {label}
    </button>
  );
}

function ScoreBlock({ label, value }: { label: string; value: number }) {
  return (
    <div className="text-center">
      <div className="text-3xl font-bold tabular-nums" style={{ color: value >= 0 ? "#3dff8a" : "#ff3b5c" }}>
        {pct(value)}
      </div>
      <div className="max-w-[10rem] truncate text-xs uppercase tracking-widest text-white/50">{label}</div>
    </div>
  );
}
