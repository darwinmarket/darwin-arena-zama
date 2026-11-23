"use client";

// Tab 1: VERSUS · STATS OVERVIEW · LAST MATCHES, from the chain (profile counters and finalized
// matches). The eye on a player card switches the stats between you and your last opponent.
import { useState } from "react";
import { PlayerCard } from "@/components/PlayerCard";
import { Panel, StatTile, pct, pctFine } from "@/components/ui";
import { weightHandles } from "@/lib/chain/arena";
import { ADDRESSES, ASSET_ORDER } from "@/lib/chain/config";
import { toPlayer, useDecrypt, useOnChainProfile } from "@/lib/chain/hooks";
import { usePlayerRecord } from "@/lib/chain/stats";
import { useProfile } from "@/lib/store";
import type { BasketLeg, Match } from "@/lib/types";

const ROW_TONE: Record<Match["result"], string> = {
  VICTORY: "border-green-500 from-green-900/60 text-green-400",
  DEFEAT: "border-red-500 from-red-900/60 text-red-400",
  DRAW: "border-amber-500 from-amber-900/60 text-amber-400",
};

export function DashboardTab() {
  const { me, address } = useProfile();
  const [viewing, setViewing] = useState<"me" | "opp">("me");
  const [openMatch, setOpenMatch] = useState<Match | null>(null);

  const mine = usePlayerRecord(address);
  const oppAddress = mine.lastOpponent;
  const theirs = usePlayerRecord(oppAddress);
  const { data: oppProfile } = useOnChainProfile(oppAddress);
  const OPPONENT = oppAddress ? toPlayer(oppAddress, oppProfile) : { ...me, id: "none", name: "No rival yet", showcase: [null, null, null, null] };

  const record = viewing === "me" ? mine : theirs;
  const stats = record.stats;
  const matches = record.matches.slice(0, 6);
  const viewingName = viewing === "me" ? me.name : OPPONENT.name;
  const last = mine.matches[0];

  const eyeLabel = (
    <span className="text-sm font-black italic text-amber-400">
      {viewingName} 👁
    </span>
  );

  return (
    <div className="space-y-5">
      <Panel title="Versus">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-6">
          <PlayerCard player={me} selected={viewing === "me"} onEye={() => setViewing("me")} eyeActive={viewing === "me"} />
          <div className="text-center font-black italic">
            {last ? (
              <>
                <div className="text-5xl">
                  {pct(last.myScore)} <span className="text-2xl">vs</span> {pct(last.oppScore)}
                </div>
                <div className="mt-1 text-xs text-neutral-400">LAST DUEL <span className="ml-2 text-white/70">{last.stake} cUSDC</span></div>
              </>
            ) : (
              <div className="text-xl text-neutral-400">{address ? "No duel yet" : "Connect a wallet"}</div>
            )}
          </div>
          <PlayerCard
            player={OPPONENT}
            mirrored
            selected={viewing === "opp"}
            onEye={() => setViewing("opp")}
            eyeActive={viewing === "opp"}
          />
        </div>
      </Panel>

      <div className="grid gap-5 md:grid-cols-2">
        <Panel title="Stats overview" right={eyeLabel}>
          <div className="mb-4 grid grid-cols-4 text-sm">
            {[
              ["Wins", stats.wins],
              ["Losses", stats.losses],
              ["Survived", stats.survived],
              ["Extinct", stats.extinct],
            ].map(([k, v]) => (
              <div key={k}>
                <div className="text-neutral-400">{k}</div>
                <div className="text-xl font-black">{v}</div>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <StatTile label="Winrate" value={`${stats.winrate}%`} icon="◔" tone="green" />
            <StatTile label="Streak" value={`${stats.streak}`} icon="🔥" tone="orange" />
            <StatTile label="Avg return" value={pct(stats.avgReturn)} icon="📈" tone="teal" />
            <StatTile label="Best basket" value={pct(stats.bestBasket)} icon="🧺" tone="purple" />
          </div>
        </Panel>

        <Panel title="Last matches" right={eyeLabel}>
          <div className="space-y-2">
            {!matches.length && <p className="text-sm text-neutral-400">No finalized duel yet.</p>}
            {matches.map((m) => (
              <button
                key={m.id}
                onClick={() => setOpenMatch(m)}
                className={`grid w-full grid-cols-[1.4fr_1fr_0.8fr_0.8fr] items-center rounded-xl border-2 bg-gradient-to-r to-transparent px-4 py-2 text-left ${ROW_TONE[m.result]}`}
              >
                <span className="text-lg font-black italic">{m.result}</span>
                <Cell label="Score" value={`${pct(m.myScore)} : ${pct(m.oppScore)}`} />
                <Cell label="Stake" value={`${m.stake} cUSDC`} />
                <Cell label="Date" value={m.date} />
              </button>
            ))}
          </div>
        </Panel>
      </div>

      {openMatch && <MatchDetail match={openMatch} mine={viewing === "me"} onClose={() => setOpenMatch(null)} />}
    </div>
  );
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <span className="text-center">
      <span className="block text-[10px] font-bold uppercase text-neutral-400">{label}</span>
      <span className="whitespace-nowrap font-black text-white">{value}</span>
    </span>
  );
}

/** Click a match to see the basket played: decrypted locally for your own matches only. */
function MatchDetail({ match: base, mine, onClose }: { match: Match; mine: boolean; onClose: () => void }) {
  const { address } = useProfile();
  const decrypt = useDecrypt();
  const [basket, setBasket] = useState<BasketLeg[] | null>(null);
  const [busy, setBusy] = useState(false);
  const reveal = async () => {
    if (!address) return;
    setBusy(true);
    try {
      const hs = await weightHandles(BigInt(base.id), address);
      const w = await decrypt(hs.map((h) => ({ handle: h, contract: ADDRESSES.DarwinArena })));
      setBasket(ASSET_ORDER.map((symbol, i) => ({ symbol, weight: Number(w[i]) * 5 })).filter((l) => l.weight > 0));
    } finally {
      setBusy(false);
    }
  };
  const match = { ...base, basket: basket ?? [] };
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/70" onClick={onClose}>
      <div className="w-full max-w-md rounded-3xl bg-neutral-900 p-6" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-xl font-black italic uppercase">{match.result}</h3>
          <button onClick={onClose} className="text-2xl font-black">✕</button>
        </div>
        <p className="mb-4 text-sm text-neutral-400">
          Match #{match.id} vs {match.opponent} on {match.date} for {match.stake} cUSDC
        </p>
        <div className="mb-4 text-3xl font-black">
          {pctFine(match.myScore)} <span className="text-base text-neutral-400">vs</span> {pctFine(match.oppScore)}
        </div>
        <h4 className="mb-2 text-sm font-black uppercase">Final basket</h4>
        {!basket && (
          <p className="mb-2 text-sm text-neutral-400">
            {mine ? (
              <button onClick={reveal} disabled={busy} className="rounded-lg bg-amber-500 px-3 py-1 font-black text-black">
                {busy ? "Decrypting…" : "Decrypt my basket"}
              </button>
            ) : (
              "Encrypted forever: only its owner can decrypt it."
            )}
          </p>
        )}
        <div className="space-y-2">
          {match.basket.map((l) => (
            <div key={l.symbol} className="flex items-center gap-3">
              <span className="w-14 font-bold">{l.symbol}</span>
              <div className="h-3 flex-1 rounded-full bg-neutral-700">
                <div className="h-full rounded-full bg-amber-500" style={{ width: `${l.weight}%` }} />
              </div>
              <span className="w-10 text-right">{l.weight}%</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
