# Findings

Issues found while running Darwin Arena on Sepolia and locally, and how each was fixed. The
on-chain test battery report is at the end.

## Integration findings

| # | Finding | Where | Fix |
| - | ------- | ----- | --- |
| F1 | `submitBasket` ran out of gas on Sepolia with the bare `eth_estimateGas` (gasUsed == gasLimit). The cost of an FHE transaction depends on the state it lands on: the second basket also starts the duel, a checkpoint may cross a FREEZE split. | Sepolia | Gas limit = 2x estimate (capped at the 16M per-tx limit) in the keeper, bot and front. Unused gas is not charged. |
| F2 | Public RPC nodes behind a load balancer return stale nonces and stale views (`nonce too low`, `historyOf` empty right after a join). | Sepolia, public RPC | No provider caching/batching; long-running signers track nonces locally and resync after a failure; ids are read from receipts, not views. |
| F3 | A stale `openMatchOfTable` read made the bot call `joinTable` on a seat already taken, which *opened* a new match instead of joining. | Sepolia | The bot inspects its receipt; if it emitted `MatchCreated` it withdraws that match with `cancel`. |
| F4 | A rebalance decided a few seconds before a mutation's scheduled time landed after it and reverted with `MutationPending` (the contract refuses rebalances while a due mutation is unapplied, which keeps checkpoints monotonic). | Sepolia | Front, bot and e2e lock rebalances 30 s before each mutation; the UI explains why. |
| F5 | Right after `settle`, a stale view returned zero outcome handles and the keeper's public decryption failed once. | Sepolia | The keeper waits for non-zero handles (retries next tick). |
| F6 | Pyth Hermes now requires an API key and the Pyth Sepolia feeds are not refreshed. | Design | Round-based `ArenaPriceOracle` fed by the keeper from public market data; every asset keeps its Pyth feed id as reference. |
| F7 | A local hardhat node only mines on transactions, so chain time froze between transactions and the bot never saw its join delay elapse. | Local | The keeper mines an empty block per tick on localhost. |
| F8 | The FHEVM mock client imports the Node build of the relayer SDK (`fs`), which breaks the browser bundle; wagmi's connector barrel pulled optional SDKs. | Front, local | Webpack alias to the web build + `initSDK()` before creating the mock; `injected` imported from `@wagmi/core`. |
| F9 | `ERC7984.confidentialTransferFrom` moves 0 instead of reverting on insufficient balance, so an unfunded player could take a seat for free. | Design | The arena keeps the encrypted transferred amount and an encrypted `funded` flag; an unfunded match is voided and refunds exactly what was paid. Covered by tests. |
| F10 | `FHE.asEuint32(0)` trivial encryptions return the same handle within a transaction, so both players were allowed on the same zero score handle at duel start (harmless: it is zero). | Tests | Score handles are re-created at the first checkpoint; the ACL test checks after a checkpoint. |
| F11 | Right after `revealMutation`, the relayer can answer "handle is not allowed for public decryption" for a few seconds: the gateway has not yet seen the ACL change. | Sepolia battery | The keeper simply retries on its next tick (4 s); the applied mutation is still bound to the committed handle by the KMS proof. |
| F12 | Keeper logs showed `execution reverted (unknown custom error)` when a step raced a stale view, which made runs hard to audit. | Sepolia battery | Custom errors are decoded with the arena ABI in logs (e.g. `MutationNotDue(5, 1)`). |
| F13 | The battery's rebalance window (only between 75 s and 105 s) was too narrow once 8 duels shared one keeper: the first mutation often landed after 105 s, so no rebalance was sent (0 in the first full run). | Sepolia battery | Rebalances are attempted in both quiet windows (after the 1st and 2nd mutations, up to 35 s before the next one); a dedicated rebalance wave was run. |

