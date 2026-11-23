"use client";

// Shared profile state. Identity, rank and stats come from the chain (DarwinArena profile of the
// connected wallet); cosmetics (banner, badge showcase) are local and persisted in the browser.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useOnChainProfile, useWallet, toPlayer } from "./chain/hooks";
import type { OnChainProfile } from "./chain/arena";
import { ME } from "./mock";
import type { Player } from "./types";

interface Cosmetics {
  bannerId: string;
  showcase: (string | null)[];
}

interface ProfileCtx {
  me: Player;
  /** On-chain profile of the connected wallet (null when disconnected). */
  profile: OnChainProfile | null;
  address?: `0x${string}`;
  setBanner: (id: string) => void;
  setShowcaseSlot: (slot: number, badgeId: string) => void;
}

const Ctx = createContext<ProfileCtx | null>(null);
const COSMETICS_KEY = "darwin-arena:cosmetics";

export function ProfileProvider({ children }: { children: ReactNode }) {
  const { address } = useWallet();
  const { data: profile } = useOnChainProfile(address);
  const [cosmetics, setCosmetics] = useState<Cosmetics>({ bannerId: ME.bannerId, showcase: ME.showcase });

  useEffect(() => {
    try {
      const raw = localStorage.getItem(COSMETICS_KEY);
      if (raw) setCosmetics(JSON.parse(raw));
    } catch {}
  }, []);
  useEffect(() => {
    localStorage.setItem(COSMETICS_KEY, JSON.stringify(cosmetics));
  }, [cosmetics]);

  const me = useMemo<Player>(() => {
    if (!address) return { ...ME, name: "Guest", ...cosmetics };
    const p = toPlayer(address, profile);
    return { ...p, id: "me", bannerId: cosmetics.bannerId, showcase: cosmetics.showcase };
  }, [address, profile, cosmetics]);

  const setBanner = (bannerId: string) => setCosmetics((c) => ({ ...c, bannerId }));
  const setShowcaseSlot = (slot: number, badgeId: string) =>
    setCosmetics((c) => {
      const showcase = c.showcase.map((id) => (id === badgeId ? null : id)); // no duplicates
      showcase[slot] = badgeId;
      return { ...c, showcase };
    });

  return (
    <Ctx.Provider value={{ me, profile: profile ?? null, address, setBanner, setShowcaseSlot }}>{children}</Ctx.Provider>
  );
}

export function useProfile() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useProfile must be used inside ProfileProvider");
  return ctx;
}
