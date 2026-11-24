"use client";

// Onglet 3, le championnat : licence de pilote (rang actuel), route vers le palier suivant
// (la petite voiture avance avec les points) et la grille de toutes les licences (paliers x divisions III/II/I).
import { GiCheckeredFlag, GiTrophyCup } from "react-icons/gi";
import { RankEmblem, TIER_ART } from "@/components/game/emblems";
import { Corners } from "@/components/game/Hud";
import { MiniCar } from "@/components/race/RaceHud";
import { Panel } from "@/components/ui";
import { POINTS, TIERS } from "@/lib/mock";
import type { Division, RankTier } from "@/lib/types";
import { divisionWindow } from "@/lib/rank";
import { useProfile } from "@/lib/store";

const DIVISIONS = ["III", "II", "I"] as const;

export function RankTab() {
  const { me } = useProfile();
  const { tier, division, points } = me.rank;
  const next = TIERS[TIERS.indexOf(tier) + 1] ?? tier;
  const P = divisionWindow(points); // on-chain points: +20 per win, -16 per loss
  const k = Math.max(0, Math.min(1, (points - P.from) / Math.max(1, P.to - P.from)));
  const glow = TIER_ART[tier].glow;

  return (
    <div className="space-y-5">
      <div className="grid gap-5 md:grid-cols-[1fr_2fr]">
        {/* Licence de pilote */}
        <Panel title="Racing license">
          <div className="relative overflow-hidden rounded-xl border border-white/15 p-5" style={{ background: `linear-gradient(135deg, ${glow}33, #0b0716 60%)` }}>
            <Corners color={glow} size={12} />
            <div className="race-checker pointer-events-none absolute -right-6 top-0 h-full w-16 rotate-12 opacity-10" />
            <div className="flex items-center gap-4">
              <RankEmblem tier={tier} division={division} size={96} />
              <div>
                <div className="font-display text-[10px] font-semibold uppercase tracking-[0.35em] text-white/50">Season 1 class</div>
                <div className="font-display text-3xl font-bold uppercase italic leading-none" style={{ textShadow: `0 0 20px ${glow}` }}>
                  {tier} {division}
                </div>
                <div className="mt-2 inline-block -skew-x-12 rounded-md bg-white px-2.5 py-0.5 font-display text-sm font-bold text-[#0b0716]">
                  <span className="block skew-x-12 tabular-nums">{points} PTS</span>
                </div>
              </div>
            </div>
            <div className="mt-4 truncate font-display text-xs uppercase tracking-[0.25em] text-white/45">Driver {me.name}</div>
          </div>
        </Panel>

        {/* Route vers le palier suivant */}
        <Panel title="Road to promotion">
          <div className="flex items-center justify-between">
            <RankEmblem tier={tier} division={division} size={56} />
            <div className="text-center font-display text-[11px] font-semibold uppercase tracking-[0.3em] text-white/50">
              {P.to - points} pts to promotion
            </div>
            <RankEmblem tier={next} size={56} showDivision={false} />
          </div>
          <div className="relative my-5 h-12 overflow-hidden rounded-lg border border-white/10 bg-[#140c26]">
            <div className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 bg-[repeating-linear-gradient(90deg,rgba(255,255,255,0.5)_0_14px,transparent_14px_26px)]" />
            <div className="absolute inset-y-0 left-0 bg-gradient-to-r from-[#2de2ff]/30 to-[#ff3fb4]/30 transition-[width] duration-1000" style={{ width: `${k * 100}%` }} />
            <div className="race-checker absolute inset-y-0 right-0 w-5 opacity-80" />
            <span className="absolute top-1/2 -translate-x-[70%] -translate-y-1/2 transition-[left] duration-1000" style={{ left: `${Math.max(6, k * 100)}%` }}>
              <MiniCar color="#2de2ff" />
            </span>
          </div>
          <div className="flex justify-between font-display text-sm font-bold tabular-nums text-white/70">
            <span>{P.from} PTS</span>
            <span>{P.to} PTS</span>
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <PitBoard icon={<GiTrophyCup />} label="Finish P1" value={`+${POINTS.win} PTS`} color="#3dff8a" />
            <PitBoard icon={<GiCheckeredFlag />} label="Finish P2" value={`${POINTS.loss} PTS`} color="#ff3b5c" />
          </div>
        </Panel>
      </div>

      <Panel title="All licenses">
        <div className="overflow-x-auto">
          <div className="grid min-w-[640px] grid-cols-[auto_repeat(8,1fr)] items-center gap-y-4 text-center">
            <span />
            {TIERS.map((t) => (
              <span key={t} className={`font-display text-[11px] font-bold uppercase italic tracking-wider ${t === tier ? "text-[#ffc861]" : "text-white/60"}`}>
                {t}
              </span>
            ))}
            {DIVISIONS.map((d, row) => (
              <Row key={d} label={d} row={row} current={{ tier, division }} />
            ))}
          </div>
        </div>
      </Panel>
    </div>
  );
}

function PitBoard({ icon, label, value, color }: { icon: React.ReactNode; label: string; value: string; color: string }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-black/35 px-4 py-3" style={{ boxShadow: `inset 0 0 26px -16px ${color}` }}>
      <span className="text-2xl" style={{ color, filter: `drop-shadow(0 0 6px ${color})` }}>
        {icon}
      </span>
      <div>
        <div className="font-display text-[10px] font-semibold uppercase tracking-[0.25em] text-white/50">{label}</div>
        <div className="font-display text-lg font-bold tabular-nums" style={{ color }}>
          {value}
        </div>
      </div>
    </div>
  );
}

function Row({ label, row, current }: { label: string; row: number; current: { tier: string; division: string | null } }) {
  return (
    <>
      <span className="pr-3 font-display text-xs font-bold text-white/60">{label}</span>
      {TIERS.map((t) => {
        // Darwinian = division unique
        if (t === "Darwinian" && row > 0) return <span key={t} />;
        const isCurrent = t === current.tier && label === current.division;
        return (
          <span
            key={t}
            className={`mx-auto grid place-items-center rounded-xl p-1 transition hover:scale-110 ${isCurrent ? "bg-[#ffc861]/10 ring-2 ring-[#ffc861] shadow-[0_0_20px_-4px_#ffc861]" : ""}`}
          >
            <RankEmblem tier={t as RankTier} division={(t === "Darwinian" ? null : label) as Division} size={44 - row * 6} />
          </span>
        );
      })}
    </>
  );
}