| F14 | With 8 concurrent duels on one keeper, mutations land 30 to 60 s after their schedule (reveal, relayer public decryption, apply), which shortens the rebalance windows: in the rebalance wave only 6 of 16 requested rebalances found a window. | Sepolia battery | Documented; the front shows when rebalances unlock. Next step: shard matches across several keepers or let players apply due mutations themselves (the call is permissionless). |
| F15 | The battery read a balance "before" a duel while the RPC still showed the pre-bankroll state, reporting a +1000 cUSDC delta on a cancelled match (a measurement artefact; the refund itself was correct). | Sepolia battery | "Before" balances are also read once the RPC view has settled. |
| F16 | The headless browser round against the hosted app hung at the first signature: Chrome's Local Network Access checks block a public https page from calling the localhost signer proxy used as test wallet (a real wallet extension is not affected). Port 8546 was also taken by another local node. | e2e harness | The test browser disables those checks; the proxy listens on 127.0.0.1:8547 and answers private-network preflights. |
| F17 | While a match was settled but not yet finalized, the result's share card already said "Extinct" (it read the not-yet-known outcome as a loss), and the e2e script took that line for the verdict. | Hosted app, Sepolia | The card says "Verdict pending" until finalization; the e2e waits for the exact verdict headline. |
| F18 | The battery re-read a finalized match from a lagging RPC node and saw outcome 0 (DRAW) for match #47 that the keeper had finalized as A wins; the payout check then failed (a measurement artefact). | Sepolia battery 2 | The outcome is read from the same view that shows the match finalized. |
| F19 | The keeper's price push still used a raw `tx.wait()`: one transaction dropped by the public RPC left a nonce gap, 8 later transactions queued behind it and the keeper froze for 13 min, so wave 2 of battery 2 timed out. | Sepolia battery 2 | The push goes through `send` (3 min receipt timeout), the gaps were filled, and `npm run sweep` finished every escrowed match of that deployment. |
| F20 | The Pyth API key is only entitled to some feeds (ETH/USD, WBTC/USD answer 200; ZAMA, XAUT, PENDLE, GBP answer 403 "Not entitled"). | Pyth | `pushPyth` takes Pyth-verified prices where available (`pythMask`) and bounded fallback prices for the rest; the route skips non-entitled feeds. |
| F21 | Live play (matches #39, #40): mutations landed 45 to 70 s late. The browser autopilot waited 20 s before revealing and 20 s more before applying, for a server keeper that does not run. Measured on chain afterwards: the reveal lands one block after the due time, the KMS public decryption plus `applyMutation` take about 48 s. | Hosted app, real wallet | No grace in the browser (PR #29); the remaining ~48 s are the KMS round trip, shown in the feed as "Mutation is due: decrypting it on chain". |
| F22 | The rebalance window between two mutations was about 5 s, too short to sign. | Hosted app | Guard 30 s to 12 s, visible countdown, a rebalance can be prepared at any time and is queued until the mutation lands, a late one is re-queued (PRs #30, #33). |
| F23 | The live score jumped by 0.3 % at second zero and at each checkpoint: Binance prices were compared with oracle prices, and a fallback asset's oracle price was still catching up with the market. Scores showed one decimal while a duel moves tenths of a percent. | Hosted app | Live segment measured market-to-market from Binance 1 s candles at the checkpoint, oracle pushed while waiting for a rival, two decimals everywhere (PRs #29, #31). |
| F24 | The autopilot repeated `applyMutation` on a stale poll of the match: a second 30 s KMS round trip that blocked the price pushes (a 46 s old round). | Hosted app | Each duty is done once per match state (PR #33). |
| F25 | UX: the lock button fell back to "Encrypt & lock" after signing; the lobby promised a bot that never comes by itself; the result screen was in the template's grey style and showed 0.000 % while the verdict was decrypted; rebalance times in the feed followed the clock. | Hosted app | Fixed in PRs #32 and #33. |
| F26 | Measured: a mutation revealed at its time fires about 60 s late (12 s reveal block, ~30 s KMS public decryption, 12 s apply). | Hosted app | Contract v6: mutations are revealed `revealLead` (40 s) ahead, announced to both players with a countdown, and applied at their time. Match #1 on arena `0x0189…31Ad`: revealed at +24 s, applied 12 s after the due second (one block). |
| F27 | Summoning the practice bot took ~60 s (faucet, approval, name and seat, one block each, after the click). | Hosted app | The bot prepares in the background from the lobby; summoning it is one joinTable (~18 s including the 3-2-1 intro in match #1). |
| F28 | A source switch moved a price by 10 %: the oracle uses any fresh Pyth price on the Pyth contract (a third party had updated GBP/USD, 1.303), while our fallback copied Binance GBPUSDT (1.18). The practice bot, holding ctGBP, won match #1 with +1.56 % in a flat market. | Match #1, arena v6 | Fallback rounds move the last oracle price by the market's return since that round instead of copying a market level. The ops keeper (`ops/src/prices.ts`) still uses levels; it is not running in the serverless setup. |

## Serverless play (nothing running on our side)

With the keeper and bot stopped for the deployment under test, a headless browser played full
rounds on Sepolia against the **in-browser practice bot**, the player's browser doing every keeper
duty (autopilot) and pushing the prices:

| Run | Where | Result |
| --- | --- | --- |
| Production build, local server | `next start` with `PYTH_API_KEY` | practice bot offered at 2 min, matched, both baskets encrypted in 16 s, Pyth rounds pushed by the browser (ETH, WBTC verified), 3 mutations revealed and applied with KMS proofs by the autopilot, settled and finalized by the autopilot: SURVIVED +9.50 cUSDC, 0 console errors (match #1) |
| **Hosted** | https://darwin.market/arena-zama | same flow end to end: SURVIVED (-0.146 % vs -0.151 %), +9.50 cUSDC, "Mint this basket" offered, 0 console errors |

## On-chain test battery (Sepolia)

`ops/src/battery.ts` on the live deployment (arena `0x39F04427085651Cbd4dC902F0b6C127B0A1e19dB`,
stakes in Zama's cUSDCMock), 16 fresh players + 1 unfunded wallet, keeper running without the bot.
Each duel is checked end to end: outcome vs scenario, and both players' cUSDC balances
**user-decrypted** before and after against the exact expected payout (winner +0.9 x stake, loser
-stake, draw and void 0). Winners then mint their basket as Zama confidential tokens.

**Full run (4 waves of 8 concurrent duels + a cancelled open match): 33 / 33 PASS.**

| Metric | Value |
| --- | --- |
| Duels | 33 (32 played across tables 1 / 5 / 20 cUSDC + 1 cancelled open match) |
| Outcomes | 17 A wins, 11 B wins, 3 draws, 1 void |
| Scenario checks | forfeit A / forfeit B, nobody drafting (draw), identical baskets x2 (draw), invalid basket A / B (loses), unfunded seat (void, refunds), cancelled open match (refund): all PASS |
| Payout checks | 33 / 33 exact (decrypted balances) |
| Mutations applied | 87 (28 DOUBLE, 27 FREEZE, 32 SWAP), all with on-chain KMS proof checks |
| Baskets minted | 26 (every winner of a played duel), real confidential transfers of the six tokens |
| Concurrency | 8 duels in parallel per wave, one keeper |
| Duel wall time | 195 s (forfeit) to 688 s, typically 8 to 10 min including draft, settle and finalize |
| Sepolia ETH | 0.36 ETH spent by the deployer (mostly gas sent to the 17 wallets), 4.67 left |

**Rebalance wave (8 concurrent duels, both players asked to rebalance): 8 / 8 duels PASS** with
exact decrypted payouts, 6 encrypted rebalances landed, 24 mutations, 8 baskets minted. The
cancelled-match check in that run failed on a stale "before" read (F15), not on the refund.

**Browser round on the hosted app** (https://darwin.market/arena-zama, Sepolia, test wallet via
`e2e/signer-proxy.mjs`): connect, faucet, balance decrypted, join, bot matched, encrypted draft,
live duel with 3 SWAP mutations and a bot rebalance, settle; 0 console errors (match #43).

**Second full run (new gamer handles, 33 duels on the previous arena `0x39F0…19dB`): 22 / 33 PASS.**
All 11 failures trace to the keeper freeze (F19) and the stale outcome read (F18), not to the
contracts: 5 wave-2 duels timed out while the keeper was frozen, then reached exactly the expected
outcomes once it resumed (#53 draw, #54 B wins, #55 A wins, #59 draw, #60 void); #47 was a stale
read of an A win; the wave-3 "payout mismatch" draws were measured while the delayed wave-2
refunds landed on the same wallets (no price rounds while the keeper was frozen, hence draws).
Afterwards every match of that arena is finalized (73) or cancelled (3): no stake left in escrow.
Fixes: F18 and F19 above.

**Third full run, current deployment** (arena `0xfa19…0F07`, Pyth oracle, fixed keeper, gamer
handles): **34 / 34 PASS**, including the new **join race** (two players join the same waiting
match at the same instant: exactly one fills it, the other transparently opens a new match and
withdraws it, the original match draws by timeout, every stake refunded) and the cancelled open
match. Outcomes: 12 A wins, 16 B wins, 4 draws, 1 void; 87 mutations (35 DOUBLE, 33 FREEZE,
19 SWAP) with KMS proofs; price rounds posted as Pyth updates (ETH, WBTC verified, others bounded);
26 baskets minted. No rebalance found a window under 8 concurrent duels (F14; covered by the
dedicated rebalance wave above). Deployer balance after all runs: 4.66 SepETH.

Raw results: `ops/battery-results/`.

## F29: a one minute race on Sepolia (contract v7)

Sepolia mines a block every 12 s and the KMS needs about 30 s for a public decryption, so a
mutation revealed at its time landed 45 s+ late, and the v6 telegraph (reveal 40 s ahead) cannot
fit a mutation at 0:15. v7 draws the three mutations at the join (encrypted), makes all of them
publicly decryptable in the transaction that locks the second basket, and starts the clock after a
15 s starting grid: the KMS works during the grid, the mutations are announced together early in
the race and applied at 0:20 / 0:35 / 0:50 (the score is checkpointed at the scheduled time, so a
late apply stays exact). Scores count from the green light (grid price moves skipped), and a
rebalance is no longer locked while a due mutation waits for its proof: with a mutation every
15 s that lock closed most of the race. The pending mutation then counts from the rebalance
checkpoint, the same shift for both players.

## F30: mutations land in the first block past their time

Measured on Sepolia with the v7 contract (battery runs, keeper and autopilot share the logic):

- The KMS publicly decrypts the three mutations about 5 s after the lock: 10 s before the green light.
- Late applies had four causes, fixed one by one:
  1. Price pushes waited for their block before the apply. Now duties go first, and no push is made right before a due mutation.
  2. The keeper's clock was the latest block, up to 12 s behind. It now uses the wall clock.
  3. Sepolia's suggested tip is 2 wei, so transactions sat out blocks. The tip is now 0.1 gwei.
  4. The gas estimate ran on a public node that had not yet seen the previous apply. It failed, and the retry missed a block. `applyMutation` now uses fixed gas.
- Blocks sit on a fixed 12 s slot grid. Each mutation is now sent 8 s before the first slot at or after its time.
- Result (duels #49, #50): 0:20 -> 0:21, 0:35 -> 0:45, 0:50 -> 0:57, each in the first block past its time. On screen a decrypted mutation fires at its exact time; the contract counts it from there.

## F31: one signature per match (contract v8)

A first game used to cost nine prompts:
- network switch
- faucet
- operator approval
- session-key gas
- handle
- stake
- basket
- decryption signature
- rebalances

A player who signed the basket late lost by forfeit (race #52).

v8 cuts a match down to a single prompt, the stake:

- **Stake:** `confidentialTransferAndCall(arena, encryptedStake, proof, abi.encode(table, delegate))` on Zama's cUSDCMock (its implementation exposes it). There is no operator approval. The arena's `onConfidentialTransferReceived` seats the player. A transfer that is not exactly the stake is refunded by the token and leaves the seat unfunded.
- **Delegate:** the delegate key lives in the player's browser. It may submit the basket, rebalance, leave an open table, and decrypt the player's weights and score (ACL), signing its own decryption session.
- **Test gas** for the browser keys comes from a server drip (`/api/gas`).
- **Faucet:** it gets `claimFor`, so the "+100 cUSDC" button costs no prompt either.
- **Handle:** a default handle is derived from the address.
- **Practice bot:** it stakes with the same transfer-and-call.

What still asks the wallet:
- connecting it;
- decrypting the cUSDC balance, which the token's ACL only grants the holder;
- minting a won basket.

## F32: a race with no price round

Live test, v8 race #3: dead heat at 0.000 % vs 0.000 %, while the live estimate showed +0.030 %.

The autopilot skipped price pushes whenever a mutation was near. With a mutation every 15 s, that covered the whole minute: no oracle round landed inside the race, so the chain measured both scores between one and the same round.

Fix:
- a push is now skipped only when the next mutation must be sent within the push's own block;
- during a race the oracle is refreshed as often as its public spacing allows (20 s).

The keeper got the same rule.
