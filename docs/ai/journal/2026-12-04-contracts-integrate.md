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

EnclaveRegistry reads: the cli (`isAdmitted`, `admissionOf`), the sdk (`isAdmitted` for I16) and the fleet host (`isAdmitted` at launch) keep the same signatures; `isAdmitted` is now also false for a `skill:<id>` machine whose version is `rejected` or `revoked` (REST-1), which is what the bridge wants. No TypeScript code on `main` reads `EnclaveAdmitted` or signs the route C `Admission` type: nothing to change here (see requests).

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

- **`services/api` (indexer, site lane):**
  - The agent detail's `rules` (sdk `AgentDetailSchema`) now needs `swapRoutes`: serve the rules text exactly as published in `set-rules` (it has them).
  - `approvals[]`: read `requestOf(id)` with its new fields (`terms`, `agent`) and `pendingRequestOf(action)`; `expiresAt` = `requestedAt + VAULT_REQUEST_TTL_SECONDS` while pending, `approvedUntil` once approved; `expired` when replaced, too old, or from a former agent.
  - Index `LargeSwapRequested(id, venue, path, amountOutMin)`, `SwapRouteSet`, `OperatorSet`, `ValidationWithdrawn`, `CreatorSet`; `EnclaveAdmitted`'s last field is now `sender` (no right over the key).
  - Vote counts: read `ReceiptVotes.isUsed`, not `used`.
- **`enclave/kit` / the verifier (route C):** sign `Admission(...,uint64 expiresAt,address registry)` with `registry` = the EnclaveRegistry address; a new quote for each admission (a quote admits once, either route); call `isAdmitted` before `admit` (someone may have sent the quote already).
- **`enclave/deploy` / operator scripts:** have the platform (or the key) call `setOperator(key, operator)` if an operator must be able to revoke; on a `ReceiptVotes` redeploy set `PREVIOUS_RECEIPT_VOTES_ADDRESS`.
- **`web/`:** show a swap approval as "one swap of X USDC on the exact route and minimum output the agent asked"; the rules view can list `swapRoutes`.
- **ARCHITECTURE § 5.4 (`docs/specs/plans/`, not my folder):** say that `recipients` never contains a router, and add `swapRoutes`.

## Blockers

None.
