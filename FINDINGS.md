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
