# Darwin Arena on Zama: build plan

Darwin Arena is a 1v1 crypto-basket duel. This document is the working plan for the
on-chain version built on the Zama Protocol (FHEVM) and deployed to Sepolia.

## 1. Repository layout

| Path         | What                                                                     |
| ------------ | ------------------------------------------------------------------------ |
| `src/`       | Next.js 15 front (existing design kept, mocks replaced by an adapter)     |
| `contracts/` | Hardhat project (fhevm-hardhat-template conventions): Solidity + tests   |
| `ops/`       | Node/TS keeper: price feed, duel lifecycle triggers, bot opponent        |

## 2. Contracts

| Contract            | Role                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `ConfidentialUSDC`  | ERC-7984 test stablecoin (OpenZeppelin confidential contracts) with a rate-limited faucet |
| `ArenaPriceOracle`  | Round-based price feed for SOL, JUP, BONK, WIF, JTO, PYTH, pushed by a keeper             |
| `DarwinArena`       | Matchmaking, encrypted baskets, scoring, mutations, settlement, ranks and history         |

### Match lifecycle

```
joinTable(table) ──► Open ──(2nd player joins)──► Drafting ──(both baskets in)──► Live
                      │                              │                              │
                   cancel()                 claimDraftTimeout()        revealMutation / applyMutation (x3)
                      ▼                              ▼                     rebalance (max 2 / player)
                  Cancelled                       Settled ◄────────────────── settle()
                                                     │
                                         finalize(outcome, scores, KMS proof)
                                                     ▼
                                                 Finalized  (ranks, stats, history updated)
```

## 3. Confidentiality design

The question the judges ask: *would the game break if the state were public?* For a basket duel
the answer is yes, in three places:

1. **Baskets.** If the rival's weights are visible, the second mover copies the leader or
   counter-picks the exact opposite exposure. The draft becomes a game of "who submits last".
   Weights are therefore submitted as `externalEuint8[6]` with an input proof, stored as
   `euint32`, and never decrypted for anyone but their owner (ACL: contract + owner).
2. **Rebalances.** A rebalance is a fresh encrypted basket. The rival only learns that *a*
   rebalance happened (the transaction is public), not what changed.
3. **Mutations.** If DOUBLE / FREEZE / SWAP targets were known in advance, players would pre-load
   the doubled asset or dodge the frozen one. They are drawn with `FHE.randEuint16` when the
   match is filled, stay encrypted (only the contract has ACL), and are made publicly decryptable
   only once their scheduled time has passed. The KMS decryption proof is verified on-chain with
   `FHE.checkSignatures` before the mutation is applied, so anyone can verify that the mutation
   that fired is the one that was committed at match start.

What is computed homomorphically:

- **Draft validity** (3 to 5 legs, each 0..20 units of 5 %, sum = 20 units) is checked with
  encrypted comparisons. An invalid draft is *not* rejected (that would leak); it becomes an
  encrypted `valid=false` flag that makes the player lose at settlement. An invalid rebalance
  silently keeps the previous basket (`FHE.select`).
- **Scores.** Price returns are public (oracle). Each checkpoint adds `weight × return` into two
  unsigned encrypted accumulators per player, `pos` (gains) and `neg` (losses), which avoids
  signed arithmetic: `score = pos - neg`. DOUBLE applies a public multiplier to an encrypted
  weight; FREEZE zeroes one asset's return for 30 s; SWAP exchanges the two players' encrypted
  weight handles for one asset.
- **Winner.** `A wins ⇔ posA + negB > posB + negA`, an encrypted comparison.
- **Payouts.** The pot is paid with encrypted `FHE.select` amounts *in the same transaction* as
  the encrypted comparison: settlement never waits for a decryption to move money.
- **Funding.** ERC-7984 transfers never revert on insufficient balance (they move 0). The arena
  keeps the encrypted transferred amount and an encrypted `funded` flag; an unfunded match is
  voided and everyone gets back exactly what they paid, without ever revealing balances.

What becomes public, and when:

| Data                          | Visibility                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------- |
| Table (stake size)            | Public: it is the matchmaking key                                            |
| cUSDC balances and transfers  | Encrypted (ERC-7984), owner-decryptable only                                 |
| Basket weights                | Owner only, during and after the duel                                        |
| Own live score accumulators   | Owner only                                                                   |
| Leader at each mutation       | One public bit-ish value (A / B / tie) per mutation: tension without leakage |
| Mutation kind + asset         | Encrypted until its time, then publicly decrypted with an on-chain proof     |
| Final outcome + final scores  | Publicly decrypted with a KMS proof at `finalize` (needed for ranks)         |

A SWAP is a deliberate, symmetric information event: after a swap each player holds (and can
decrypt) the rival's former weight for one asset. That is part of the mutation's design.

## 4. Fairness

- Mutation randomness comes from the FHEVM on-chain encrypted PRNG (`FHE.randEuint16`), drawn
  in the transaction that fills the match, before any basket exists, and unknown to everyone
  (deployer, keeper, players) until reveal. The reveal is verifiable via the KMS proof.
- Checkpoint prices are deterministic: a mutation checkpoint uses the last oracle round at or
  before its scheduled time; settlement uses the last round at or before the duel end. Calling
  `settle` late does not change the result.
- Every lifecycle function after the join (`revealMutation`, `applyMutation`, `settle`,
  `finalize`, `claimDraftTimeout`) is permissionless. The keeper is a convenience, not a trust
  anchor, except for the price feed (documented trust assumption).

## 5. Prices

Same six assets as the front (SOL, JUP, BONK, WIF, JTO, PYTH). Pyth Hermes now requires an API
key and the Pyth Sepolia feeds are not reliably updated, so `ArenaPriceOracle` is a small
round-based oracle fed by the keeper from public market data (Binance, CoinGecko fallback).
The live chart in the front uses the same off-chain feed; the on-chain score uses snapshots.

## 6. Off-chain

- **Keeper** (`ops/`): pushes prices every ~20 s while a match is live, reveals and applies
  mutations, settles and finalizes matches.
- **Bot opponent**: joins any open match after a short delay, drafts a random valid basket
  (encrypted through the relayer exactly like a human), may rebalance once.
- **Front**: wagmi/viem on Sepolia, Zama relayer SDK for input encryption, user decryption
  (own basket, own score, own balance) and public decryption (mutations, leader, outcome).

## 7. Testing

Hardhat + FHEVM mock: draft validity matrix, scoring with positive/negative returns, each
mutation, rebalances (valid, invalid, frozen asset, limit), draft timeouts, cancellation,
unfunded players, draws, payouts and fees, finalize with proofs, access control, ranks.
