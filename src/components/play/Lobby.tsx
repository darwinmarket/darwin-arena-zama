"use client";

// Step 1: pick a table (stake), then sit down on chain in one transaction. `joinTable` pulls the
// stake as an encrypted cUSDCMock transfer; the practice bot (this browser's session key, gas from
// the server drip) sends its own seat the moment the stake is broadcast, so the race starts
// against it right away. A human already waiting at the table is joined instead.
import { useEffect, useState } from "react";
import type { IconType } from "react-icons";
import { GiCrossedSwords, GiCrown, GiSprout } from "react-icons/gi";
import { PlayerCard } from "@/components/PlayerCard";
import { Panel } from "@/components/ui";
import { cancelMatch, joinTable, openMatchOfTable, type OnChainMatch, friendlyError } from "@/lib/chain/arena";
import { MatchStatus } from "@/lib/chain/config";
import { toPlayer, useOnChainProfile, useWallet } from "@/lib/chain/hooks";
import { STAKES } from "@/lib/mock";
import { dripGas, practiceBot, warmPracticeBot } from "@/lib/chain/practiceBot";
import { delegateClients } from "@/lib/chain/sessionKey";
import { useProfile } from "@/lib/store";

const TABLES: Record<number, { name: string; tag: string; icon: IconType; color: string }> = {
  1: { name: "Rookie Pit", tag: "Warm-up", icon: GiSprout, color: "#3dff8a" },
  5: { name: "The Arena", tag: "Most played", icon: GiCrossedSwords, color: "#2de2ff" },
  20: { name: "High Rollers", tag: "Big stakes", icon: GiCrown, color: "#ffc861" },
};

