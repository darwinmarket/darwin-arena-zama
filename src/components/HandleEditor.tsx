"use client";

// The player's handle: stored on chain (DarwinArena.setName, max 24 bytes), shown on every card,
// in the leaderboard and to the rival. Asked once before the first game, editable in the profile.
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { GiPerspectiveDiceSixFacesRandom } from "react-icons/gi";
import { friendlyError, setName } from "@/lib/chain/arena";
import { gamerHandle } from "@/lib/handles";
import { useProfile } from "@/lib/store";

const VALID = /^[A-Za-z0-9_.-]{3,24}$/;
const randomHandle = () => gamerHandle(Math.floor(Math.random() * 2 ** 31));

export function HandleEditor({ onSaved, compact }: { onSaved?: () => void; compact?: boolean }) {
  const { profile, address } = useProfile();
  const qc = useQueryClient();
  const [value, setValue] = useState<string>(() => profile?.name || randomHandle());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = VALID.test(value);
  const unchanged = value === (profile?.name ?? "");

  const save = async () => {
    if (!valid || !address) return;
    setBusy(true);
    setError(null);
    try {
      await setName(value);
      await qc.invalidateQueries({ queryKey: ["profile", address] });
      onSaved?.();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <input
            value={value}
            maxLength={24}
            onChange={(e) => setValue(e.target.value.trim())}
            onKeyDown={(e) => e.key === "Enter" && save()}
            placeholder="your_handle"
            className="w-full rounded-xl border border-white/15 bg-black/40 px-4 py-3 pr-12 font-display text-lg tracking-wide outline-none transition focus:border-[#2de2ff] focus:shadow-[0_0_0_3px_rgba(45,226,255,0.15)]"
          />
          <button
            type="button"
            onClick={() => setValue(randomHandle())}
            title="Suggest a handle"
            className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-white/60 transition hover:bg-white/10 hover:text-white"
          >
            <GiPerspectiveDiceSixFacesRandom className="h-6 w-6" />
          </button>
        </div>
        <button
          onClick={save}
          disabled={!valid || busy || unchanged || !address}
          className="rounded-xl bg-gradient-to-r from-[#2de2ff] to-[#7a5cff] px-5 font-display font-bold uppercase tracking-wider text-[#0b0716] transition hover:brightness-110 disabled:opacity-40"
        >
          {busy ? "Confirm in wallet…" : compact ? "Save" : "Save handle"}
        </button>
      </div>
      <p className={`text-xs ${error ? "text-[#ff3b5c]" : "text-white/45"}`}>
        {error ?? (valid ? "Optional: you already have a handle. A custom one is stored on chain (one small transaction)." : "3 to 24 characters: letters, digits, _ . -")}
      </p>
    </div>
  );
}
