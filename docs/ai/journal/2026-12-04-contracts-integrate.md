# 2026-12-04, coding agent "contracts-integrate" (lane: contracts review, integration)

**Asked:** merge `main` into `fix/contracts-review` and bring every consumer on `main` in line with the reviewed Hedera contracts (17 fixes, journal [2026-12-03-contracts-review](2026-12-03-contracts-review.md)): sdk vault rules, fleet tools, fleet host, cli chain reads, `docs/contracts/`. Spec: [S1](../../specs/S1-contrats-hedera.md), [S6](../../specs/S6-flotte.md) for the fleet, invariants in [ARCHITECTURE § 4](../../specs/plans/ARCHITECTURE.md).
**Branch:** `fix/contracts-review` (worktree `.worktrees/contracts-review`). Nothing pushed, nothing sent to a network.

## What changed, consumer by consumer

| Consumer | Change |
|---|---|
| merge | `git merge main`: no conflict, lockfile unchanged (`pnpm install` was a no-op). |
| **sdk** `contracts/vaultRules.ts`, `rules.ts` | `VaultRulesSchema` gains `swapRoutes` (0 to 8 `{ venue: "V2" \| "V1", path, minRate? }`, required field); refuses a router among `recipients`, a route listed twice, a path of the wrong shape (the contract's `_pathShape`), a route whose first token is not one of `tokens`. `buildVaultRules` takes `swapRoutes` (sorted V2 first then by path, lowercase, `minRate` always written). New helpers: `swapPathV2(tokens, fees)`, `swapPathV1(tokens)`, `swapRouteKey` (= `AgentVault.routeKey`, checked against `cast`), `swapRouteMinRate`, `swapPathTokenIn/Out`, `isSwapPathShape`, `SWAP_VENUES`, `MAX_SWAP_ROUTES`. |
| sdk `contracts/fleetApi.ts`, `hcsMessages.ts` | `VAULT_REQUEST_TTL_SECONDS` (3600), `VAULT_APPROVAL_WINDOW_SECONDS` (1800); `ApprovalRow` and `approval-request.expiresAt` documented as request time + 1 h while pending. |
| sdk tests and fixtures | demo rules: `recipients: []` + the two USDC → WHBAR routes; new canonical text and hash `0x2b396c99…abd882`; the contracts example file is now read from disk. |
| **cli fleet tools** `plan.ts` | Smart DCA+ rules: no router in `recipients` (it would revert at `createVault`), `swapRoutes` = SaucerSwap USDC `0.0.5449` → WHBAR `0.0.15058` on V2 (fee 0.3 %, `0x000bb8`) and on the V1 pair, `minRate` 0 (`smartDcaSwapRoutes()`). |
| cli `abi.ts`, `tools.ts` | `createVault(Config)` with `swapRoutes`; `requestOf` returns `terms` and `agent`; `pendingRequestOf`, `swapRoutes()`; `VAULT_VENUE`, `VAULT_ACTION`. `vaultConfig` passes `swapRoutes`. `fleet_approve` refuses before any signature a request that is not the latest of its action, is over 1 h old, or comes from a former agent; a swap request says so in the dialog. The launch order is unchanged (`createVault` → `associateTokens` → allowances → orders → birth → HBAR → `registerAgent`); the factory still calls `initialize` inside `createVault`. |
| cli `abi.test.ts` | now compares the outputs too (a struct that gains a field fails the test), plus the enums. |
| cli `chain.ts` | `ReceiptVotes.used` → `isUsed` (asks the previous deployments, so a receipt votes once overall). |
| **fleet host** `executor.ts` | a swap is checked locally against `swapRouteOf(venue, path)` (allowed, and `minOut ≥ amountIn × minRate / 1e18`); a swap above the token's `softLimitOf` is sent as `requestLargeSwap(amountIn, minOut, path, venue)` (status `requested`, id read from `LargeSwapRequested`); `approved: true` sends the exact swap. |
| fleet host `fleetHost.ts` | quotes only the venues whose exact route the rules allow; a pending large swap blocks new decisions; once approved (and within its 30 min) the host makes exactly that swap; a request replaced, used, or not approved within 1 h is dropped (service log only) and the agent decides again. Journals `approval-request` with `expiresAt` = request time + 3600. |
| fleet host `abi.ts`, tests | new fragments (`requestLargeSwap`, `swapRouteOf`, `softLimitOf`, `requestOf`, `pendingRequestOf`, `LargeRequested`, `LargeSwapRequested`), `VAULT_REQUEST_TTL_SECONDS`; the ABI test compares outputs and indexed fields. The fake vault applies routes, floors, soft limits, requests and approvals with the contract's revert strings; the e2e fake factory reverts on a router among recipients. |
| **contracts** | no source change. New test `test_createVault_readsTheSdkCanonicalRules`: `CreateVault.configFromJson` reads the sdk's canonical text, gets the sdk's hash, and reads a `minRate` written as a decimal string. README: the `minRate` form. |
| **docs/contracts** | `hcs-messages.md` (rules table: `recipients` never a router, `swapRoutes`, `minRate` form, new test vector; `approval-request`), `fleet-api.md`, `fleet-tools.md`, `deployments.md` (examples and hash), `receipts.md` (`isUsed`), `README.md` (amount forms). `enclave/fleet-host/fleet-host-api.md`: example hash. |

EnclaveRegistry reads: the cli (`isAdmitted`, `admissionOf`), the sdk (`isAdmitted` for I16) and the fleet host (`isAdmitted` at launch) keep the same signatures; `isAdmitted` is now also false for a `skill:<id>` machine whose version is `rejected` or `revoked` (REST-1), which is what the bridge wants. No TypeScript code on `main` reads `EnclaveAdmitted` or signs the route C `Admission` type: nothing to change here (see requests). *Out of date since `main` gained `services/api` and `web` (PR #17): see Review.*

## Tests

- `forge test`: **209 passed**, 0 failed (208 + 1 new). `forge build --sizes`: AgentVaultFactory 24,113 B (463 B margin, unchanged). `script/export-abi.sh` then `git diff --exit-code abi/`: current.
- Root `pnpm typecheck`: all 7 packages pass.
- Root tests (`pnpm -r --no-bail test`): sdk 289 passed (6 skipped, network); cli 131; fleet-host 80; claude-plugin 50; attacker 82; video-cut 106; trapped-demo 130. 0 failed. (Before: cli had 1 failure, `AgentVaultFactory` fragment.)
- Checked by hand: `swapRouteKey` against `cast keccak $(cast abi-encode "f(uint8,bytes)" 0 <path>)`; Foundry 1.5.1 `parseJsonUint` reads a decimal string (`"4200000000000000000000"`) and a big JSON number alike (throw-away script in the scratchpad, deleted).

## Libraries

None added. Foundry 1.5.1, viem and zod as pinned on `main`.

## Decisions to check (by the team)

1. **`minRate` in the rules JSON:** a JSON integer while it is a safe integer, else a decimal string (one form per value, so the text stays canonical). Foundry reads both.
2. **Smart DCA+ `minRate` stays 0** (decision 2 of the review): test S9 prices HBAR about 47× the oracles in the test pools, so no safe floor from the oracles; set one from the pools themselves after S9/S7. Until then, the protection is the non-zero `amountOutMin` from the quoter minus the recipe's slippage (1 % by default).
3. **Smart DCA+ has no pay recipient** (`recipients: []`): the agent pays the gateway from its own account after `topUp`. If a template ever needs `pay`, put the gateway's address there, never a router.
4. **The sdk is a bit stricter than the contract:** `swapRoutes` is a required field (a rules text without it is refused by the sdk, while `CreateVault.s.sol` would read zero routes); a route whose first token is not in `tokens`, or a duplicate route, is refused.
5. **Large swaps in the fleet host:** while a request waits (up to 1 h), the agent makes no new decision; a dropped request leaves only a service log line, not a journal `error` (the site shows it as expired from the vault). `fleet_plan` sets no soft limit today, so this path is off in the demo unless the owner sets one.
6. **A venue the rules do not allow is not quoted** (its quote is null), so Smart DCA+ never picks it.
7. The old demo rules hash `0x84dbe720…809c` is still used as an arbitrary `rulesHash` input in the birth-certificate test vectors (`receipts.md`, sdk `birthCertificate` tests) and the fleet-host chain test: those vectors are unchanged on purpose.

## Requests to the lead

- **`services/api` (indexer, site lane):** done in this branch after the review (see Review), except where noted there.
  - The agent detail's `rules` (sdk `AgentDetailSchema`) now needs `swapRoutes`: serve the rules text exactly as published in `set-rules` (it has them).
  - `approvals[]`: read `requestOf(id)` with its new fields (`terms`, `agent`) and `pendingRequestOf(action)`; `expiresAt` = `requestedAt + VAULT_REQUEST_TTL_SECONDS` while pending, `approvedUntil` once approved; `expired` when replaced, too old, or from a former agent.
  - Index `LargeSwapRequested(id, venue, path, amountOutMin)`, `SwapRouteSet`, `OperatorSet`, `ValidationWithdrawn`, `CreatorSet`; `EnclaveAdmitted`'s last field is now `sender` (no right over the key).
  - Vote counts: read `ReceiptVotes.isUsed`, not `used`.
- **`enclave/kit` / the verifier (route C):** sign `Admission(...,uint64 expiresAt,address registry)` with `registry` = the EnclaveRegistry address; a new quote for each admission (a quote admits once, either route); call `isAdmitted` before `admit` (someone may have sent the quote already).
- **`enclave/deploy` / operator scripts:** have the platform (or the key) call `setOperator(key, operator)` if an operator must be able to revoke; on a `ReceiptVotes` redeploy set `PREVIOUS_RECEIPT_VOTES_ADDRESS`.
- **`web/`:** the rules view lists `swapRoutes` (done, see Review); still open: show a swap approval as "one swap of X USDC on the exact route and minimum output the agent asked"; the rules view can list `swapRoutes`.
- **ARCHITECTURE § 5.4 (`docs/specs/plans/`, not my folder):** say that `recipients` never contains a router, and add `swapRoutes`.

## Blockers

None.

## Review (2026-12-04, second pass)

An independent reviewer checked the 17 fixes and this integration (16 fixes hold under mutation; 6 findings). `main` had moved to `0ab0d91` (PR #17 site API and web, PR #18 enclave lanes): merged again (`763f970`, no conflict, `pnpm install` a no-op). `services/api` and `web` were outside my brief's folders, but they were merged on `main` and no agent works on them any more (no worktree), and the merged tree was red without them: I adapted them here, in their own commits, so the branch can merge green. Same for one line of `enclave/deploy` (the quote key), which must match the contract.

### Applied

| Finding | Severity | Fix (commit) | Test |
|---|---|---|---|
| `services/api` and `web` built on the old contracts | blocker | `e7cb865` machines view: `EnclaveAdmitted.sender` (not shown, no right), operator from `OperatorSet`; verified = `isAdmittedRoleId`: OS allowed (`OsAllowed`/`OsDisallowed`), image and OS epochs (a disallow then a re-allow ends an admission), live skill approval (`SkillRegistry` statuses, I13); a verdict withdrawn after its last answer is hidden. Approvals from the vault's `LargeRequested`/`LargeApproved`/`LargeExecuted`: `pending` only for the latest request of its action, made under the current agent, ≤ 1 h old (`expiresAt` = request + 1 h, then `approvedUntil`); the vault's amount and token win over the journal's; a request the vault never saw is `expired`. Fixtures: new rules text and hash (`0x2b396c99…abd882`, no router in `recipients`, the two Smart DCA+ routes), `SwapRouteSet`, `OsAllowed`, `OperatorSet`. README updated. `8414126` web: demo rules with `swapRoutes`, the agent page says "May pay no one." / "May swap only: USDC (SaucerSwap test) → WHBAR on SaucerSwap V2 (pool fee 0.30 %); … V1." | services/api 83 → 92 (new `reviewedContracts.test.ts`: operator, image epoch, OS epoch, skill revoked, verdict withdrawn then re-answered, pending/replaced/too old/other action/former agent/approved/executed/unknown id); web 32 (+ rules text assertion) |
| REGISTRY-2 open on route A (padded quote, `(r, n − s)`) | major | `7f8c991` `quoteUsed` and the admission's `quoteHash` are now `quoteKey(quote)` = keccak256(signed part ‖ r): signed part = header + TD report (632 B for v4, 54 + body size for v5), r = the 32 bytes after the 4-byte auth data size (`libraries/TdxQuote.sol`, view `EnclaveRegistry.quoteKey`). Twin `quoteKey` in `@am/sdk` on the same vectors. The test fixture now builds TDX-shaped quotes (v4 and v5) with a fresh r each. `2157fbc` `enclave/deploy` checks `quoteUsed(quoteKey(quote))` and signs it as route C `quoteHash` (falls back to keccak256 for the kit's mock quote, which has no signature). README updated. | forge `test_REGISTRY2_aPaddedOrMalleatedQuoteDoesNotReadmit` (mock answers `quote ‖ 00` and `(r, n − s)` as Automata would; both revert "quote already used" after expiry; a new quote of the same TD renews), `…quoteKeyCoversTheSignedPartAndROnly` (shared vectors `0x0dc8c5ef…7d3b` v4, `0x4e6f5456…7043` v5), `…quoteKeyRefusesAShortOrUnknownQuote`; mutation `TdxQuote.key` → `keccak256` fails 2 tests. sdk `quoteKey.test.ts` (3). deploy: plan signs and checks `quoteKey`, padded quote gives the same hash. |
| `fleet_approve` blind to the swap's terms | minor | `6f7dd76` reads the request's `LargeSwapRequested` (mirror node, latest 50 of that topic0), checks keccak256(abi.encode(venue, path, amountOutMin)) = `requestOf(id).terms`, and shows them: "one swap of 1.5 USDC: USDC (SaucerSwap) → WHBAR on SaucerSwap V2 (pool fee 0.30 %), at least 29 WHBAR out". Refuses before the dialog when unreadable or different. `docs/contracts/fleet-tools.md` updated. | cli 134 (+ unreadable, mismatched `amountOutMin = 1`, V1 wording; reads test of `swapRequest` against encoded logs) |
| Route places never freed | minor | `ec434a1` `_routeKeys` holds the allowed routes only; a removal swaps-and-pops it (a route's venue and path live in its `RouteRule`); removing a route never allowed uses no place. AgentVault +9 B; factory 24,122 B (454 B margin). | forge `test_VAULT1_aRemovedRouteFreesItsPlace` (8 full, remove one in the middle, remove all, 10 removals of unknown routes, 8 new, re-allow lists once with its new rate) |
| `ReceiptVotes.previous` unchecked | minor | `f8129a0` the constructor calls `previous_.isUsed(0)` when non-zero: an account or a contract without `isUsed` reverts at deployment. | forge `test_REST4_aPreviousThatCannotAnswerIsRefusedAtDeployment` |
| `fleet_test_vault` could send an allowed swap at any price (pre-existing) | minor | `7b7571a` the tool refuses, before the dialog, an amount ≤ the per-operation maximum and ≤ what is left today; the host's test-vault path runs its rule check and refuses to send a swap that passes it ("a vault test must break the rules"). `cfaf067`: the e2e reads fake gained the new fields. | cli (0.5 refused, 0.6 sent); fleet-host (an allowed 0.10 test swap is never sent, journaled as a host refusal; mutation fails it) |

### Rejected

None.

### Still open

- **Real freshness of a quote** (a nonce or a recent block in REPORTDATA[32:64]) stays the stronger fix the reviewer named; the quote key only stops replays of an *old* quote. Needs the kit and the deploy script (and a contract check); not done.
- **Automata v1.2.0** could not be read here either: the quote key does not depend on what the verifier accepts after the signed part and r, so it holds whatever v1.2.0 does with trailing bytes or high s.
- **`fleet_approve`** shows the minimum output but no fresh quote next to it (the reviewer's "ideally"): the owner sees the floor, not how far it is from the market.
- **`enclave/kit`** still names `keccak256(quote)` `quoteHash` in the ERC-8004 request hash (`machine.ts`); it only makes each request unique and is never compared with the registry, so it is left as is.
- **Site:** a swap approval row still shows only the amount (the `ApprovalRow` format has no route field); adding the terms needs an sdk format change for both the API and the panel.

### Tests after the review (merged tree)

- `forge test`: **214 passed**, 0 failed. Sizes: AgentVaultFactory 24,122 B (454 B margin), AgentVault 22,046 B, EnclaveRegistry 17,828 B, ReceiptVotes 4,188 B.
- Root `pnpm -r --no-bail typecheck`: every package passes.
- Root `pnpm -r --no-bail test`: sdk 295 (6 skipped), cli 134, fleet-host 81, services/api 92, web 32, enclave kit 45, deploy 30, gateway 20, claude-plugin 50, attacker 82, video-cut 106, trapped-demo 130. 0 failed.

