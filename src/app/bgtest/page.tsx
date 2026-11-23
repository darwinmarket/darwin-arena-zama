"use client";
// Page de debug (à supprimer) : /bgtest?v=draft | lobby | profil | rank
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { TradingFloorBackground } from "@/components/brand/TradingFloorBackground";
import { ProfilTab } from "@/components/menu/ProfilTab";
import { RankTab } from "@/components/menu/RankTab";
import { Draft } from "@/components/play/Draft";
import { Duel } from "@/components/play/Duel";
import { Lobby } from "@/components/play/Lobby";
function Inner() {
  const v = useSearchParams().get("v") ?? "draft";
  return (
    <>
      <TradingFloorBackground dim={0.5} />
      {v === "draft" && <Draft onLocked={() => {}} initial={[{ symbol: "cWETH", weight: 40 }, { symbol: "cWBTC", weight: 35 }, { symbol: "cZAMA", weight: 25 }]} />}
      {v === "lobby" && <Lobby onMatched={() => {}} />}
      {v === "profil" && <ProfilTab />}
      {v === "rank" && <RankTab />}
      {v === "duel" && <Duel basket={[{ symbol: "cPENDLE", weight: 40 }, { symbol: "cZAMA", weight: 30 }, { symbol: "cWBTC", weight: 30 }]} stake={5} onEnd={() => {}} />}
    </>
  );
}
export default function T() {
  return <Suspense><Inner /></Suspense>;
}
