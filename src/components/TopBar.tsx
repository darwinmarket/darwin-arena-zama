"use client";

// Fixed elements of the reference: "GAME MODE" chip top left, burger (menu) top right, plus the
// wallet: connect, network check, encrypted cUSDC balance (decrypted locally on demand) and faucet.
import Link from "next/link";
import { useState } from "react";
import { GiPadlock, GiPadlockOpen } from "react-icons/gi";
import { faucet, friendlyError } from "@/lib/chain/arena";
import { CHAIN, IS_LOCAL } from "@/lib/chain/config";
import { useCusdcBalance, useInvalidate, useWallet } from "@/lib/chain/hooks";
import { useProfile } from "@/lib/store";

export function TopBar() {
  const { isConnected, wrongChain, connect, switchChain, disconnect, connecting } = useWallet();
  const { me } = useProfile();
  const balance = useCusdcBalance();
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await invalidate();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <header className="fixed inset-x-0 top-0 z-30 flex items-center justify-between px-6 py-4">
      <Link href="/" className="rounded-xl bg-black/50 px-3 py-2 text-xs font-black uppercase">
        Darwin Arena <span className="ml-1.5 text-neutral-400">on Zama · {IS_LOCAL ? "Local" : "Sepolia"}</span>
      </Link>
      <div className="flex items-center gap-3">
        {error && <span className="max-w-xs truncate text-xs text-[#ff3b5c]" title={error}>{error}</span>}
        {!isConnected ? (
          <button onClick={() => run(connect)} className="rounded-xl bg-black/50 px-4 py-2 text-sm font-black">
            {connecting ? "Connecting…" : "Connect wallet"}
          </button>
        ) : wrongChain ? (
          <button onClick={() => run(switchChain)} className="rounded-xl bg-[#ff3b5c]/80 px-4 py-2 text-sm font-black">
            Switch to {CHAIN.name}
          </button>
        ) : (
          <>
            <button
              disabled={busy}
              onClick={() => run(faucet)}
              className="rounded-xl border border-white/20 bg-black/50 px-3 py-2 text-xs font-black uppercase disabled:opacity-50"
              title="Mint test USDC and wrap it into Zama's confidential cUSDCMock"
            >
              {busy ? "…" : "+100 cUSDC"}
            </button>
            <button
              onClick={() => (balance.revealed ? undefined : balance.reveal())}
              className="flex items-center gap-2 rounded-xl bg-black/50 px-4 py-2 text-sm font-black"
              title={balance.revealed ? "Decrypted in your browser" : "Your balance is encrypted on chain: sign once to decrypt it locally"}
            >
              {me.name}
              <span className="flex items-center gap-1 text-white/60">
                {balance.revealed ? <GiPadlockOpen className="h-3.5 w-3.5" /> : <GiPadlock className="h-3.5 w-3.5" />}
                {balance.revealed
                  ? balance.error
                    ? "decrypt failed"
                    : balance.value === undefined
                      ? "decrypting…"
                      : `${balance.value.toFixed(2)} cUSDC`
                  : "•••• cUSDC"}
              </span>
            </button>
            <button onClick={() => disconnect()} className="rounded-xl bg-black/50 px-2 py-2 text-xs text-white/50" title="Disconnect">
              ⏏
            </button>
          </>
        )}
        <Link href="/menu" className="rounded-xl bg-black/50 px-3 py-2 text-xl" title="Menu">
          ☰
        </Link>
      </div>
    </header>
  );
}
