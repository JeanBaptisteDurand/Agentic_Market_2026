# 2026-12-05, coding agent "testnetfix"

- **Asked:** turn the five faults of the first real Hedera testnet deployment (night of December 4
  to 5, 2026, the runbook followed with a fresh platform account) into code on `main` with tests, or
  into the runbook: empty compose secrets stopping every machine, SDK fee caps too low, the demo
  owner's associations, Phala's rebuilt app-compose, private GHCR images. Specs:
  [`docs/runbook-testnet.md`](../../runbook-testnet.md), [S2](../../specs/S2-enclaves.md)
  (machines), `ARCHITECTURE.md` § 4 (I12, I14, I15).
- **Branch:** `fix/testnet-first-deploy`, from `main` at `c7c4810`. Not pushed. Nothing was run
  against testnet, nothing deployed, no `.env` or key read.

## What was fixed

1. **`bad environment: PUBLIC_URL, HEDERA_JSON_RPC_BACKUP_URL` at boot.** A compose passes each
   optional secret as `NAME: ${NAME}`; Docker Compose gives `""` when Phala's env file does not set
   it. Fix at the cause, in the kit: `enclave/kit/src/env.ts` (`parseMachineEnv`): an empty value
   (or blanks) means **unset**, for the kit's environment and each machine's (gateway, data seller,
   fleet host, skill machine). An empty value never widens trust:
   - a required setting stays required (an empty `REDPILL_API_KEY`, `SKILL_REGISTRY`,
     `SKILL_GATE_CONFIG`, `SKILL_MANIFEST_B64` stops the machine);
   - the settings whose absence would mean "no check" or "no limit" are **refused when empty**
     (`refuseEmpty`): `ENCLAVE_REGISTRY`, `FACILITATOR_URLS` (kit), `OWNER_ALLOWLIST`,
     `GATEWAY_KEY`, `AI_DAILY_CAP` (fleet host), `STOP_BELOW` (data seller);
   - a default taken by an empty value is the strict one (`TEE` dstack, `CREDIT_PROOF` required,
     `RECEIPT_AUDIT` sync, the 20 $ budget);
   - a non-empty invalid value is still refused, its name printed, never its value.
   `composeServiceEnv` reproduces Docker Compose's substitution; each machine has a test built from
   its **real compose** (the deploy lane's builders, the gateway's too since the review) with every
   optional secret empty.
2. **`fleet_launch` stopped at its allowance with `INSUFFICIENT_TX_FEE`.** The SDK (2.91.0) uses,
   when the client sets no default, each transaction's own max fee: 1 HBAR for a transfer, 2 for an
   allowance, an account creation or a contract call, 5 for an association, 25 for a topic. On
   testnet's exchange rate an allowance or an association costs ≈ 1 to 2 HBAR. Every Hedera client
   of the repository was checked:

   | Client | Before | Now | Why |
   |---|---|---|---|
   | owner chain (`packages/cli/src/mcp/fleet/ownerChain.ts`) | per transaction (2 HBAR for the allowance) | **10 HBAR** (`OWNER_MAX_TRANSACTION_FEE_HBAR`, `ownerTestnetClient`) | the lead's local patch, now on main |
   | machine key (`enclave/kit/src/hedera.ts`) | 2 HBAR | **5 HBAR** (`MACHINE_MAX_TRANSACTION_FEE_TINYBARS`, `machineTestnetClient`) | its association ≈ 1.06 HBAR: 2 HBAR was a < 2x margin over a fee that moves with the exchange rate; 5 = the SDK's own association default, a fifth of the 25 HBAR funding |
   | ops scripts (`ops/src/hiero.ts`, `testnetClient` and the local `networkClient`) | per transaction | **10 HBAR** (`OPS_MAX_TRANSACTION_FEE_HBAR`) | account creation ≈ 1 HBAR at a 2 HBAR default; the demo owner's three associations ≈ 3.2 HBAR |
   | operator's admission writes (`enclave/deploy/src/adapters.ts`) | 1 HBAR for the funding transfer | **10 HBAR** (`OPERATOR_MAX_TRANSACTION_FEE_HBAR`) | the 25 HBAR to a new EVM address creates a hollow account (≈ 1 HBAR) |
   | faucet (`services/faucet/src/transfer.ts`) | 1 HBAR | **10 HBAR** (`FAUCET_MAX_TRANSACTION_FEE_HBAR`) | a grant to a new address: hollow account + USDC automatic association, ≈ 1 HBAR each |
   | verifier (`services/verifier/src/onchain.ts`) | 2 HBAR (contract call) | **10 HBAR** (`VERIFIER_MAX_TRANSACTION_FEE_HBAR`) | same margin as the owner's contract calls |
   | skill split (`enclave/skill-base/src/hederaTransfers.ts`) | 1 HBAR | **unchanged** | a token transfer to pre-associated recipients is ≈ 0.01 to 0.05 HBAR; the 1 HBAR cap also stops a split that would pay automatic associations |
   | fleet host's agent HCS and x402 (`enclave/fleet-host/src/adapters/hedera.ts`, `host/agentX402.ts`) | per transaction | **unchanged** | topic ≈ 0.085 HBAR under 25, message under 2; the x402 transfer is paid by the facilitator |
   | `init` completing a hollow account (`packages/cli/src/init/funding.ts`) | 1 HBAR | **unchanged** | a 1-tinybar transfer |
   | demo runner | no Hedera SDK client (viem) | none | |

   Tests: each raised cap is checked offline (frozen transactions, or a spy on
   `Client.prototype.setDefaultMaxTransactionFee`), and a transaction that names its own max fee
   keeps it (the cap is a cap).
