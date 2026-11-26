"use client";

// Fixed HUD bar: brand + network on the left, wallet dock (faucet, encrypted cUSDC balance decrypted
// locally on demand, player) and menu on the right. Same look as the home page: dark glass, cyan
// sight corners, display font, Gi icons.
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { GiCash, GiPadlock, GiPadlockOpen, GiPowerButton, GiWallet } from "react-icons/gi";
import { DarwinMark } from "@/components/brand/DarwinMark";
import { Corners, GLASS } from "@/components/game/Hud";
import { faucet, friendlyError } from "@/lib/chain/arena";
import { CHAIN, IS_LOCAL } from "@/lib/chain/config";
import { CONNECT_EVENT, useCusdcBalance, useInvalidate, useWallet } from "@/lib/chain/hooks";
import { prewarmArena } from "@/lib/chain/practiceBot";
import { useProfile } from "@/lib/store";

/** Petite action du dock (faucets) : icône + libellé, s'allume au survol */
function DockAction({
  onClick,
  disabled,
  title,
  color,
  icon,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  title: string;
  color: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="group flex items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 py-2 font-display text-[11px] font-bold uppercase tracking-[0.18em] transition hover:bg-white/[0.06] disabled:opacity-50 sm:px-3"
      style={{ color }}
    >
      <span className="text-base transition group-hover:scale-110" style={{ filter: `drop-shadow(0 0 6px ${color})` }}>
        {icon}
      </span>
      {children}
    </button>
  );
}

/** Random digits that roll while the relayer decrypts: the amount is "being unscrambled". */
function Scramble({ like }: { like?: number }) {
  const width = like === undefined ? 6 : like.toFixed(2).length;
  const [text, setText] = useState("");
  useEffect(() => {
    const roll = () =>
      setText(
        Array.from({ length: width }, (_, i) => (i === width - 3 ? "." : String(Math.floor(Math.random() * 10)))).join(""),
      );
    roll();
    const t = setInterval(roll, 70);
    return () => clearInterval(t);
  }, [width]);
  return <span className="opacity-80">{text}</span>;
}

/**
 * The cUSDC balance is encrypted on chain. Each stage says what is going on: locked (click to
 * reveal, explained on hover), waiting for the wallet signature, decrypting (rolling digits),
 * revealed.
 */
function BalanceChip({ balance, incoming }: { balance: ReturnType<typeof useCusdcBalance>; incoming: number | null }) {
  const { stage, value } = balance;
  // faucet claims in flight: the expected amount shows at once, the decryption confirms it
  const expected = incoming !== null && (stage === "ready" || stage === "decrypting") ? incoming : null;
  const label = {
    locked: "Encrypted",
    signing: "Sign in wallet",
    decrypting: "Decrypting",
    ready: "cUSDC",
    error: "Retry",
  }[stage];
  const tip = {
    locked: "Your cUSDC balance is encrypted on chain: nobody can read it, not even us. Click to decrypt it here in your browser, one free signature, no gas.",
    signing: "Confirm the decryption request in your wallet: a free signature, no transaction.",
    decrypting: "Zama's relayer is decrypting your balance for your eyes only…",
    ready: "Decrypted in your browser only. It stays encrypted on chain.",
    error: "Decryption failed or was refused. Click to try again.",
  }[stage];
  const clickable = stage === "locked" || stage === "error";
  return (
    <div className="group/bal relative">
      <button
        onClick={() => clickable && balance.reveal()}
        aria-label={tip}
        className={`flex flex-col rounded-xl px-3 py-1.5 text-left leading-none transition ${
          clickable ? "cursor-pointer hover:bg-[#ffc861]/10" : "cursor-default"
        }`}
      >
        <span
          className={`flex items-center gap-1 font-display text-[9px] font-semibold uppercase tracking-[0.25em] ${
            stage === "ready" ? "text-white/40" : stage === "error" ? "text-[#ff8aa0]" : "text-[#ffc861]/80"
          }`}
        >
          {stage === "ready" ? <GiPadlockOpen className="h-2.5 w-2.5" /> : <GiPadlock className="h-2.5 w-2.5" />}
          {expected !== null ? "Incoming" : label}
          {(expected !== null || stage === "signing" || stage === "decrypting") && (
            <span className="inline-flex gap-px">
              {[0, 1, 2].map((i) => (
                <span key={i} className="animate-pulse" style={{ animationDelay: `${i * 200}ms` }}>.</span>
              ))}
            </span>
          )}
        </span>
        <span className="mt-1 flex min-w-[3.6rem] items-center gap-1.5 font-display text-base font-bold tabular-nums text-[#ffc861] drop-shadow-[0_0_8px_#ffc86166]">
          {expected !== null ? (
            <span className="animate-pulse text-[#3dff8a] drop-shadow-[0_0_8px_#3dff8a88]">{expected.toFixed(2)}</span>
          ) : stage === "ready" ? (
            value!.toFixed(2)
          ) : stage === "decrypting" ? (
            <Scramble like={value} />
          ) : stage === "signing" ? (
            <span className="animate-pulse">••••</span>
          ) : (
            <>
              <span>••••</span>
              <span className="rounded-md border border-[#ffc861]/50 bg-[#ffc861]/15 px-1.5 py-0.5 text-[8px] uppercase tracking-[0.2em] text-[#ffc861] group-hover/bal:bg-[#ffc861] group-hover/bal:text-[#120a24]">
                {stage === "error" ? "Retry" : "Reveal"}
              </span>
            </>
          )}
        </span>
      </button>
      {/* Explanation on hover, and kept open while the player has something to do */}
      <div
        className={`pointer-events-none absolute right-0 top-full z-50 mt-3 w-64 rounded-xl border border-[#ffc861]/30 bg-[#120a24]/95 p-3 text-xs leading-relaxed text-white/80 shadow-[0_0_24px_#ffc86122] backdrop-blur transition ${
          stage === "signing" ? "opacity-100" : "opacity-0 group-hover/bal:opacity-100"
        }`}
      >
        {tip}
      </div>
    </div>
  );
}

