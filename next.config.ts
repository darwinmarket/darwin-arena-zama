import type { NextConfig } from "next";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

const nextConfig: NextConfig = {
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
