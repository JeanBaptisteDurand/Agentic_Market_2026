# 2026-12-03, coding agent "contracts-fix" (lane: Hedera contracts, review fixes)

**Asked:** fix the 16 findings of the contracts audit that an independent skeptic confirmed (VAULT-1 to 6, REGISTRY-1 to 6, REST-1 to 5), most severe first. For each one: a test named after the finding, the fix, small commits. Spec: [S1](../../specs/S1-contrats-hedera.md), invariants in [ARCHITECTURE § 4](../../specs/plans/ARCHITECTURE.md).
**Branch:** `fix/contracts-review` (worktree `.worktrees/contracts-review`). Nothing was pushed or sent to a network.

## Findings fixed

| Finding | Fix | Tests |
|---|---|---|
| VAULT-1 (medium) | The owner allows exact swap routes (`venue` + packed `path`, so every pool and the output token), max 8, each with an optional `minRate` (least output per unit of input × 1e18). `amountOutMin` must be non-zero and ≥ `amountIn × minRate / 1e18`. With an agent registered: only removals or a higher `minRate`. New: `Config.swapRoutes`, `setSwapRoute`, `swapRoutes()`, `swapRouteOf`, `routeKey`, event `SwapRouteSet`. | `test_VAULT1_*` (AgentVaultSwap.t.sol) |
| REGISTRY-1 (medium) | Sending an admission gives no right. The operator (who may revoke) is named by the platform or the key: `setOperator(key, operator)`, event `OperatorSet`. Renewals by anyone (they carry their own proof). Event `EnclaveAdmitted`: the last field is now `sender`. | `test_REGISTRY1_*`, `test_renew_anyoneCanSendAFreshProof` |
| REST-1 (medium) | I13 is now live: for `skill:<id>` roles (`skillKeyOfRole`, set at `allowImage`), `isAdmitted` and every admission ask `SkillRegistry.approvedImageCount(idKey, imageId) != 0`. A `rejected` or `revoked` version stops its machines at once; a sibling version with the same image keeps them. New view `imageAllowedNow(roleId, imageId)`. | `test_REST1_*` (SkillAdmission.t.sol) |
| VAULT-2 | Large swaps go through `requestLargeSwap(amountIn, amountOutMin, path, venue)`; the request stores `terms = keccak256(abi.encode(venue, path, amountOutMin))`, event `LargeSwapRequested` shows them; the swap must match exactly. `requestLarge(Swap, …)` is refused. | `test_VAULT2_*` |
| VAULT-3 | Registry view `isAdmittedIgnoringExpiry(key, roleId)` (admitted once, not revoked, image, system image and skill still allowed, same epochs). The vault checks it for the fleet host at every spend. Expiry alone still does not stop an agent (decision 14 of the first run kept). | `test_VAULT3_*` |
| VAULT-4 | Requests record the requesting `agent`; the approval key includes it; `approve` refuses a request from a former agent. | `test_VAULT4_anApprovalIsForTheAgentThatAsked` |
| VAULT-5 | Routers are no longer pay recipients: `wasRouter[address]` (every address that was ever a router) can never be a recipient, a recipient can never become a router, `swap` needs only `router != 0`. With an agent registered, `setRouters` may only set a router to zero (drop a venue). | `test_VAULT5_*` |
| VAULT-6 | One approvable request per action (`pendingRequestOf`, a new request replaces it); `approve` refuses a request older than `REQUEST_TTL` = 1 hour. | `test_VAULT6_*` |
| REGISTRY-2 | `quoteUsed[quoteHash]`: a quote admits once, by either route. An admission whose `expiresAt` is earlier than the key's current one is refused. | `test_REGISTRY2_*` |
| REGISTRY-3 | `withdrawValidation(requestHash)` (anyone) writes response 0 (same tag) once the key is no longer admitted. | `test_REGISTRY3_*` |
| REGISTRY-4 | The route C type gains `address registry` (must be `address(this)`): `Admission(address key,string role,bytes32 hpkeKey,bytes32 imageId,bytes32 quoteHash,uint64 hcsTopic,uint64 hcsSequence,uint64 expiresAt,address registry)`. | `test_REGISTRY4_*` |
| REGISTRY-5 | `imageEpoch` / `osEpoch` grow at each disallow; an admission keeps the epochs it was made with and counts only while they are unchanged. | `test_REGISTRY5_*` |
| REGISTRY-6 | (a) = REST-1. (b) the first answer fixes the key and role of a request (`verdictOf`); answering it for another role is refused. | `test_REGISTRY6_*` |
| REST-2 | `SkillRegistry.setCreator(id, creator)`, platform only, event `CreatorSet`. | `test_REST2_*` |
| REST-3 | `HederaTestnet.requireTestnet()` at the start of every script `run()`; `deploy.sh` checks `cast chain-id` = 296 first (checked against a local anvil on chain 295: refused); the recorder refuses a broadcast whose `chain` is not 296 or older than `RECORD_SINCE` (set by `deploy.sh`; checked with throw-away broadcast files, then deleted). | `test_REST3_*` (DeployScripts.t.sol) |
| REST-4 | `ReceiptVotes(registry, previous)`: `isUsed(h)` also asks the previous deployment (recursively); `DeployPlatform` reads `PREVIOUS_RECEIPT_VOTES_ADDRESS`. | `test_REST4_*` |
| REST-5 | I8 tests expect the token's exact `ERC20InsufficientAllowance`; platform-only tests expect Ownable's error; cross-role receipt tests (skill key for another skill, inference key for a skill). (a) and (c) are covered by REST-1 and REST-3. | `test_REST5_*` |