3. **The demo owner could not receive SaucerSwap's test USDC from a swap** (`Safe token transfer
   failed!`) despite 10 automatic slots. `create-accounts.ts` now associates the demo owner with
   Circle USDC `0.0.429274`, SaucerSwap's test USDC `0.0.5449` and WHBAR `0.0.15058`
   (`DEMO_OWNER_TOKENS`) in one `TokenAssociateTransaction` paid by the platform and signed by the
   owner's new key, **before** `API_DEMO_OWNER` is written. A failed association leaves the id empty
   and the key kept; the next run finds the account by its EVM address, reads its tokens on the
   mirror node, associates only the missing ones, then records it. The platform check counts
   `ASSOCIATION_FEE_TINYBARS` (2 HBAR, ESTIMATED from the measured 1.06) per association.
4. **Phala measures its own app-compose** (manifest 3, `features`, `port_policy`, `storage_fs`,
   `key_provider: kms`, `allowed_envs` in the env file's order, `name` empty): runbook steps 5 and
   6 say why the hash differs, compare the **docker compose file** (served by the machine in its
   `/attestation`'s `appCompose`) with `out/<role>/docker-compose.yml`, and allow the machine's
   reported, RTMR3-measured `composeHash`.
5. **Private GHCR packages:** runbook step 4 gives the settings path and a logged-out pull check.

## Files written

- `enclave/kit/src/env.ts` (new), `enclave/kit/src/runtime.ts`, `enclave/kit/src/index.ts`,
  `enclave/kit/src/hedera.ts`; `enclave/kit/test/env.test.ts`, `enclave/kit/test/fees.test.ts`.
- `enclave/gateway/src/env.ts` (`readGatewayEnv`), `enclave/gateway/src/main.ts`;
  `enclave/gateway/test/env.test.ts`.
- `enclave/data-seller/src/env.ts`; `enclave/data-seller/test/env.test.ts`.
- `enclave/fleet-host/src/env.ts`; `enclave/fleet-host/test/env.test.ts`.
- `enclave/skill-base/src/runtime.ts`; `enclave/skill-base/test/env.test.ts`.
- `packages/cli/src/mcp/fleet/ownerChain.ts`; `packages/cli/src/mcp/fleet/test/ownerChainFee.test.ts`.
- `ops/src/hiero.ts`, `ops/src/accounts.ts`, `ops/src/cli/createAccounts.ts`;
  `ops/test/createAccounts.test.ts` (fake ledger with associations, 6 new tests, the platform's need
  324 → 330 HBAR).
- Outside the brief's folders, as the brief asked ("check every other Hedera SDK client"): one
  constant and one line each in `enclave/deploy/src/adapters.ts`, `services/faucet/src/transfer.ts`,
  `services/verifier/src/onchain.ts`, with a test each (`feeCap.test.ts`).
- `docs/runbook-testnet.md` (steps 1, 4, 5, 6, 7, new 7 bis for the data seller, 8, 12),
  `docs/guarantees.md` (three lines).

## Tests

- New: kit 11 (env 8, fees 3), gateway 3, data seller 3, fleet host 3, skill base 3, cli 2, ops 6,
  deploy 1, faucet 1, verifier 1.
- Root `pnpm typecheck`: green.
- Root tests, every package one after the other (`pnpm -r --workspace-concurrency=1 --no-bail test`,
  the machine's load average was 100 to 250 from the other lanes): every package green (2,833
  tests passed, 13 skipped) except two ffmpeg renders of `skills/video-cut`'s `worker.test.ts` that
  timed out at 30 s; run alone right after, `worker.test.ts` passed 24 of 24 in 18 s (no file of
  mine is in that package). A first parallel run (`pnpm test`) had one kit property test
  (`sealed.property.test.ts`) time out the same way; alone it passed 6 of 6 in 9 s, and the kit
  passed 172 of 172 in the serial run.
- Libraries: no new runtime dependency (the review added `@am/enclave-deploy` and `yaml` 2.9.1 as
  dev dependencies of the gateway, for its test). Used: `@hiero-ledger/sdk` 2.91.0 (its per-transaction defaults
  read in its `lib/`), `zod` 4.6.7, `yaml` 2.9.1 (tests only).

## Decisions to check

1. **Which settings refuse an empty value** (the list above). `FACILITATOR_URLS` empty used to give
   "no facilitator" (no payment could settle); it now stops the machine instead of taking the
   default list. `REDPILL_ACCEPTED_COMPOSE_HASHES` empty keeps its old meaning (no compose-hash pin
   on the provider): unchanged, but it is a trust setting the team may want to require.
2. **An unset `ENCLAVE_REGISTRY` still boots a never-admitted machine** (fail closed, as before);
   only an empty one stops it. Stopping on unset too is one word in `runtime.ts`.
3. **The machine cap is 5 HBAR, the others 10 HBAR.** Setting a client default also lowers the SDK's
   higher per-transaction defaults (topic creation 25 → 10 or 5, token creation 30, contract creation
   20): none of our clients creates tokens or contracts through the SDK; a topic costs ≈ 0.2 HBAR.
   I am relying on Hedera charging the computed fee, not the cap (documented by Hedera; the
   solvency check against the cap itself was not measured).
4. **The platform pays the demo owner's associations** (≈ 3.2 HBAR), not the owner: the owner keeps
   its whole initial balance for the demo. The owner's automatic slots stay at 10 for other tokens.
5. **The `PUBLIC_URL` two-step uses an empty `PUBLIC_URL=` line in the first deploy** (valid since
   fix 1) so that the env file keeps the same names in the same order and Phala's `allowed_envs`,
   hence the compose hash, do not change at the in-place update. This follows the brief's
   measurement ("`allowed_envs` in the env file's order"); not measured by me.
6. **`HEDERA_JSON_RPC_BACKUP_URL=https://296.rpc.thirdweb.com`** as the brief says: it is also the
   sdk's last resort (`serverRelays`), so the relay list holds thirdweb twice. Harmless; a keyed
   relay of ours would be a real backup.

