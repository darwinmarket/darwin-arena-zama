"use client";

// Step 4, the podium. At the bell the contract compares the encrypted scores and pays the pot with
// encrypted transfers in the same transaction; then the outcome and final scores are publicly
// decrypted by the KMS and verified on chain (finalize), which updates the ranks. Until then the
// podium shows your own score against an encrypted one. The baskets are never revealed: yours is
// decrypted locally, the rival's stays a ciphertext.
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { GiCheckeredFlag, GiLaurelsTrophy, GiPadlock, GiRaceCar, GiSteeringWheel } from "react-icons/gi";
import { Avatar } from "@/components/PlayerCard";
import { RankEmblem } from "@/components/game/emblems";
import { Corners, GLASS } from "@/components/game/Hud";
import { TokenCoin } from "@/components/game/TokenCoin";
import { ME, OPP } from "@/components/race/RaceHud";
import { pct, pctFine } from "@/components/ui";
import {
  HAS_MINTER,
  finalize as finalizeTx,
  friendlyError,
  isBasketMinted,
  mintBasket,
  scoreAt,
  settle as settleTx,
  weightHandles,
  type OnChainMatch,
} from "@/lib/chain/arena";
import { ADDRESSES, MatchStatus, OUTCOME, SCORE_PERCENT_DIVISOR, addressUrl, scorePercent } from "@/lib/chain/config";
import { toPlayer, useArenaTiming, useDecrypt, useNow, useOnChainProfile, useWallet } from "@/lib/chain/hooks";
import { ASSET_ORDER } from "@/lib/chain/config";
import type { BasketLeg, Player } from "@/lib/types";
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
  // Your own final score, exact, as soon as the settlement lands: the settle transaction makes the
  // last checkpoint, so your decrypted score is the one the verdict will publish. Before that the
  // podium shows the race's live estimate, marked as such.
  const decrypt = useDecrypt();
  const [settledScore, setSettledScore] = useState<number | null>(null);
  const settledOnChain = status >= MatchStatus.Settled;
  useEffect(() => {
    if (!address || !settledOnChain || finalized) return;
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 10 && !cancelled; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 2000));
        // read with the match in one call: handles from a node that has the settlement
        const { match: m, pos, neg } = await scoreAt(matchId, address).catch(() => ({ match: null, pos: "", neg: "" }));
        if (!m || Number(m.status) < MatchStatus.Settled) continue;
        const [p, n] = await decrypt([
          { handle: pos, contract: ADDRESSES.DarwinArena },
          { handle: neg, contract: ADDRESSES.DarwinArena },
        ]);
        if (!cancelled) setSettledScore(Number(p - n) / SCORE_PERCENT_DIVISOR);
        return;
      }
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [address, matchId, settledOnChain, finalized, decrypt]);
  const estimate = !finalized && settledScore === null;
  const myScore = finalized ? scorePercent(match.finalScores[side]) : (settledScore ?? local?.myScore ?? 0);
  const oppScore = finalized ? scorePercent(match.finalScores[1 - side]) : NaN;
  // Your final basket (after swaps / rebalances), decrypted locally. The rival's stays encrypted.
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

  const decided = finalized && !void_;
  const gap = Number.isFinite(oppScore) ? Math.abs(myScore - oppScore) : 0;
  const accent = !finalized ? "#ffc861" : void_ || draw ? "#2de2ff" : won ? "#ffc861" : "#ff3b5c";
  const meFirst = !finalized || won || draw || void_;
  const mine = { p: me, s: myScore as number | null, c: ME, you: true, estimate };
  const theirs = { p: rival, s: finalized ? (oppScore as number | null) : null, c: OPP, you: false };
  const first = meFirst ? mine : theirs;
  const second = meFirst ? theirs : mine;
  const chainStatus = finalized
    ? { text: "Verdict decrypted by the KMS and verified on chain", color: "#3dff8a", pulse: false }
    : status === MatchStatus.Settled
      ? { text: "Pot paid in encrypted transfers, decrypting the verdict", color: "#ffc861", pulse: true }
      : { text: "Settling on Sepolia: encrypted comparison and payouts", color: "#2de2ff", pulse: true };

  return (
    <div className="race-podium mx-auto max-w-4xl">
      <section className={`${GLASS} arena-pop relative rounded-3xl px-5 pb-6 pt-8 sm:px-8`}>
        <Corners color={accent} size={14} />
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-3xl">
          <div className="race-carbon absolute inset-0" />
          <div className="race-checker absolute inset-x-0 top-0 h-3 opacity-30" />
          <div className="absolute -top-32 left-1/2 h-64 w-[36rem] -translate-x-1/2 rounded-full blur-3xl" style={{ background: `${accent}33` }} />
        </div>

        {/* Verdict */}
        <div className="relative text-center">
          <div className="flex items-center justify-center gap-2 font-display text-[11px] font-semibold uppercase tracking-[0.35em] text-white/50">
            <GiCheckeredFlag className="h-4 w-4" /> Race #{matchId.toString()} finished
          </div>
          {!finalized ? (
            <>
              <h1 className="mt-2 font-display text-5xl font-bold uppercase italic leading-none text-[#ffc861] [text-shadow:0_0_30px_#ffc86166] sm:text-6xl">
                {status === MatchStatus.Settled ? "Decrypting the verdict" : "The bell rang"}
              </h1>
              <div className="mx-auto mt-4 h-1.5 w-56 overflow-hidden rounded-full bg-white/10">
                <div className="arena-indeterminate h-full w-1/3 rounded-full bg-[#ffc861]" />
              </div>
              <p className="mx-auto mt-3 max-w-xl text-sm text-white/55">
                {status === MatchStatus.Settled
                  ? "The winner was chosen by an encrypted comparison and the pot already moved as encrypted transfers. The KMS is now publicly decrypting the outcome; the proof is checked on chain."
                  : "Waiting for the settlement transaction: final checkpoint at the last oracle round before the bell, encrypted comparison, encrypted payouts."}
              </p>
              {canNudge && (
                <button
                  onClick={nudge}
                  disabled={busy !== null}
                  className="mt-4 -skew-x-6 rounded-xl bg-gradient-to-r from-[#ffc861] to-[#ff8a3d] px-5 py-2 font-display font-bold uppercase italic tracking-wider text-[#1a0c02] disabled:opacity-50"
                >
                  <span className="block skew-x-6">{busy ?? (status === MatchStatus.Live ? "Settle now" : "Finalize now")}</span>
                </button>
              )}
              {error && <p className="mt-2 text-sm text-[#ff3b5c]">{error}</p>}
            </>
          ) : (
            <>
              <h1
                className="mt-2 bg-clip-text font-display text-6xl font-bold uppercase italic leading-none text-transparent sm:text-7xl"
                style={{
                  backgroundImage:
                    void_ || draw
                      ? "linear-gradient(90deg,#2de2ff,#9d6bff)"
                      : won
                        ? "linear-gradient(90deg,#2de2ff,#ff3fb4,#ffc861)"
                        : "linear-gradient(90deg,#ff3fb4,#ff3b5c)",
                  filter: `drop-shadow(0 0 24px ${accent}55)`,
                }}
              >
                {void_ ? "Void" : draw ? "Dead heat" : won ? "Victory" : "Defeat"}
              </h1>
              <p className="mt-2 font-display text-sm uppercase tracking-[0.2em] text-white/60">
                {void_
                  ? "A seat was not funded: everyone got back exactly what they paid"
                  : draw
                    ? "Same line, same time"
                    : won
                      ? `You crossed first, ${gap.toFixed(3)}% ahead`
                      : `${rival.name} crossed first, ${gap.toFixed(3)}% ahead`}
              </p>
              {match.forfeit && <p className="mt-1 text-xs text-white/40">Decided by forfeit: a basket was missing at the end of the draft.</p>}
            </>
          )}
        </div>

        {/* Podium */}
        <div className="relative mt-8 grid grid-cols-2 items-end gap-4">
          <Step place={finalized ? "P1" : "?"} data={first} height="h-28" delay={150} gold={decided} />
          <Step place={finalized ? "P2" : "?"} data={second} height={finalized ? "h-16" : "h-28"} delay={300} />
        </div>

        {/* Rewards */}
        <div className="relative mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Reward
            label="Pot (encrypted transfer)"
            value={!finalized ? "Pending" : void_ || draw ? "Refunded" : won ? `+${prize} cUSDC` : `-${stake} cUSDC`}
            color={!finalized ? "#ffc861" : void_ || draw ? "#2de2ff" : won ? "#3dff8a" : "#ff3b5c"}
          />
          <Reward
            label="Rank points"
            value={!finalized ? "Pending" : void_ || draw ? "0 PTS" : won ? `+${POINTS.win} PTS` : `${POINTS.loss} PTS`}
            color={!finalized ? "#ffc861" : void_ || draw ? "#2de2ff" : won ? "#3dff8a" : "#ff3b5c"}
          />
          <div className="col-span-2 flex items-center gap-3 rounded-xl border border-white/10 bg-black/35 px-4 py-3 sm:col-span-1">
            <RankEmblem tier={me.rank.tier} division={me.rank.division} size={38} />
            <div>
              <div className="font-display text-[10px] font-semibold uppercase tracking-[0.25em] text-white/50">Your license</div>
              <div className="font-display text-lg font-bold uppercase italic">
                {me.rank.tier} {me.rank.division}
              </div>
            </div>
          </div>
        </div>

        {/* Basket on track: yours decrypted locally, the rival's never */}
        <div className="relative mt-5 rounded-xl border border-white/10 bg-black/30 px-4 py-3">
          <div className="mb-2 flex items-center justify-between font-display text-[10px] font-semibold uppercase tracking-[0.3em] text-white/50">
            <span>Your final basket (decrypted locally)</span>
            <span className="flex items-center gap-1 normal-case tracking-normal text-white/40">
              <GiPadlock className="h-3 w-3 text-[#ff3fb4]" /> {rival.name}&apos;s stays encrypted
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {outcome.myBasket.map((l) => (
              <span key={l.symbol} className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] py-1 pl-1 pr-3">
                <TokenCoin symbol={l.symbol} size={24} glow={false} />
                <span className="font-display text-sm font-bold">{l.symbol}</span>
                <span className="font-display text-xs text-white/50">{l.weight}%</span>
              </span>
            ))}
          </div>
        </div>

        {/* Main actions: this browser finishes the match (settle + finalize), leaving before would stall it */}
        <div className="sticky bottom-0 z-10 -mx-5 mt-6 grid grid-cols-[1.4fr_1fr] gap-3 rounded-b-2xl bg-gradient-to-t from-[#0b0716] from-60% to-transparent px-5 pb-3 pt-6 sm:static sm:mx-0 sm:bg-none sm:p-0">
          <button
            onClick={onRematch}
            disabled={!finalized}
            className="group relative -skew-x-6 overflow-hidden rounded-xl bg-gradient-to-r from-[#ff3fb4] via-[#ff6a3d] to-[#ffc861] py-4 font-display text-lg font-bold uppercase italic tracking-wider text-[#1a0612] shadow-[0_14px_40px_-12px_#ff3fb4] transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60 sm:text-xl"
          >
            {finalized && <span className="arena-shine pointer-events-none absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/60 to-transparent" />}
            <span className="relative flex skew-x-6 items-center justify-center gap-3">
              <GiRaceCar className="h-7 w-7 transition group-hover:translate-x-1" /> {finalized ? "Race again" : "Verdict in a few seconds…"}
            </span>
          </button>
          <Link
            href="/menu"
            className="flex -skew-x-6 items-center justify-center gap-3 rounded-xl border border-white/15 bg-[#140c26]/90 py-4 font-display text-lg font-bold uppercase italic tracking-wider backdrop-blur transition hover:border-[#2de2ff]/60 hover:bg-white/10"
          >
            <span className="flex skew-x-6 items-center gap-3">
              <GiSteeringWheel className="hidden h-6 w-6 text-[#2de2ff] min-[420px]:block" /> Dashboard
            </span>
          </Link>
        </div>

        {/* Secondary actions + on-chain status */}
        <div className="relative mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
          <span className="flex items-center gap-2 font-display text-[11px] font-semibold uppercase tracking-[0.2em]" style={{ color: chainStatus.color }}>
            <span className={`h-2 w-2 rounded-full ${chainStatus.pulse ? "animate-pulse" : ""}`} style={{ background: chainStatus.color, boxShadow: `0 0 8px ${chainStatus.color}` }} />
            {chainStatus.text}
          </span>
          <div className="flex flex-wrap gap-2">
            {won && !match.forfeit && HAS_MINTER && <MintBasket matchId={matchId} />}
            <Verify matchId={matchId} />
            <Small onClick={() => shareOnX(won, outcome.myScore)}>Share on X</Small>
          </div>
        </div>
      </section>
    </div>
  );
}