**Not fixed:** none of the 16. Limits that remain (see Decisions): route A freshness is "a quote is used once", not a time window; receipts of a rejected skill still vote.

## Size and build change (read this)

`AgentVaultFactory` holds the vault's creation code and was going over 24 KB (27.4 KB after VAULT-1). Two changes keep it under: the vault rules moved from the constructor to `initialize(Config)` (once, by the deployer = the factory, in the same `createVault` transaction; until then `endsAt = 0`, so nothing runs), and `foundry.toml` sets `via_ir = true`. Now: factory 24,113 B (463 B margin), AgentVault 22,037 B, EnclaveRegistry 17,294 B. Full compile is about 1 min (more when the machine is busy). Any later addition to `AgentVault` must be measured with `forge build --sizes`; the next step, if needed, is moving the route storage into a linked library.

## Files written

- `contracts/src/AgentVault.sol`, `AgentVaultFactory.sol`, `EnclaveRegistry.sol`, `SkillRegistry.sol`, `ReceiptVotes.sol`, `interfaces/IEnclaveRegistry.sol`, `interfaces/ISkillImageApprovals.sol`
- `contracts/script/CreateVault.s.sol` (parses `swapRoutes`), `DeployPlatform.s.sol`, `DeployVaultFactory.s.sol`, `AllowImage.s.sol`, `AssociateVault.s.sol`, `HederaTestnet.sol` (WHBAR, `requireTestnet`), `deploy.sh`, `record-deployment.mjs`, `vault-rules.example.json`
- `contracts/test/*` (new: `SkillAdmission.t.sol`), `contracts/test/utils/*`
- `contracts/abi/*.json` (regenerated, **ABI changed**), `contracts/foundry.toml`, `contracts/README.md`

## Tests

`~/.foundry/bin/forge test`: **208 passed, 0 failed** (11 suites; 168 before). `forge build --sizes`: OK. `forge lint src`: clean. `script/export-abi.sh` then `git diff --exit-code abi/`: current. Not run on Hedera.

## Libraries

Unchanged: forge-std 1.12.0, OpenZeppelin 5.5.0 (Soldeer), solc 0.8.30, Foundry 1.5.1.

## Decisions to check (by the team)

