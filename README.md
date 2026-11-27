# Darwin Arena on Zama: confidential 1v1 basket duels

> Only the fittest basket survives.

Darwin Arena is the game version of [Darwin](https://app.darwin.market) crypto baskets: two players
stake confidential USDC, each drafts a hidden basket of the **confidential tokens of the Zama
ecosystem** (cWETH, cWBTC, cZAMA, cXAUt, cPENDLE, ctGBP), and the basket that performs best over a
5-minute duel takes the pot. Random mutations (DOUBLE, FREEZE, SWAP) shake the duel, and each
player can rebalance twice.

Built on the **Zama Protocol (FHEVM)** for the Zama Developer Program, Season 5: Confidential Gaming.
Everything that would break the game if it were public is encrypted: baskets, rebalances, scores,
upcoming mutations, stakes and balances.

**Play it:** https://darwin.market/arena-zama (Sepolia)

- **Network**: Ethereum Sepolia (Zama Protocol testnet)
- **Stakes**: Zama's own `cUSDCMock` (ERC-7984), resolved and validated through Zama's Wrappers Registry
- **Front**: Next.js 15 + wagmi/viem + Zama relayer SDK
- **Contracts**: Solidity 0.8.27, `@fhevm/solidity` 0.11, OpenZeppelin confidential contracts 0.5

## Deployed contracts (Sepolia)

| Contract | Address | |
| --- | --- | --- |
| `DarwinArena` | [`0x34289d4d62212EAc2910A1613d57269287fDe22B`](https://sepolia.etherscan.io/address/0x34289d4d62212EAc2910A1613d57269287fDe22B) | the game |
| `ArenaPriceOracle` | [`0x399Deaef29FD65be8b8a229F23E9b5918a5557a6`](https://sepolia.etherscan.io/address/0x399Deaef29FD65be8b8a229F23E9b5918a5557a6) | round-based price feed: Pyth-verified rounds + bounded fallback |
| Pyth (Sepolia) | [`0xDd24F84d36BF92C65F92307595335bdFab5Bbd21`](https://sepolia.etherscan.io/address/0xDd24F84d36BF92C65F92307595335bdFab5Bbd21) | verifies the Hermes updates (Wormhole) |
| `ArenaFaucet` | [`0x578e16Dd9D005bF797771990E5feFD932901717f`](https://sepolia.etherscan.io/address/0x578e16Dd9D005bF797771990E5feFD932901717f) | one-click test stake: a confidential transfer out of a ready encrypted cUSDCMock reserve (10M, refills itself) |
| `BasketMinter` | [`0xCEe13Bc1D1fd050e1093a335A3330DED222BF84f`](https://sepolia.etherscan.io/address/0xCEe13Bc1D1fd050e1093a335A3330DED222BF84f) | winners mint their basket as confidential tokens |
| Stake token: Zama `cUSDCMock` | [`0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639`](https://sepolia.etherscan.io/address/0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639) | Zama's official confidential USDC (mock) |
| Zama Wrappers Registry | [`0x2f0750Bbb0A246059d80e94c454586a7F27a128e`](https://sepolia.etherscan.io/address/0x2f0750Bbb0A246059d80e94c454586a7F27a128e) | source of truth for confidential tokens |

Sources are verified on [Sourcify](https://sourcify.dev) (`npm run verify:sourcify` in `contracts/`).

## The basket universe: Zama confidential tokens

Every asset is an ERC-7984 confidential wrapper listed in Zama's Wrappers Registry and has a Pyth
reference feed. Addresses are checked on chain by `ops: npm run verify-assets` (all checks pass).

| Asset | On Sepolia | Mainnet confidential token | Pyth feed |
| --- | --- | --- | --- |
| cWETH | Zama `cWETHMock` [`0x4620…3158`](https://sepolia.etherscan.io/address/0x46208622DA27d91db4f0393733C8BA082ed83158) | `0xda93…4893` | ETH/USD |
| cWBTC | **mirror** [`0x5A3a…C09d`](https://sepolia.etherscan.io/address/0x5A3a7d3cFea35246BF8961134F80027DE1B4C09d) | `0xd86a…6B1d` | WBTC/USD |
| cZAMA | Zama `cZAMAMock` [`0xf2D6…fbFB`](https://sepolia.etherscan.io/address/0xf2D628d2598aF4eAF94CB76a437Ff86CA78FfbFB) | `0x80CB…8071` | ZAMA/USD |
| cXAUt | Zama `cXAUtMock` [`0xe4Fc…60C7`](https://sepolia.etherscan.io/address/0xe4FcF848739845BC81Dee1d5352cf3844F0a60C7) | `0x73cc…EEf1` | XAUT/USD |
| cPENDLE | **mirror** [`0x5461…dd9d`](https://sepolia.etherscan.io/address/0x5461781d4b3CdfB1A73F6a34bE963DD85F88dd9d) | `0x8900…B3df` | PENDLE/USD |
| ctGBP | Zama `ctGBPMock` [`0xfCE5…F7CC`](https://sepolia.etherscan.io/address/0xfCE5c7069c5525eF6c8C2b2E35A745bA20a2F7CC) | `0xa873…EDD9` | GBP/USD |

**Mirrors**: cWBTC and cPENDLE only exist in Zama's *mainnet* registry
(`0xeb5015fF021DB115aCe010f23F55C2591059bBA0`). We deploy faithful Sepolia equivalents built exactly
like Zama's Sepolia mocks: an underlying with the mainnet name, symbol and decimals (WBTC 8 decimals,
PENDLE 18 decimals) and a capped public `mint`, wrapped by the same OpenZeppelin `ERC7984ERC20Wrapper`
(6 decimals, `rate()` 100 and 1e12, matching mainnet). The other four are Zama's own contracts.

## How to play (judges)

1. Open https://darwin.market/arena-zama, connect a wallet on **Sepolia** (MetaMask / Rabby) with a little Sepolia ETH.
2. Click **+1000 cUSDC** (no limit): the faucet sends you 1000 cUSDCMock out of its ready encrypted reserve (one confidential transfer, a few seconds). Click
   the locked balance to decrypt it locally (one EIP-712 signature per day).
3. **Play** -> pick a table (1 / 5 / 20 cUSDC) -> **Race**. This is the **only signature of the
   match**: the stake is an encrypted `confidentialTransferAndCall` to the arena (no operator
   approval) that names a key in your browser as your delegate for the match. That key then locks
   your encrypted basket, rebalances and decrypts your own score with no wallet prompt. The
   practice bot takes the other seat in the same block (a human already waiting is joined instead).
4. **Draft** (90 s): pick 2 to 6 tokens, weights in 5 % steps summing to 100 %, **Encrypt & lock**.
5. **Race** (1 min, after a 15 s starting grid): your score is computed live; the rival's stays
   *Encrypted*. The three mutations were drawn encrypted when the match was made and become
   publicly decryptable when both baskets lock: the Zama KMS decrypts them during the grid, they
   are announced to both drivers at once and fire at 0:20, 0:35 and 0:50. Rebalance up to twice.
6. **Result**: the pot was already paid by encrypted transfers at the bell; the outcome and scores
   are publicly decrypted by the KMS and verified on chain, then ranks update. Winners can
   **Mint this basket** to receive it as real confidential tokens.
   **Verify on Etherscan** shows every step as events on the arena contract.

**Nothing has to run on our side.** If nobody joins within 10 s, the lobby offers **Play the
practice bot**: a real second player that runs in your browser with its own key (gas sent once from
your wallet, test cUSDC from the faucet), encrypts its own basket through the relayer and plays its
seat on chain. Every keeper duty is permissionless, and the browser's **autopilot** performs any
duty overdue by 20 s with its session key, without wallet pop-ups: fresh Pyth price rounds,
mutation reveal, mutation application with the KMS proof, settlement, finalization with the KMS
proof, draft timeouts. The ops keeper and bot are optional conveniences.

## Confidentiality design

*Would the game break if the state were public?* Yes, in four places, and each is encrypted:

| What | Why it must be private | How (FHEVM) |
| --- | --- | --- |
| **Baskets** | A visible basket is copied or counter-picked; the draft becomes "who submits last". | Six `externalEuint8` weights per player with an input proof (`FHE.fromExternal`), stored as `euint32`, ACL: contract + owner only. Never decrypted for anyone else, not even after the duel. |
| **Draft rules** | Rejecting an invalid basket would leak information about it. | Validity (sum = 20 units of 5 %, 2 to 6 non-zero legs) is computed on ciphertexts (`FHE.add`, `FHE.ne`, `FHE.eq`, `FHE.ge/le`, `FHE.and`) into an encrypted flag. An invalid basket loses at settlement; nobody learns it during the duel. |
| **Rebalances** | Seeing the new weights reveals the strategy shift. | A rebalance is a fresh encrypted basket; validity checked in FHE; an invalid one is silently ignored with `FHE.select`. The rival only sees *that* a rebalance happened. A frozen asset's weight is pinned on ciphertexts. |
| **Scores** | Live scores plus public prices let you solve for the rival's weights. | Encrypted accumulators `pos` / `neg` per player (`FHE.mul` encrypted weight x public return, `FHE.add`). Two unsigned accumulators avoid signed FHE arithmetic: `score = pos - neg`. Owner-decryptable only. |
| **Who leads** | A coarse signal keeps the duel tense without leaking margins. | At each mutation, an encrypted comparison `posA + negB > posB + negA` produces a lead code (`FHE.gt`, `FHE.select`) made publicly decryptable: one of {A, B, tie}, three times per duel. |
| **Mutations** | Known in advance, players would pre-load the doubled asset or dodge the frozen one. | Kind and asset drawn with the on-chain encrypted PRNG (`FHE.randEuint16` + `FHE.rem`) when the match fills, before any basket exists. Encrypted until their time, then `FHE.makePubliclyDecryptable` and applied with the KMS proof checked by `FHE.checkSignatures`. |
| **Mutation effects** | Applying DOUBLE / SWAP in clear would reveal weights. | DOUBLE multiplies an encrypted weight by a public factor; SWAP exchanges the two players' encrypted weight handles for one asset; FREEZE zeroes one asset's return over its window. |
| **Winner and payout** | Settlement must not wait on, or leak, intermediate values. | Winner chosen by encrypted comparison (`FHE.gt`) combined with the encrypted validity and funding flags; the pot is paid with encrypted amounts (`FHE.select`) via ERC-7984 `confidentialTransfer` *in the same transaction*. Money never waits for a decryption. |
| **Stakes and balances** | Bankrolls and winnings are private information. | Stakes in Zama's cUSDCMock (ERC-7984): balances and transfers are `euint64`. ERC-7984 moves 0 instead of reverting on insufficient balance, so the arena keeps the encrypted transferred amount and an encrypted `funded` flag: an unfunded seat voids the match and refunds exactly what was paid, without revealing any balance. |

What becomes public, and when:

| Data | Visibility |
| --- | --- |
| Table (stake size) | Public: it is the matchmaking key |
| Balances, stake transfers, payouts | Encrypted (ERC-7984), owner only |
| Basket weights (draft and rebalances) | Owner only, forever |
| Own score accumulators | Owner only |
| Lead code (A / B / tie) | Public at each of the 3 mutations |
| Mutation kind + asset | Encrypted until its scheduled time, then public with a KMS proof |
| Final outcome + final scores | Public at `finalize`, verified with a KMS proof (needed for ranks) |

A SWAP is a deliberate, symmetric information event: after a swap each player holds (and can
decrypt) the rival's former weight for one asset. It is part of the mutation's design.

### Mint this basket

The winner of a duel can **mint their basket as real confidential tokens**: `BasketMinter` sends
cWETH, cWBTC, cZAMA, cXAUt, cPENDLE and ctGBP (Zama's Sepolia wrappers and our mirrors) in the
proportions of the winner's final basket, worth about 10 USD at mint time. Each amount is
`FHE.mul(encrypted weight, public unit amount)` paid with an ERC-7984 `confidentialTransfer`: the
composition is never decrypted, not even by the minting. At `finalize`, the arena grants the minter
ACL on the winner's weights only (never the loser's). The reserves are funded by minting the
public underlyings and wrapping them into Zama's confidential tokens (`ops: npm run fund-minter`).

## Fairness and verifiability

- **Randomness**: mutations come from the FHEVM encrypted PRNG, drawn in the transaction that fills
  the match, before any basket exists. Nobody (players, keeper, deployer) can read them early; when
  they fire, the KMS decryption proof is verified on chain, so the applied mutation is provably the
  committed one.
- **Deterministic checkpoints**: a mutation checkpoint uses the last oracle round at or before its
  scheduled time, settlement the last round at or before the bell. Calling `settle` late changes
  nothing. A FREEZE that expires inside a segment splits it at `frozenUntil` exactly.
- **Permissionless lifecycle**: `revealMutation`, `applyMutation`, `settle`, `finalize`,
  `claimDraftTimeout` can be called by anyone. The keeper is a convenience.
- **Prices** (every round is tagged with its source, shown in the duel):
  1. **Pyth, trustless (primary)**: anyone can call `ArenaPriceOracle.pushPyth(updateData)`. The
     signed Hermes update is posted to Pyth's Sepolia contract (`0xDd24…bd21`, Wormhole-verified)
     and every asset with a fresh Pyth price takes it (`pythMask` records which). Assets whose
     feed is not covered by the API plan (today ZAMA, XAUT, PENDLE, GBP) take the caller's
     fallback price under the public bounds below. The players' browsers do it themselves when
     prices are stale; the Pyth API key stays on the server (`/api/pyth`, `PYTH_API_KEY`), and the
     route cannot forge prices because the Pyth contract verifies the signatures.
  2. **Keeper (optional)**: the ops keeper posts Pyth updates too, or market-data rounds as an
     authorised updater.
  3. **Public fallback (bounded)**: if Pyth is unavailable, `pushPublic` accepts public market
     prices from anyone, at most every 20 s, each within +/-1 % of the last round and within
     +/-5 % of the last Pyth round. *Trade-off*: in this mode players are semi-trusted price
     reporters inside those bounds; a dishonest player could nudge prices by up to 1 % per 20 s.
     It only exists so a duel never stalls; the UI shows when a round came from it.

## Game rules and scoring

- Tables: 1, 5 or 20 cUSDC. Winner takes 2 x stake x 95 % (5 % to the treasury). Draw: refund.
  Unfunded seat: void, refunds. Missing basket at the end of the draft: forfeit.
- Basket: 2 to 6 assets, weights in 5 % steps (units of 5 %, 20 units = 100 %).
- Score: for each segment between checkpoints, `sum(weight_units x multiplier x return_ppm)`,
  return clamped to +/-20 % per segment; percent = score / 200 000. Checkpoints happen at
  mutations, rebalances and settlement.
- Mutations at 1:00, 2:30, 4:00: DOUBLE (asset weight x2 for both), FREEZE (asset return frozen
  30 s), SWAP (players exchange their weight in an asset).
- Rebalances: 2 per player, locked while a mutation is about to fire or resolving.
- Ranks: +20 / -16 points, tiers Cell -> Darwinian (150 points per tier, 3 divisions).

## Architecture

```
            browser (Next.js)                         Sepolia
 ┌───────────────────────────────┐      ┌──────────────────────────────────────┐
 │ relayer SDK: encrypt inputs,  │ tx   │ DarwinArena ── FHE ops (coprocessor)  │
 │ user-decrypt own data,        ├─────►│   │  ├─ ERC-7984 cUSDCMock (Zama)     │
 │ public-decrypt beacons        │      │   │  └─ ArenaPriceOracle              │
 └───────────────────────────────┘      │ ArenaFaucet ─► USDCMock.mint + wrap  │
            ▲  Zama relayer / KMS       └──────────────────────────────────────┘
            │                                     ▲
 ┌──────────┴────────────────────────┐            │ tx
 │ ops/ keeper: prices, reveal/apply  ├────────────┘
 │ mutations (KMS proofs), settle,    │
 │ finalize. bot: an ordinary player  │
 └────────────────────────────────────┘
```

| Path | Content |
| --- | --- |
| `contracts/contracts/DarwinArena.sol` | matchmaking, encrypted draft, scoring, mutations, settlement, profiles |
| `contracts/contracts/ArenaPriceOracle.sol` | round-based price feed with `roundAtOrBefore` |
| `contracts/contracts/ArenaFaucet.sol` | mint public underlying + wrap to the player |
| `contracts/contracts/BasketMinter.sol` | winners mint their basket as confidential tokens (FHE amounts) |
| `contracts/contracts/tokens/` | `ConfidentialTokenWrapper` (OZ ERC-7984 wrapper) and `MintableERC20Mock` |
| `contracts/test/` | FHEVM-mock test suites + HCU budget |
| `ops/src/` | keeper, bot, setup, e2e round, on-chain battery, registry verification |
| `src/lib/chain/` | front adapter: config, FHE client, typed contract client, hooks |
| `src/components/play/` | Lobby, Draft, Duel, Result (original design, wired to the chain) |

## Running it

### Tests

```bash
cd contracts && npm install && npx hardhat test     # 97 passing
```

Suites: lobby, encrypted draft validity matrix and ACL isolation, homomorphic scoring, leader
beacon, each mutation, rebalances (valid, invalid, frozen, limit, pending mutation), draft timeouts,
cancellations, payouts and fees on every table, draws, invalid drafts, unfunded seats (void),
`finalize` proofs (forged values rejected), ranks and streaks, faucet/wrapper behaviour, basket
minting (proportional encrypted amounts, winner-only, once, minter ACL limited to the winner).

HCU budget (worst cases, limits 20M global / 5M depth per transaction):

| Transaction | Global HCU | Depth |
| --- | --- | --- |
| `joinTable` (fill + 3 encrypted mutation draws) | 4.29M | 0.60M |
| `submitBasket` | 2.05M | 0.84M |
| `applyMutation` (split checkpoint + beacon) | 9.18M | 1.37M |
| `rebalance` (split checkpoint + validation) | 10.96M | 1.02M |
| `settle` (split checkpoint + compare + 3 encrypted payouts) | 11.99M | 2.28M |

### Local (FHEVM mock)

```bash
cd contracts && npx hardhat node --network hardhat --no-deploy     # terminal 1
cd contracts && npm run deploy:localhost && npx hardhat deploy --network localhost --tags Mirrors && npm run export
cd ops && npm install && NETWORK=localhost npm run setup && NETWORK=localhost npm run keeper   # terminal 2
NETWORK=localhost FAST=1 npm run e2e                                 # scripted round vs the bot
NEXT_PUBLIC_CHAIN=localhost npm run dev -- -p 3041                   # front (repo root)
```

### Sepolia

```bash
cd contracts && KEEPER_ADDRESS=<keeper> npm run deploy:sepolia      # arena, faucet, oracle, mirrors, minter
cd ops && NETWORK=sepolia npm run setup          # gas for keeper + bot, oracle updater, bot bankroll
NETWORK=sepolia npm run fund-minter              # minter reserves: mint underlyings + wrap
NETWORK=sepolia npm run keeper                   # keeper + bot (ROLE=keeper or ROLE=bot to split)
NETWORK=sepolia npm run verify-assets            # registry checks
npm run dev -- -p 3041                           # front (defaults to Sepolia)
```

Keys are read from `~/.config/zama/{deployer,keeper,bot}.key` (or `DEPLOYER_KEY`, `KEEPER_KEY`,
`BOT_KEY`); they are never committed. `RPC_URL` overrides the public RPC.

### Hosting

The live front is a static Next.js build served at `darwin.market/arena-zama`, built with
`NEXT_PUBLIC_BASE_PATH=/arena-zama` (see `next.config.ts`); public files used in plain `<img>` /
`Image()` go through `src/lib/asset.ts` so they pick up the prefix. Locally the variable stays unset
and the app lives at `/`. Build-time variables (all public, no key in the front):

| Variable | Default | |
| --- | --- | --- |
| `NEXT_PUBLIC_BASE_PATH` | unset | `/arena-zama` for the hosted build |
| `NEXT_PUBLIC_CHAIN` | `sepolia` | `localhost` for the local FHEVM mock |
| `NEXT_PUBLIC_SEPOLIA_RPC` | `https://ethereum-sepolia-rpc.publicnode.com` | read RPC (writes go through the wallet) |
| `PYTH_API_KEY` | unset | **server-only** (API route `/api/pyth`); without it the browser uses the bounded public fallback |

Contract addresses come from `src/lib/chain/deployments.json` (committed); the relayer SDK is
loaded from Zama's CDN. No private key is ever needed by the hosted front.

## Browser end-to-end

`e2e/ui_round.py` (Playwright) plays a full round through the real UI with an injected test wallet:
connect, faucet, decrypt the balance, join, draft, duel, result. Locally it talks to the hardhat
node; on Sepolia it goes through `e2e/signer-proxy.mjs`, a local JSON-RPC proxy that signs with a
test key (`KEY_FILE=~/.config/zama/player.key node e2e/signer-proxy.mjs`).

## On-chain test battery

`ops/src/battery.ts` runs waves of concurrent duels on Sepolia with fresh funded players
(random baskets, rebalances, identical baskets, forfeits, nobody drafting, invalid baskets, an
unfunded seat, a cancelled open match, two players racing for the same seat) and verifies each
outcome and both players' **decrypted balances** against the expected payout. Latest run on the
current deployment: **34 / 34 duels pass**. A headless browser also played full rounds on the hosted
app with nothing running on our side (practice bot + autopilot). Results and fixes are in
[FINDINGS.md](FINDINGS.md).

## Limitations and next steps

- **Oracle**: keeper-fed (trusted for prices). With a Hermes API key the keeper could post Pyth
  updates instead.
- **Stake size** is public (tables are the matchmaking key); balances and transfers stay encrypted.
- **Unfunded seats** are detected at settlement (void + refunds). An early public check of the
  encrypted `funded` flag would shorten griefing.
- The keeper must run somewhere for prices, mutations and the bot opponent.
