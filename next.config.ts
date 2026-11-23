import type { NextConfig } from "next";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

// Served at darwin.market/arena-zama in production: the hosting build sets
// NEXT_PUBLIC_BASE_PATH=/arena-zama. Locally it stays unset and the app lives at /.
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || undefined;

const nextConfig: NextConfig = {
  basePath,
  webpack: (config, { isServer }) => {
    if (!isServer) {
      // The FHEVM mock client (local chain only) imports the Node build of the relayer SDK;
      // the browser gets the web build, which exposes the same helpers.
      config.resolve.alias = {
        ...config.resolve.alias,
        "@zama-fhe/relayer-sdk/node": require.resolve("@zama-fhe/relayer-sdk/web"),
      };
      config.resolve.fallback = { ...config.resolve.fallback, fs: false, path: false };
    }
    return config;
  },
};

export default nextConfig;