1. **Who may revoke (REGISTRY-1).** Spec S1 says "the platform or the machine's operator". The operator is no longer the first sender of a quote (anyone can copy it): it is named by `setOperator`, by the platform or by the key. Until someone names it, only the platform and the key can revoke. The stronger fix (operator address in REPORTDATA[32:64]) needs the enclave kit; not done.
2. **Swap routes in the rules (VAULT-1).** The example allows SaucerSwap USDC → WHBAR on V2 (fee 0.3 %, `0x000bb8`) and V1, `minRate` 0 (only a non-zero minimum). The test pools price HBAR ≈ 47–50× the oracles (spike S9), so a floor must come from the pools themselves: set `minRate` after test S9/S7 (for example 10 % under the pool's own average). Until then a hostile agent could still self-sandwich the allowed pool within the caps.
3. **Routers are not pay recipients (VAULT-5).** ARCHITECTURE § 5.4 says the recipients include the SwapRouter; a rules file that lists a router in `recipients` now reverts at `createVault`.
4. **Approval timing (VAULT-6).** `REQUEST_TTL` = 1 hour, one pending request per action. A night agent's request waits at most an hour for the owner; after that it must ask again.
5. **Renewal needs a new quote (REGISTRY-2).** Route C: the verifier must sign a new quote for each renewal (a quote hash admits once). Real freshness (a nonce or recent block in REPORTDATA[32:64]) needs the enclave kit.
6. **Receipts of a rejected or revoked skill still vote** (they stand on real payments; REST-1 point 4). Change `ReceiptVotes._useReceipt` if the team wants otherwise.
7. **Re-allowed images need re-admission (REGISTRY-5);** this also pauses agents whose fleet host was on a disallowed then re-allowed image until the host renews.
8. **`via_ir = true`** for the whole project (size, see above).
9. `setCreator` leaves the squatter's published versions with their creator and status; the platform revokes them.

## Requests to the lead

- **ABI and shared-format changes** (other lanes must follow):
  - `AgentVault`: constructor is now `(owner, registry)` + `initialize(Config)`; `Config` gains `swapRoutes` (`SwapRoute{venue, path, minRate}`); new `setSwapRoute`, `swapRoutes`, `swapRouteOf`, `routeKey`, `requestLargeSwap`, `pendingRequestOf`, `wasRouter`, `REQUEST_TTL`, `deployer`; `LargeRequest` gains `terms` and `agent`; `requestLarge` refuses `Swap`; `swap` needs an allowed route and `amountOutMin > 0`; error `agent host revoked` became `agent host revoked or disallowed`. `AgentVaultFactory.createVault(Config)` keeps its signature.
  - `EnclaveRegistry`: new `setOperator`, `isAdmittedIgnoringExpiry`, `imageAllowedNow`, `skillKeyOfRole`, `quoteUsed`, `imageEpoch`, `osEpoch`, `verdictOf`, `withdrawValidation`; `EnclaveAdmitted` last field renamed `sender`; route C `Admission` type gains `address registry` (**the verifier lane must sign it**).
  - `ReceiptVotes`: constructor `(registry, previous)`, new `previous`, `isUsed`.
  - `SkillRegistry`: new `setCreator`, event `CreatorSet`.
- **Rules JSON (ARCHITECTURE § 5.4):** add `swapRoutes`, and say that `recipients` never contains a router. The fleet lane (S6) must put the night agent's exact path in the rules and pass a non-zero `amountOutMin` (from the quoter, with its slippage).
- **Operator scripts (S2 § 3):** check `isAdmitted` before `admit` (someone may have sent the quote already, and the same quote is then refused), and have the platform call `setOperator` if an operator must be able to revoke.
- **Indexer / site:** react to `ValidationWithdrawn`, `OperatorSet`, `SwapRouteSet`, `LargeSwapRequested`, `CreatorSet`; a re-allowed image does not re-admit keys.

## Blockers

None. Not run on Hedera (no key, by design).
