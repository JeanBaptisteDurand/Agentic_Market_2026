# Brief of the contracts integration (branch fix/contracts-review)

## Context
Branch `fix/contracts-review` holds 17 fixes to the Hedera contracts, found by an adversarial audit and fixed with one test each (forge: 208 passing). Read its journal first: `docs/ai/journal/2026-12-03-contracts-review.md` (findings, the ABI changes, decisions, requests to the lead). The ABIs changed (`contracts/abi/*.json` regenerated). Since the branch was cut, `main` gained the sdk, the panel module, the trapped demo, the video-cut skill, the local CLI (bridge, init, MCP) and the fleet host with its MCP tools. Some of that code was written against the OLD contracts.

## Folders you own for this job
`contracts/`, `packages/sdk/` (only what the contract changes require), `enclave/fleet-host/` and `packages/cli/src/mcp/fleet/` (only what the contract changes require), `packages/cli/src/` chain reads (only ABI fragments and event names), `docs/contracts/`, and your journal `docs/ai/journal/2026-12-04-contracts-integrate.md`. Do NOT touch `enclave/kit`, `enclave/gateway`, `enclave/deploy`, `services/api` or `web/`: two other agents are finishing them on their own branches; write what they must change under "Requests to the lead".

## What to do
1. `git merge main` into the branch (resolve conflicts; for `pnpm-lock.yaml` take main's, `pnpm install`, commit). Install the contract dependencies if missing (`cd contracts && ~/.foundry/bin/forge soldeer install`), then `forge test` (all must pass) and `forge build --sizes` (AgentVaultFactory must stay under 24,576 B).
2. Run the root `pnpm typecheck` and `pnpm test`. Every failure caused by the new contracts is yours to fix.
3. Bring every consumer on main in line with the reviewed contracts, even where tests do not fail yet:
   - **The vault rules** (sdk `vaultRules` schema and docs, the fleet tools' rule transcription, the fleet host's recipes): `Config.swapRoutes` (`SwapRoute{venue, path, minRate}`, max 8; `path` = the packed SaucerSwap path, so the pools and the output token), `recipients` never contains a router (a rules file that lists one reverts at `createVault`). Smart DCA+ must declare its exact route(s): SaucerSwap USDC `0.0.5449` → WHBAR `0.0.15058` on V2 (fee 0.3 %, `0x000bb8`) and, if it uses V1, the V1 path. `minRate` stays 0 for now unless test S9 gives a safe floor (see decision 2 in the journal); say it.
   - **Swaps** (the fleet host's vault executor): an allowed route only, and a non-zero `amountOutMin` taken from the quoter with the recipe's slippage bound; large swaps through `requestLargeSwap(amountIn, amountOutMin, path, venue)` (`requestLarge(Swap, …)` is refused); one pending request per action, approvals expire after `REQUEST_TTL` (1 h).
   - **The launch order** (fleet tools): the vault's constructor is now `(owner, registry)` + `initialize(Config)` called by the factory in `createVault(Config)` (same signature); check the fleet tools still build `Config` exactly, with `swapRoutes`.
   - **EnclaveRegistry reads** everywhere (cli chain reads, fleet host, sdk): new views exist (`isAdmittedIgnoringExpiry`, `imageAllowedNow`, `skillKeyOfRole`, `verdictOf`…); the event `EnclaveAdmitted` renamed its last field `sender`; the route C `Admission` EIP-712 type gained `address registry` (if the sdk defines that type, update it and its test vector).
   - **ReceiptVotes**: constructor `(registry, previous)`, `isUsed`; **SkillRegistry**: `setCreator`.
   - Hand-written ABI fragments in TypeScript must match `contracts/abi/*.json` (some packages test this; keep those tests).
4. Update `docs/contracts/*.md` where the formats changed (rules JSON with `swapRoutes`, the routers rule), and `contracts/README.md` if something there is now wrong.
5. Definition of done: forge tests green, root typecheck and tests green, everything committed in small commits, journal written (what changed for each consumer, decisions to check, requests to the lead for the enclave and site lanes), worktree clean.
