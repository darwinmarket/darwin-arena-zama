# Demo script (3 minutes)

Recording setup: browser at the app on Sepolia, wallet funded with Sepolia ETH, keeper + bot
running, a second tab on the arena contract's Etherscan events page. Pre-claim the faucet once so
the balance is non-zero.

| Time | Screen | Voice-over |
| --- | --- | --- |
| 0:00 - 0:15 | Home, street animation, click **Play** | "Darwin Arena: 1v1 duels of crypto baskets. Two players, a pot, five minutes. On a public chain this game cannot exist: whoever sees your basket copies it or counters it. On Zama, it can." |
| 0:15 - 0:35 | Top bar: **+100 cUSDC**, click the locked balance -> decrypts | "Stakes are Zama's own confidential USDC from the official registry. The faucet mints and wraps in one click. My balance is an encrypted euint64: only I can decrypt it, locally, with one signature." |
| 0:35 - 0:55 | Lobby: pick *The Arena* (5 cUSDC), **Find a match**, bot appears, 3-2-1 | "I sit at a table: the stake moves as an encrypted ERC-7984 transfer. The match is filled, and in that same transaction the contract draws three mutations with FHE randomness. Nobody, not even us, can read them." |
| 0:55 - 1:20 | Draft: pick cWETH 40, cZAMA 35, cXAUt 25 -> **Encrypt & lock** ; rival cards turn into locked ciphertexts | "The basket universe is the confidential tokens of the Zama ecosystem. My weights are encrypted in the browser and sent with an input proof. The contract checks the rules on ciphertexts: 3 to 5 legs, 100 %. A cheater is not rejected, which would leak, they just lose at the bell." |
| 1:20 - 1:50 | Duel HUD: my live score, rival **ENCRYPTED**, timeline `?` markers | "My score is computed homomorphically: encrypted weights times public price returns. I decrypt mine; the rival's stays encrypted. The timeline shows three hidden mutations." |
| 1:50 - 2:15 | First mutation toast (e.g. FREEZE cXAUt), tug-of-war moves to the beacon | "At one minute the mutation is revealed with a KMS proof checked on chain, so anyone can verify it is the one committed at the start. We also publish a single bit-like beacon, who leads, never by how much." |
| 2:15 - 2:30 | **Rebalance**: shift weights, confirm | "I rebalance: a fresh encrypted basket. My rival sees that I moved, never what." |
| 2:30 - 2:50 | Bell -> Result **SURVIVED**, balance updated | "At the bell, the contract compares encrypted scores and pays the pot with encrypted transfers in the same transaction. Then the outcome is publicly decrypted and verified on chain to update ranks. My basket: never revealed to anyone." |
| 2:50 - 3:00 | Etherscan events tab (MutationApplied, MatchSettled, MatchFinalized) | "Every step is on Sepolia and verifiable. Darwin Arena: only the fittest basket survives, and nobody sees it coming." |

Backup lines if a step is slow: "The relayer is encrypting...", "the Sepolia block is coming",
"settlement is permissionless: anyone can push it, here is the button".