const FAUCET_CUSDC = 1000;

export function TopBar() {
  const { isConnected, wrongChain, connect, connectWith, wallets, walletName, switchChain, disconnect, connecting } = useWallet();
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    const open = () => setPicking(true);
    window.addEventListener(CONNECT_EVENT, open);
    return () => window.removeEventListener(CONNECT_EVENT, open);
  }, []);
  // the practice bot gets its gas and stake money while the player is still on the home page, so
  // it sits down in the same block as the player's stake
  useEffect(() => {
    if (isConnected && !wrongChain) void prewarmArena();
  }, [isConnected, wrongChain]);
  const { me } = useProfile();
  const balance = useCusdcBalance();
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const toast = (text: string, ok: boolean) => {
    setNote({ text, ok });
    setTimeout(() => setNote((n) => (n?.text === text ? null : n)), ok ? 4500 : 9000);
  };

  // Faucet: each click shows +1000 at once (expected balance), the claim lands in a few seconds and
  // the decrypted amount takes over once it has caught up. Clicks may stack.
  const [incoming, setIncoming] = useState<number | null>(null);
  useEffect(() => {
    if (incoming !== null && balance.value !== undefined && balance.value >= incoming - 1e-6) setIncoming(null);
  }, [incoming, balance.value]);
  const claim = async () => {
    const known = balance.value !== undefined;
    if (known) setIncoming((t) => (t ?? balance.value!) + FAUCET_CUSDC);
    else toast(`+${FAUCET_CUSDC} cUSDC on the way…`, true);
    try {
      await faucet();
      await invalidate();
      if (!known) toast(`+${FAUCET_CUSDC} confidential cUSDC in your wallet`, true);
    } catch (e) {
      setIncoming(null);
      toast(friendlyError(e), false);
    }
  };

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      await invalidate();
      if (done) toast(done, true);
    } catch (e) {
      toast(friendlyError(e), false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <header className="pointer-events-none fixed inset-x-0 top-0 z-30 flex items-center justify-between gap-3 px-4 py-4 sm:px-6">
      <BrandChip />

      <div className="pointer-events-auto flex items-center gap-2.5">
        {!isConnected ? (
          <button
            onClick={() => run(connect)}
            title="Connect an Ethereum wallet (Sepolia)"
            className="group relative overflow-hidden rounded-2xl bg-gradient-to-r from-[#ff3fb4] via-[#ff6a3d] to-[#ffc861] p-px shadow-[0_10px_30px_-10px_#ff3fb4]"
          >
            <span className="relative flex items-center gap-2 rounded-[15px] bg-[#120a24]/90 px-4 py-2.5 font-display text-sm font-bold uppercase tracking-widest transition group-hover:bg-transparent group-hover:text-[#1a0612]">
              <GiWallet className="text-lg text-[#ffc861] transition group-hover:text-[#1a0612]" />
              <span className="whitespace-nowrap sm:hidden">{connecting ? "…" : "Connect"}</span>
              <span className="hidden whitespace-nowrap sm:inline">{connecting ? "Connecting…" : "Connect wallet"}</span>
            </span>
          </button>
        ) : wrongChain ? (
          <div className="flex items-center gap-2">
            <button
              onClick={async () => {
                try {
                  await switchChain();
                } catch (e) {
                  toast((e as Error).message?.startsWith("Phantom") ? (e as Error).message : friendlyError(e), false);
                }
              }}
              title={walletName ? `Ask ${walletName} to switch to ${CHAIN.name}` : undefined}
              className={`${GLASS} rounded-2xl border-[#ff3b5c]/60 px-4 py-2.5 font-display text-sm font-bold uppercase tracking-widest text-[#ff8aa0]`}
            >
              <Corners color="#ff3b5c" />
              Switch to {CHAIN.name}
            </button>
            <button
              onClick={() => disconnect()}
              title={`Disconnect ${walletName ?? "this wallet"}`}
              aria-label="Disconnect"
              className={`${GLASS} grid h-[46px] w-[46px] place-items-center rounded-2xl text-[#ff3b5c] transition hover:border-[#ff3b5c]/60`}
            >
              <GiPowerButton className="text-lg" />
            </button>
          </div>
        ) : (
          <div className={`${GLASS} flex items-center rounded-2xl p-1`}>
            <Corners />
            <DockAction
              onClick={() => void claim()}
              title="1000 test cUSDC from the faucet's ready encrypted reserve, one confidential transfer. No limit: click as often as you like"
              color="#3dff8a"
              icon={<GiCash />}
            >
              <span className="hidden sm:inline">+{FAUCET_CUSDC} cUSDC</span>
            </DockAction>

            <span className="mx-1 h-7 w-px bg-white/10" />

            {/* Encrypted balance: one signature decrypts it in the browser */}
            <BalanceChip balance={balance} incoming={incoming} />

            <span className="mx-1 h-7 w-px bg-white/10" />

            {/* Player: click to disconnect */}
            <button
              onClick={() => disconnect()}
              title="Disconnect"
              className="group flex items-center gap-2 rounded-xl py-1.5 pl-1.5 pr-3 transition hover:bg-white/[0.06]"
            >
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-[#2de2ff] to-[#ff3fb4] p-px">
                <span className="grid h-full w-full place-items-center rounded-[7px] bg-[#120a24] font-display text-xs font-bold uppercase">
                  <span className="group-hover:hidden">{me.name.slice(0, 1)}</span>
                  <GiPowerButton className="hidden text-[#ff3b5c] group-hover:block" />
                </span>
              </span>
              <span className="hidden font-display text-sm font-bold tracking-wide md:inline">{me.name}</span>
            </button>
          </div>
        )}

        {/* Wallet picker: every wallet the browser announces (EIP-6963) */}
        {picking && !isConnected && (
          <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4 backdrop-blur-sm" onClick={() => setPicking(false)}>
            <div className={`${GLASS} arena-pop relative w-full max-w-sm rounded-3xl p-6`} onClick={(e) => e.stopPropagation()}>
              <Corners />
              <div className="font-display text-xs font-bold uppercase tracking-[0.3em] text-[#2de2ff]">Ethereum {CHAIN.name}</div>
              <h2 className="mt-1 font-display text-2xl font-bold uppercase">Pick a wallet</h2>
              <div className="mt-4 space-y-2">
                {wallets.length === 0 && <p className="text-sm text-white/60">No browser wallet found. Install MetaMask or Rabby.</p>}
                {wallets.map((w) => (
                  <button
                    key={w.id}
                    onClick={async () => {
                      setPicking(false);
                      await run(() => connectWith(w.id));
                    }}
                    className="flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-left font-display font-bold tracking-wide transition hover:border-[#2de2ff]/60 hover:bg-white/[0.08]"
                  >
                    {w.icon ? <img src={w.icon} alt="" className="h-7 w-7 rounded-lg" /> : <GiWallet className="h-7 w-7 text-[#ffc861]" />}
                    {w.name}
                  </button>
                ))}
              </div>
              <p className="mt-4 text-xs text-white/45">Phantom reaches Sepolia only with Testnet mode on (Settings, Developer settings). MetaMask and Rabby work as is.</p>
            </div>
          </div>
        )}

        {/* Faucet and wallet messages */}
        {note && (
          <div
            role="status"
            className={`arena-pop absolute right-4 top-[76px] max-w-xs rounded-xl border px-4 py-2.5 font-display text-xs font-semibold backdrop-blur-xl sm:right-6 ${
              note.ok ? "border-[#3dff8a]/50 bg-[#0b1a12]/90 text-[#3dff8a]" : "border-[#ff3b5c]/50 bg-[#1a0b12]/90 text-[#ff8aa0]"
            }`}
          >
            {note.text}
          </div>
        )}

        {/* Menu */}
        <Link
          href="/menu"
          title="Menu"
          aria-label="Menu"
          className={`${GLASS} group grid h-[46px] w-[46px] place-items-center rounded-2xl transition hover:border-[#2de2ff]/40`}
        >
          <Corners />
          <span className="flex flex-col items-end gap-[5px]">
            <span className="h-0.5 w-5 rounded-full bg-white transition-all group-hover:bg-[#2de2ff]" />
            <span className="h-0.5 w-3.5 rounded-full bg-[#2de2ff] shadow-[0_0_6px_#2de2ff] transition-all group-hover:w-5" />
            <span className="h-0.5 w-5 rounded-full bg-white transition-all group-hover:bg-[#2de2ff]" />
          </span>
        </Link>
      </div>
    </header>
  );
}

/** Marque : au survol le D tremble, fonce jusqu'au bout de la box et efface le texte ; il revient en sortie. */
function BrandChip() {
  const box = useRef<HTMLAnchorElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const [phase, setPhase] = useState<"idle" | "in" | "out">("idle");

  const enter = () => {
    const m = mark.current?.getBoundingClientRect();
    const t = text.current?.getBoundingClientRect();
    if (m && t) box.current?.style.setProperty("--dash", `${t.right - m.right}px`);
    setPhase("in");
  };

  return (
    <Link
      ref={box}
      href="/"
      onMouseEnter={enter}
      onMouseLeave={() => setPhase((p) => (p === "idle" ? p : "out"))}
      data-dash={phase}
      className={`${GLASS} darwin-chip group pointer-events-auto flex items-center gap-3 overflow-hidden rounded-2xl py-2 pl-3 pr-2 transition hover:border-[#2de2ff]/40`}
    >
      <Corners />
      <span ref={mark} className="darwin-mark relative z-10 block" onAnimationEnd={() => phase === "out" && setPhase("idle")}>
        <span className="darwin-trail pointer-events-none absolute right-full top-1/2 h-5 w-28" />
        <DarwinMark className="relative h-6 w-auto drop-shadow-[0_0_8px_#2de2ff99]" />
      </span>
      <span ref={text} className="darwin-text flex items-center gap-3">
        <span className="hidden whitespace-nowrap font-display text-sm font-bold uppercase italic leading-none tracking-wider min-[420px]:inline">
          Darwin <span className="bg-gradient-to-r from-[#2de2ff] via-[#ff3fb4] to-[#ffc861] bg-clip-text text-transparent">Arena</span>
        </span>
        <span className="hidden items-center gap-1.5 rounded-lg border border-white/10 bg-black/40 px-2 py-1 font-display text-[10px] font-semibold uppercase tracking-[0.22em] text-white/60 sm:flex">
          On Zama <span className="text-[#2de2ff]">{IS_LOCAL ? "Local" : "Sepolia"}</span>
        </span>
      </span>
    </Link>
  );
}
