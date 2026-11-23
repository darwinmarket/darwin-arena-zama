// wagmi configuration: a single chain (Sepolia, or the local hardhat node) and injected wallets.
import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { CHAIN, RPC_URL } from "./config";

export const wagmiConfig = createConfig({
  chains: [CHAIN],
  connectors: [injected()],
  transports: { [CHAIN.id]: http(RPC_URL) } as Record<typeof CHAIN.id, ReturnType<typeof http>>,
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
