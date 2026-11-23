// Local JSON-RPC proxy that signs with a test key, so a headless browser can play on Sepolia:
// KEY_FILE=~/.config/zama/player.key node e2e/signer-proxy.mjs  (listens on :8546)
import http from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(new URL("../ops/package.json", import.meta.url));
const { Wallet, JsonRpcProvider, Transaction } = require("ethers");
const UP = process.env.UPSTREAM ?? "https://ethereum-sepolia-rpc.publicnode.com";
const provider = new JsonRpcProvider(UP, 11155111, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1 });
const key = readFileSync(process.env.KEY_FILE, "utf8").trim();
const wallet = new Wallet(key, provider);
let nonce = null;
async function handle({ method, params }) {
  if (method === "eth_accounts" || method === "eth_requestAccounts") return [wallet.address];
  if (method === "eth_chainId") return "0xaa36a7";
  if (method === "eth_sendTransaction") {
    const tx = params[0];
    const pending = await provider.getTransactionCount(wallet.address, "pending");
    nonce = nonce === null ? pending : Math.max(nonce, pending);
    const sent = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ?? 0, gasLimit: tx.gas, nonce: nonce++ });
    return sent.hash;
  }
  if (method === "eth_signTypedData_v4") {
    const typed = JSON.parse(params[1]);
    const types = { ...typed.types };
    delete types.EIP712Domain;
    return wallet.signTypedData(typed.domain, types, typed.message);
  }
  return provider.send(method, params ?? []);
}
http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") return res.end();
    const msg = JSON.parse(body || "{}");
    try {
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: await handle(msg) }));
    } catch (e) {
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: e.code === "CALL_EXCEPTION" ? 3 : -32000, message: e.shortMessage ?? e.message, data: e.data } }));
    }
  });
}).listen(8546, () => console.log("signer proxy on :8546 for", wallet.address));