## Requests to the lead

1. **Skill machines will fail `--expected-compose` on Phala** (`compose-expected`): the builder's
   hash (`skillMachineCompose`, the verifier's template) is not the app-compose Phala measures.
   Either build the skill app-compose in Phala's format (manifest 3, its fields, `allowed_envs` in a
   fixed order) or make `admission.ts` compare the served app-compose's `docker_compose_file` and
   `allowed_envs` set with the expected ones. The runbook's step 8 now says so. Same for
   `AllowImage`'s template hash in the verifier's report.
2. **`deploy-phala.ts` has no `--cvm-id`**: the runbook runs `phala deploy --cvm-id …` through a
   clean-environment shell function. Adding `--cvm-id` to `phalaDeployArgs` (with
   `--no-pre-launch-script` kept) would keep every Phala call in the wrapper.
3. **A demo owner made before this fix** is not associated by `create-accounts.ts` (its id is
   set, so it is kept): associate the three tokens once from its wallet (runbook step 1).
4. `docs/guarantees.md`'s scope line now says the first testnet deployment happened; `docs/status.md`
   is not mine and still says nothing runs on testnet.

## Blockers

None for this lane. Nothing here was run on testnet: the fee caps and the associations are checked
offline only; the next real run of `create-accounts.ts` and `fleet_launch` is their test.

## Review

Applied (one commit):
1. **The fee-cap sentences said "every client"** (`docs/guarantees.md`, runbook step 1): narrowed to the
   clients that send the costly transactions (owner, ops, operator, faucet, verifier at 10 HBAR, a
   machine key at 5), and the ones left as they were are named (the skill split at 1 HBAR, `init`'s
   hollow-account completion and the agents' HCS and x402 transactions at the SDK's defaults), as
   the table of fix 2 already said.
2. **The runbook's `phala_` function had no fallback** when `PHALA_BIN` is unset: it now runs
   `"${PHALA_BIN:-phala}"`, like `deploy-phala.ts`. Checked in a shell: with `PHALA_BIN` empty it
   looks for `phala`, no longer for an empty name.
3. **The gateway's env test used a hand-written copy of its compose:** it now builds the
   environment from the real `gatewayCompose` (enclave/deploy) parsed with `yaml`, like the fleet
   host's, data seller's and skill machine's tests; `@am/enclave-deploy` (workspace) and `yaml`
   2.9.1 are dev dependencies of `@am/gateway` (no cycle: the deploy lane does not depend on the
   gateway). One test added: every secret of the gateway's compose is empty when the env file sets
   none, and a measured RedPill hash list is read back (gateway env tests 4 of 4).

Rejected: none.

Still open: `--cvm-id` in `deploy-phala.ts` and `phalaDeployArgs` (request 2 above, the deploy
lane's folder), so the in-place update also goes through the wrapper's I14 compose check and its
`--no-public-logs` and `--no-public-sysinfo` flags.

Tests after the review: root `pnpm typecheck` green; root tests one package after the other
(`pnpm -r --workspace-concurrency=1 --no-bail test`, load average 115 to 235): 22 packages, every
failure a 30 s or 60 s timeout or a child process killed by one (video-cut 1, skill base 5, cli 3,
verifier 3, fleet host 1). Each failing file re-run alone with `--testTimeout=300000` passed:
video-cut `worker` 24/24, skill base 5 files 34/34, cli 3 files 16/16, verifier 2 files 40/40,
fleet host `gatewayAi` 13/13. Gateway alone 69/69.
