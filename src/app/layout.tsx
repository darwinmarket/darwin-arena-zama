import type { Metadata } from "next";
import { Chakra_Petch } from "next/font/google";
import "./globals.css";
import { TopBar } from "@/components/TopBar";
import Script from "next/script";
import { ProfileProvider } from "@/lib/store";
import { Web3Providers } from "@/lib/chain/Providers";
import { RELAYER_SDK_URL } from "@/lib/chain/fhe";

// Typo display du jeu (titres, chiffres, boutons)
const display = Chakra_Petch({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--font-chakra" });

export const metadata: Metadata = {
  title: "Darwin Arena",
  description: "Only the fittest basket survives. Confidential 1v1 basket duels on the Zama Protocol.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={display.variable}>
      <body className="min-h-screen bg-[#0b0716] text-white antialiased">
        {/* Zama relayer SDK (encryption, user and public decryption on Sepolia) */}
        <Script src={RELAYER_SDK_URL} strategy="afterInteractive" />
        <Web3Providers>
          <ProfileProvider>
            <TopBar />
            <main className="mx-auto max-w-6xl px-4 pb-16 pt-24">{children}</main>
          </ProfileProvider>
        </Web3Providers>
      </body>
    </html>
  );
}