function Step({
  place,
  data,
  height,
  delay,
  gold,
}: {
  place: string;
  data: { p: Player; s: number | null; c: string; you: boolean; estimate?: boolean };
  height: string;
  delay: number;
  gold?: boolean;
}) {
  const plate = gold ? "#ffc861" : "#cfd6e6";
  return (
    <div className="arena-rise flex flex-col items-center" style={{ animationDelay: `${delay}ms` }}>
      <div className="relative">
        <Avatar player={data.p} size={gold ? 76 : 62} />
        {gold && <GiLaurelsTrophy className="absolute -right-3 -top-3 h-8 w-8 text-[#ffc861] drop-shadow-[0_0_10px_#ffc861]" />}
      </div>
      <div className="mt-2 max-w-full truncate font-display text-base font-bold">
        {data.p.name}
        {data.you && (
          <span className="ml-2 font-display text-[10px] uppercase tracking-widest" style={{ color: data.c }}>
            you
          </span>
        )}
      </div>
      {data.s === null || !Number.isFinite(data.s) ? (
        <div className="flex items-center gap-1.5 font-display text-xl font-bold uppercase tracking-wider text-white/60" title="Encrypted on chain until the KMS decrypts the verdict">
          <GiPadlock className="h-5 w-5" style={{ color: data.c }} /> Encrypted
        </div>
      ) : (
        <div
          className={`font-display text-2xl font-bold tabular-nums ${data.estimate ? "text-white/55" : data.s >= 0 ? "text-[#3dff8a]" : "text-[#ff3b5c]"}`}
          title={data.estimate ? "Live estimate: your exact score is decrypted as soon as the settlement lands" : undefined}
        >
          {data.estimate && <span className="mr-1 text-base">≈</span>}
          {pctFine(data.s)}
        </div>
      )}
      <div
        className={`relative mt-3 grid w-full place-items-center overflow-hidden rounded-t-xl border-x border-t transition-all duration-700 ${height}`}
        style={{ borderColor: `${plate}66`, background: `linear-gradient(180deg, ${plate}33, ${data.c}14 70%, transparent)` }}
      >
        <span className="absolute inset-x-0 top-0 h-1" style={{ background: data.c, boxShadow: `0 0 14px ${data.c}` }} />
        <span className="font-display text-4xl font-bold italic" style={{ color: plate, textShadow: `0 0 20px ${plate}88` }}>
          {place}
        </span>
      </div>
    </div>
  );
}

