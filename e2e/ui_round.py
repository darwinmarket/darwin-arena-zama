"""Headless browser round: connect, faucet, decrypt balance, join, draft, duel, result.

Local:   NEXT_PUBLIC_CHAIN=localhost dev server on :3041 + hardhat node + keeper/bot
         python e2e/ui_round.py --fast
Sepolia: e2e/signer-proxy.mjs on :8547 (+ keeper/bot, or --practice with nothing running)
         python e2e/ui_round.py --sepolia
Screenshots go to e2e/screens/.
"""
import json, os, sys, time, urllib.request
from playwright.sync_api import sync_playwright

SEPOLIA = "--sepolia" in sys.argv
RPC = "http://127.0.0.1:8547" if SEPOLIA else "http://127.0.0.1:8545"
URL = "https://darwin-arena-zama.vercel.app/play" if SEPOLIA else "http://localhost:3041/play"
CHAIN_HEX = "0xaa36a7" if SEPOLIA else "0x7a69"
FAST = "--fast" in sys.argv and not SEPOLIA
PRACTICE = "--practice" in sys.argv  # summon the in-browser practice bot instead of waiting for the ops bot

def rpc(method, params):
    req = urllib.request.Request(RPC, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(), headers={"content-type": "application/json"})
    return json.loads(urllib.request.urlopen(req).read())

ACCOUNT = rpc("eth_accounts", [])["result"][0] if SEPOLIA else "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc"
INJECT = """
(() => {
  const ACCOUNT = '%s';
  const listeners = {};
  async function rpc(method, params) {
    const r = await fetch('%s', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({jsonrpc:'2.0', id: Date.now(), method, params: params || []})});
    const j = await r.json();
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; e.data = j.error.data; throw e; }
    return j.result;
  }
  window.ethereum = {
    isMetaMask: true,
    request: async ({method, params}) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [ACCOUNT];
      if (method === 'eth_chainId') return '%s';
      if (method === 'net_version') return String(parseInt('%s'));
      if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
      if (method === 'wallet_requestPermissions' || method === 'wallet_getPermissions') return [{parentCapability:'eth_accounts'}];
      return rpc(method, params);
    },
    on: (e, cb) => { (listeners[e] = listeners[e] || []).push(cb); },
    removeListener: () => {},
  };
})();
""" % (ACCOUNT, RPC, CHAIN_HEX, CHAIN_HEX)

def log(*a): print(time.strftime("%H:%M:%S"), *a, flush=True)

os.makedirs("e2e/screens", exist_ok=True)
URL = os.environ.get("APP_URL", URL)

with sync_playwright() as p:
    # A public https app calling the localhost signer proxy is blocked by Chrome's Local Network
    # Access checks: the test browser disables them (real users have a real wallet extension).
    b = p.chromium.launch(
        headless=True,
        executable_path=os.environ.get("CHROMIUM") or None,
        args=["--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests"],
    )
    page = b.new_page(viewport={"width": 1400, "height": 1800})
    page.add_init_script(INJECT)
    errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto(URL)
    page.get_by_role("button", name="Connect wallet").click()
    page.get_by_role("button", name="+100 cUSDC").wait_for(timeout=20000)
    page.get_by_role("button", name="+100 cUSDC").click()
    time.sleep(25 if SEPOLIA else 4)
    page.get_by_role("button", name="•••• cUSDC", exact=False).click()
    time.sleep(4)
    page.screenshot(path="e2e/screens/01-lobby.png")
    log("topbar:", page.locator("header").first.inner_text().replace("\n", " | "))
    fm = page.get_by_role("button", name="Find a match for 5 cUSDC")
    if fm.count(): fm.click()
    if PRACTICE:
        page.get_by_role("button", name="Play the practice bot").wait_for(timeout=180000)
        log("practice bot offered")
        page.get_by_role("button", name="Play the practice bot").click()
    page.get_by_text("Build your basket").wait_for(timeout=180000)
    log("draft reached")
    for sym in ["cWETH", "cZAMA", "cXAUt"]:
        page.locator("button", has_text=sym).filter(has_text="Volatility").first.click()
    page.screenshot(path="e2e/screens/02-draft.png")
    page.get_by_role("button", name="Encrypt & lock basket").click()
    page.get_by_text("Live score").wait_for(timeout=240000)
    log("duel reached")
    time.sleep(6)
    page.screenshot(path="e2e/screens/03-duel.png")
    deadline = time.time() + 900
    shot = 4
    while time.time() < deadline:
        # the verdict headline (exact text), not the share card's "Survived vs ..." line
        if any(page.get_by_text(v, exact=True).count() for v in ("SURVIVED", "EXTINCT", "DRAW", "VOID")):
            break
        if FAST:
            rpc("evm_increaseTime", [10]); rpc("evm_mine", [])
        time.sleep(2)
        if int(time.time()) % 40 < 2:
            page.screenshot(path=f"e2e/screens/0{min(shot,8)}-progress.png"); shot += 1
    time.sleep(3)
    page.screenshot(path="e2e/screens/09-result.png", full_page=True)
    log("result:", page.locator("main").inner_text()[:400].replace("\n", " | "))
    log("console errors:", len(errors), errors[:8])
    b.close()