export function Lobby({
  matchId,
  match,
  onJoined,
  onMatched,
  onCancelled,
}: {
  matchId?: bigint | null;
  match?: OnChainMatch;
  onJoined: (id: bigint) => void;
  onMatched: (stake: number) => void;
  onCancelled: () => void;
}) {
  const { me, profile } = useProfile();
  const { address, isConnected, wrongChain, connect } = useWallet();
  const [stake, setStake] = useState(match ? STAKES[match.table] : STAKES[1]);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [countdown, setCountdown] = useState(3);

  const status = match ? Number(match.status) : MatchStatus.None;
  const searching = status === MatchStatus.Open || pending !== null;
  const found = status === MatchStatus.Drafting || status === MatchStatus.Live;
  const rivalAddress = match && address ? (match.players[0] === address ? match.players[1] : match.players[0]) : undefined;
  const { data: rivalProfile } = useOnChainProfile(found ? rivalAddress : undefined);
  const rival = rivalAddress ? toPlayer(rivalAddress, rivalProfile) : null;

  useEffect(() => {
    // follow the player's own match (resume after a reload), never while a stake is being sent
    if (match && pending === null && Number(match.status) <= MatchStatus.Drafting) setStake(STAKES[Number(match.table)]);
  }, [match]);

  useEffect(() => {
    if (status !== MatchStatus.Open) return;
    const created = Number(match!.createdAt);
    const tick = setInterval(() => setElapsed(Math.max(0, Math.floor(Date.now() / 1000) - created)), 1000);
    return () => clearInterval(tick);
  }, [status, match]);

  // 3, 2, 1 before the draft
  useEffect(() => {
    if (!found) return;
    if (countdown === 0) return onMatched(stake);
    const t = setTimeout(() => setCountdown((c) => c - 1), 800);
    return () => clearTimeout(t);
  }, [found, countdown, stake, onMatched]);

  // get the practice bot ready while the player browses the lobby: test gas from the server drip,
  // then faucet claim and arena approval from its own key (no wallet prompt)
  const [botReady, setBotReady] = useState(false);
  useEffect(() => {
    if (!isConnected) return;
    let alive = true;
    (async () => {
      // the player's delegate key (v8: it locks the basket and rebalances) gets test gas too
      const d = delegateClients(true);
      if (d && (await d.pub.getBalance({ address: d.account.address }).catch(() => 0n)) < 3_000_000_000_000_000n)
        await dripGas(d.account.address);
      await practiceBot().fundGas(() => {}).catch(() => {});
      const ok = await warmPracticeBot().catch(() => false);
      if (alive) setBotReady(ok);
    })();
    return () => {
      alive = false;
    };
  }, [isConnected]);

  /**
   * One transaction for the player: their stake. The practice bot sends its own seat the moment
   * the stake is broadcast, so both usually land in the same block (whichever lands first opens
   * the match, the other joins it). A human already waiting at the table takes priority: the
   * player joins them and the bot leaves the table it opened.
   */
  const findMatch = async () => {
    setError(null);
    try {
      if (!isConnected) {
        setPending("Connecting wallet…");
        await connect();
      }
      if (!address) return setPending(null);
      const table = STAKES.indexOf(stake);
      const bot = practiceBot();
      let botSeat: Promise<bigint> | null = null;
      // a human already waiting at this table: the player joins them, no bot
      const human = (await openMatchOfTable(table)) !== 0n;
      const ready = !human && (botReady || (await warmPracticeBot().catch(() => false)));
      setPending("Your only signature: the encrypted stake, confirm in your wallet…");
      const id = await joinTable(table, () => {
        setPending("Taking your seat, the bot races you to the table…");
        if (ready) botSeat = bot.join(table);
      });
      onJoined(id);
      // the bot was not ready in time: it takes the seat as soon as it is
      if (human) return;
      const seat: Promise<bigint> =
        botSeat ??
        (async () => {
          if (!(await warmPracticeBot().catch(() => false))) await bot.prepare(() => {});
          return bot.join(table);
        })();
      const botId = await seat.catch(() => 0n);
      if (botId && botId !== id) {
        // the player met a human: the bot leaves the match it opened (its stake comes back)
        await bot.cancel(botId).catch(() => {});
      }
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPending(null);
    }
  };

  /** Fallback (e.g. after a reload while waiting): the bot takes the empty seat. */
  const callBot = async () => {
    if (!match) return;
    setError(null);
    try {
      const bot = practiceBot();
      setPending("Practice bot takes the seat…");
      if (!(await warmPracticeBot().catch(() => false))) await bot.prepare((step) => setPending(step));
      await bot.join(match.table);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPending(null);
    }
  };

  const leave = async (id: bigint) => {
    setPending("Leaving the table…");
    try {
      await cancelMatch(id);
      onCancelled();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="space-y-5">
      <Panel title="Choose your table">
        <div className="grid gap-3 md:grid-cols-3">
          {STAKES.map((s) => {
            const t = TABLES[s];
            const Icon = t.icon;
            const active = stake === s;
            return (
              <button
                key={s}
                disabled={searching}
                onClick={() => setStake(s)}
                className="group relative overflow-hidden rounded-2xl border p-5 text-left transition hover:-translate-y-0.5 disabled:cursor-not-allowed"
                style={{
                  borderColor: active ? t.color : "rgba(255,255,255,0.1)",
                  background: active
                    ? `radial-gradient(120% 90% at 0% 0%, ${t.color}33, #120a24 60%)`
                    : "rgba(255,255,255,0.02)",
                  boxShadow: active ? `0 0 0 1px ${t.color}, 0 0 30px -8px ${t.color}` : undefined,
                }}
              >
                <div className="flex items-start justify-between">
                  <Icon className="h-10 w-10" style={{ color: t.color, filter: `drop-shadow(0 0 8px ${t.color})` }} />
                  <span
                    className="rounded-full border px-2 py-0.5 font-display text-[10px] font-bold uppercase tracking-widest"
                    style={{ borderColor: `${t.color}66`, color: t.color }}
                  >
                    {t.tag}
                  </span>
                </div>
                <div className="mt-4 font-display text-sm font-semibold uppercase tracking-widest text-white/60">{t.name}</div>
                <div className="font-display text-4xl font-bold">
                  {s} <span className="text-lg text-white/50">cUSDC</span>
                </div>
                <div className="mt-2 text-sm text-white/60">
                  Winner takes <span className="font-bold text-white">{(s * 2 * 0.95).toFixed(2)} cUSDC</span>, paid as an encrypted transfer
                </div>
              </button>
            );
          })}
        </div>
      </Panel>

      <Panel
        title={found ? "Opponent found" : searching ? "Scanning the arena" : "Find an opponent"}
        right={
          searching && !found ? (
            <span className="font-display text-sm text-white/60">
              {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
            </span>
          ) : null
        }
      >
        <div className="grid items-center gap-6 md:grid-cols-[1fr_auto_1fr]">
          <PlayerCard player={me} />
          <div className="arena-vs text-center font-display text-5xl font-bold italic">VS</div>
          {found ? (
            <div className="arena-pop">
              {rival && <PlayerCard player={rival} mirrored />}
            </div>
          ) : (
            <Radar active={searching} />
          )}
        </div>

        {error && <p className="mt-4 text-center text-sm text-[#ff3b5c]">{error}</p>}
        {status === MatchStatus.Open && elapsed >= 20 && !pending && (
          <div className="mt-4 flex flex-col items-center gap-2">
            <button
              onClick={callBot}
              className="rounded-2xl border border-[#2de2ff]/60 bg-[#2de2ff]/10 px-6 py-3 font-display font-bold uppercase tracking-wider text-[#2de2ff] transition hover:bg-[#2de2ff]/20"
            >
              Call the practice bot
            </button>
            <span className="text-xs text-white/50">A real second player that runs in your browser: its own key, its own encrypted basket.</span>
          </div>
        )}
        {found ? (
          <div className="mt-6 text-center font-display text-2xl font-bold uppercase tracking-widest">
            Draft starts in <span className="text-[#ffc861]">{countdown}</span>
          </div>
        ) : (
          <div className="mt-6 flex gap-3">
            <button
              disabled={searching || wrongChain}
              onClick={() => findMatch()}
              className="flex-1 rounded-2xl bg-gradient-to-r from-[#ff3fb4] via-[#ff6a3d] to-[#ffc861] py-4 font-display text-xl font-bold uppercase tracking-wider text-[#1a0612] shadow-[0_10px_40px_-10px_#ff3fb4] transition hover:brightness-110 disabled:opacity-60"
            >
              {pending ?? (searching ? "Your rival is taking the seat…" : `Race for ${stake} cUSDC`)}
            </button>
            {status === MatchStatus.Open && matchId ? (
              <button
                disabled={pending !== null}
                className="rounded-2xl border border-white/15 bg-white/5 px-6 font-display font-bold uppercase tracking-wider transition hover:bg-white/10 disabled:opacity-50"
                onClick={() => leave(matchId)}
              >
                Leave
              </button>
            ) : (
              <button
                disabled={searching}
                className="rounded-2xl border border-white/15 bg-white/5 px-6 font-display font-bold uppercase tracking-wider transition hover:bg-white/10 disabled:opacity-50"
                onClick={() => navigator.clipboard?.writeText(location.href)}
              >
                Invite a friend
              </button>
            )}
          </div>
        )}
      </Panel>

    </div>
  );
}

/** Emplacement adverse : radar qui balaye pendant la recherche */
function Radar({ active }: { active: boolean }) {
  return (
    <div className="relative grid h-[118px] place-items-center overflow-hidden rounded-2xl border border-dashed border-white/15 bg-black/30">
      {active ? (
        <>
          <div className="absolute h-56 w-56">
            {[0, 0.8, 1.6].map((d) => (
              <div
                key={d}
                className="arena-ping absolute inset-0 rounded-full border border-[#2de2ff]/60"
                style={{ animationDelay: `${d}s` }}
              />
            ))}
            <div
              className="arena-sweep absolute inset-0 rounded-full"
              style={{ background: "conic-gradient(from 0deg, transparent 0deg, rgba(45,226,255,0.35) 40deg, transparent 70deg)" }}
            />
          </div>
          <span className="relative font-display text-sm font-semibold uppercase tracking-widest text-[#2de2ff]">
            Looking for a worthy rival…
          </span>
        </>
      ) : (
        <span className="font-display text-sm uppercase tracking-widest text-white/40">Your rival appears here</span>
      )}
    </div>
  );
}