function Reward({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <div className="rounded-xl border border-white/10 bg-black/35 px-4 py-3" style={{ boxShadow: `inset 0 0 26px -16px ${color}` }}>
      <div className="font-display text-[10px] font-semibold uppercase tracking-[0.25em] text-white/50">{label}</div>
      <div className="font-display text-xl font-bold tabular-nums" style={{ color }}>
        {value}
      </div>
    </div>
  );
}

const SMALL = "rounded-lg border px-3 py-1.5 font-display text-xs font-bold uppercase tracking-wider transition disabled:opacity-50";

function Small({ children, onClick, disabled, gold, title }: { children: ReactNode; onClick: () => void; disabled?: boolean; gold?: boolean; title?: string }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`${SMALL} ${gold ? "border-[#ffc861]/60 bg-[#ffc861]/15 text-[#ffc861] hover:bg-[#ffc861]/25" : "border-white/15 bg-white/5 text-white/80 hover:bg-white/10"}`}
    >
      {children}
    </button>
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
    <Small
      onClick={run}
      disabled={state === "busy" || state === "done"}
      gold
      title="Receive cWETH, cWBTC, cZAMA, cXAUt, cPENDLE and ctGBP in your basket's proportions, as encrypted transfers"
    >
      {state === "idle"
        ? "Mint this basket"
        : state === "busy"
          ? "Minting with encrypted amounts…"
          : state === "done"
            ? "Basket minted to your wallet"
            : state}
    </Small>
  );
}

function shareOnX(won: boolean, score: number) {
  const text = `${won ? "Survived" : "Went extinct in"} a confidential basket race on Darwin Arena (${pct(score)}). Baskets encrypted with @zama_fhe FHE, nobody saw my weights.`;
  window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(text)}`, "_blank");
}

/** Verification: every step is a public transaction on the arena contract. */
function Verify({ matchId }: { matchId: bigint }) {
  const url = addressUrl(ADDRESSES.DarwinArena);
  return url ? (
    <a href={`${url}#events`} target="_blank" rel="noreferrer" className={`${SMALL} border-white/15 bg-white/5 text-white/80 hover:bg-white/10`} title={`Match #${matchId}: MutationApplied, MatchSettled and MatchFinalized events carry the KMS-verified values`}>
      Verify on Etherscan ↗
    </a>
  ) : (
    <span className={`${SMALL} border-white/10 text-white/40`}>Local chain</span>
  );
}
