# 2026-12-04, coding agent "integration" (the wiring between the merged lanes)

- **Asked:** wire the merged lanes (brief `integration`): the fleet host on the enclave kit (role
  `fleet-host`, its entry point, compose and image), the agents' AI decision bought from the gateway
  (`AiDecider`), the MCP server's exact confirm answer, `deployments/hedera-testnet.example.json` with
  a "not deployed yet" check, and `docs/runbook-testnet.md`. Specs: [S2](../../specs/S2-enclaves.md),
  [S3](../../specs/S3-poste-local.md), [S6](../../specs/S6-flotte.md), [S7](../../specs/S7-panneau-agents.md);
  ARCHITECTURE F7, F9, F10 and I6, I15, I16. To-do lists read: the journals of the fleet, enclave,
  local and contracts-integrate lanes.
- **Branch:** `feat/integration-1` (worktree `.worktrees/integration`), from `main` at `f5a9569`.
  Not pushed. `main` did not move while I worked.

## Files written

- `enclave/fleet-host/src/`
  - `boot.ts` (new): `bootFleetHost`: the kit's `Machine` (role `fleet-host`) gives the `HostKit`
    (`hostKitOf`); refuses another role, or an `ENCLAVE_REGISTRY` other than the deployments
    file's; builds the AI decider when `GATEWAY_URL` is set; serves the host on the machine's port
    with the kit's `ReplayGuard` and the kit's app as fallback.
  - `main.ts` (new): the entry point (`node enclave/fleet-host/src/main.ts`): deployments, kit
    machine, `bootFleetHost`, then `machine.start()` (funding, ledger, admission, operator, ERC-8004).
  - `env.ts` (new): `DEPLOYMENTS_FILE`, `GATEWAY_URL`, `GATEWAY_KEY`, `AI_MODEL`, `AI_MAX_PRICE`,
    `AI_DAILY_CAP`, `AGENT_PAGE_BASE_URL`, `MAX_AGENTS`, `POLL_MS`.
  - `deployments.ts` (new): `loadHostDeployments`: absent, malformed or without `EnclaveRegistry` →
    `NotDeployedYetError("not deployed yet: …")`.
  - `host/gatewayAi.ts` (new): `createGatewayAiDecider` (below); `tokenBalanceReader` (HTS
    `balanceOf` through the ERC-20 facade).
  - `host/agentX402.ts` (new): `createAgentX402Signer`: the x402 `exact` transfer built like
    `@x402/hedera`'s own signer, but signed with `signWith` by the agent key's signing function (the
    library's signer needs the raw `PrivateKey`; the agent key never gives it).
  - `host/ai.ts`: `AiAgentContext.topUp(amount, minimum?)`; a failed decision may carry the
    `purchase` (paid, then refused).
  - `host/fleetHost.ts`: writes the `usdc-cost` line also for a decision refused after payment
    (`receiptHash: null`); `topUpForAi` cuts the amount to what the vault allows now
    (`readTopUpRoom`), sends nothing under the minimum.
  - `chain/vault.ts`: `readTopUpRoom`. `server.ts`: `replays` (400 "already served") and
    `fallback` for `KIT_ROUTES` (`POST /attestation/renew`, `GET /.well-known/agent-registration.json`;
    no body, no client header passed, only `content-type` and `retry-after` back). `service.ts`:
    passes `replays`, `fallback`, and (tests only) `adapters`, `now`. `index.ts`: exports.
- `enclave/fleet-host/deploy/`: `fleet-host.Dockerfile` (+ `.dockerignore`, copy of the machine
  one), `fleet-host.example.json` (compose config, `TODO`s for image and registry).
- `enclave/fleet-host/package.json`: dependencies `@am/enclave-kit`, `@am/cli` (was a dev
  dependency); dev `@am/gateway`, `@am/enclave-deploy`, `yaml` 2.9.1; script `start`.
- `enclave/fleet-host/test/`: `boot.test.ts`, `gatewayAi.test.ts`, `compose.test.ts` (new);
  `server.test.ts`, `fleetHost.test.ts` (new cases).
- `packages/cli/src/gatewayClient.ts` (new) and `packages/cli/package.json` export
  `./gateway-client`: re-exports only (`verifyMachine`, `checkModelAttestation`, `createX402Payer`,
  `sealInner`, `openInner`, `checkReceipt`, `chainReadsFrom`, their types).
- `packages/cli/src/mcp/server.ts`: `confirm: (request) => confirmer.confirmAnswer(request)`;
  `deployments` and `fleetHostUrl` passed (typed directly now); the MCP's payer handle gets
  `signMessage` (credit proof). `packages/cli/src/mcp/fleet/tools.ts`: one message only, see
  decision 11. `packages/cli/test/`: `mcpFleetConfirm.test.ts`, `notDeployed.test.ts` (new);
  `confirm.test.ts` (its helper reads the answer object).
- `deployments/hedera-testnet.example.json`, `deployments/README.md`.
- `docs/runbook-testnet.md`; `docs/contracts/fleet-host-api.md` (the kit routes, the replay
  refusal, the AI purchase, the `usdc-cost` line with a null receipt hash).

## The AI decision (`createGatewayAiDecider`)

Per turn that proposes a buy: (1) I1 with the workstation's code: the gateway's key admitted now
for `inference`, its HPKE key from `admissionOf`, its signed `/model-attestation`; (2) the agent's
Circle USDC (`balanceOf`); under 0.015, `topUp(0.36, missing)`, which the host cuts to the vault's
top-up room; (3) `/v1/chat/completions` (`buildAiMessages`, `max_tokens` 200, `temperature` 0)
sealed with `sealInner`, posted with the CLI's `createX402Payer` (its hook: Hedera testnet,
`exact`, Circle USDC, **I16 `checkPayTo` before the agent key signs**, then the per-agent caps
0.015 per call and 0.40 per UTC day) and the agent's signer; (4) `openInner`, `checkReceipt`
(admitted signer, `inference`, payer = the agent, request hash), the receipt's amount = the paid
amount, then `parseAiAnswer`. Any failure → `{ ok: false }` → `decision: "skip"`, no trade. The
purchase (amount, settlement transaction, the gateway's account) goes to `ledger-<agent>`.

## Tests

- `pnpm --filter @am/fleet-host typecheck` and `test`: **12 files, 104 tests** (81 before):
  - boot on the kit (7): the kit's `/attestation` (role `fleet-host`, the machine's address and
    HPKE key), `/health`, `POST /attestation/renew` (a new quote), the registration file; a sealed
    launch opened with the machine's HPKE key, the birth certificate verified (sdk) as signed by
    the machine key, the same sealed bytes again → 400; AI off without `GATEWAY_URL`, on with it;
    another role or registry refused; the deployments loader ("not deployed yet" when absent,
    malformed, without `EnclaveRegistry`; the example parses); the env defaults, a bad variable named
    without its value;
  - the AI decider against a fake gateway on the **real kit `Machine` and the real `installGateway`**
    (fake RedPill, fake facilitator that checks the transfer is signed by the agent's key) (9):
    the full purchase (top-up once, one 402 then one paid retry, the receipt, the answer clamped);
    no top-up when funded; **payTo not the identity's agent wallet → refused, the signer never
    called, nothing verified by the facilitator, no model call**; gateway not admitted → no sealed
    request at all; **a receipt naming another payer → refused** (the purchase still reported);
    **a 503 from the gateway → no decision, nothing signed or paid**; a 402 above one decision's
    price → refused before signing; no top-up possible → nothing sent; the agent signer's transfer
    (amounts, fee payer, signature checked with the agent's public key; mainnet and HBAR refused);
  - host level (2): the cost of a decision refused after payment is written, no swap; a top-up of
    10 USDC is cut to the 0.40 cap, a second one sends nothing;
  - compose and image (3): `fleetHostCompose` on the filled example passes I14, measures
    `GATEWAY_URL` and `ENCLAVE_REGISTRY`, passes only `PUBLIC_URL`, `HEDERA_JSON_RPC_BACKUP_URL`,
    `MACHINE_OPERATOR` encrypted, and its clear environment parses with `readMachineEnv` and
    `readFleetHostEnv`; an unpinned image is refused; the Dockerfile keeps `packages/cli`, needs the
    deployments file, runs `main.ts` as `node`;
  - server (2): replay refused; only the two kit routes reach the kit's app.
- `pnpm --filter @am/cli typecheck` and `test`: **16 files, 145 tests** (134 before): the MCP
  server's real dialog given to lane C's `fleet_launch`: declined, cancelled, accepted without the
  field, a wrong budget, no dialog capability → the exact code, nothing signed; the right budget →
  signed; `deployments` and `fleetHostUrl` passed; without a deployments file: no contract address,
  the bridge's machine check says `not-deployed` before any request, `fleet_launch` says "Not
  deployed yet" before the dialog.
- Root `pnpm typecheck`: all 12 packages pass. Root `pnpm test`: claude-plugin 50, sdk 295 (+6
  skipped), attacker 82, kit 45, api 92, cli 145, video-cut 106, web 32, deploy 30, gateway 20,
  trapped-demo 130, fleet-host 104. 0 failed.
- Nothing ran against a network; no key, no transaction.

## Libraries

None new. Used: `@hiero-ledger/sdk` 2.91.0 (`TransferTransaction`, `signWith`, `PublicKey.verifyTransaction`
in tests), `@x402/fetch` / `@x402/hedera` 2.33.0 through `@am/cli`, `viem` 2.58.8, `zod` 4.6.7,
`yaml` 2.9.1 (tests only, already in the lockfile). Workspace: `@am/enclave-kit`, `@am/cli`,
`@am/gateway` (tests), `@am/enclave-deploy` (tests).

## Decisions to check (by the team)

1. **One x402 payment per decision** (0.015, spec S6 § 2), not a credit pack: no credit token, so
   the agents need no credit proof. Packs would cut facilitator calls by 10 (Blocky402 ≈ 50 paid
   calls a minute for the whole gateway) but tie 0.15 of budget per agent.
2. **Top-up:** when the agent has less than 0.015, it asks 0.36 (24 decisions), cut by the host to
   the least of the top-up cap left, the token's per-operation maximum and its window; nothing is
   sent below the missing amount. About one `topUp` a day per agent (spec S6: "1 `topUp` par jour").
3. **Per-agent caps in the decider:** 0.015 per call (`AI_MAX_PRICE`), and per UTC day the agent's
   own vault top-up cap (`topUpDailyCap` of its rules, what the owner confirmed), in memory.
   `AI_DAILY_CAP` is now only an optional host-wide ceiling (unset by default). Changed in review.
4. **The gateway is checked every turn** (attestation GET, chain reads, model attestation): no
   cache, since turns are hourly.
5. **A paid decision refused afterwards** (bad receipt, unreadable answer) is still written as a
   `usdc-cost` line, with `receiptHash: null`.
6. **The fleet host serves before it is admitted** (the owner's tools check `isAdmitted(host,
   "fleet-host")` first, I1); it stops at boot without a deployments file or with another registry.
7. **The deployments file is baked into the fleet host's image** (measured with it); `GATEWAY_URL`
   is a measured compose setting, so the gateway is deployed first; `GATEWAY_KEY` (a pin) is
   optional, since the gateway's key changes at every restart.
8. **The agents' HCS writes stay on the host's Hiero writer** (`createHieroAgentHcs`): the kit's
   writer (`createHederaOps`) takes `MachineKeys` and builds a `PrivateKey` from the raw bytes
   (`privateKeyBytesForHederaSdk`); an agent key never gives them (it signs through
   `setOperatorWith`). Using the kit's writer would mean exporting the agent's raw key.
9. **A fleet host Dockerfile of its own** (`enclave/fleet-host/deploy/fleet-host.Dockerfile`): the
   shared one deletes `packages/cli`, which the AI decision imports. Same base image and rules.
10. **`@am/cli/gateway-client`** (a new export of `packages/cli`, re-exports only) so the fleet host
    imports the workstation's checks instead of copying them; `@am/cli` is now a production
    dependency of the fleet host (its image carries the CLI's dependencies, MCP SDK included).
11. **Fleet tools without a deployments file** now say "Not deployed yet: deployments/hedera-testnet.json
    is not there…" (code `not-supported`, unchanged); missing relays or host keep the old message.
    One line in `packages/cli/src/mcp/fleet/tools.ts` (lane C's folder).
12. **"Accepted without the field"** (OpenCode 2's behaviour): the MCP SDK rejects the answer
    against the form's required field, so the confirmer sees an error → `confirmation-declined`,
    not `-invalid`. Nothing is signed either way.
13. **Kit routes on the host's port:** only `POST /attestation/renew` and the registration file go to
    the kit's app; the host keeps its own `/health` (no `admitted` field there; the kit's health has
    one but is not served).
14. **The example deployments file** uses `0x…e1` to `0x…e4` and empty `contractId` and topics for
    our contracts, the real public constants for the rest.

## Requests to the lead

1. **Platform HCS topics:** no script creates `machines`, `skills`, `verify` and writes them into
   `deployments/hedera-testnet.json` (the recorder writes `""`). Needed before the first admission
   (`--machines-topic`). Runbook step 2 says so.
2. **Skills on chain:** no script for `SkillRegistry.publish` / `setStatus`, and no verifier service
   (`store_publish` is `not-supported`): runbook step 8 is blocked until lane E or the lead adds them.
3. **Faucet and demo runner** (spec S4 § 3) are not in the repository: the demo credit of `init`
   and the site's "Try it" have no server.
4. **`.env.example`** names `HEDERA_OPERATOR_ID`/`HEDERA_OPERATOR_KEY`; `enclave/deploy/src/cli/admit.ts`
   reads `OPERATOR_ID`/`OPERATOR_KEY`. Align one on the other (the runbook uses the script's names).
5. **`enclave/deploy/README.md`** says the fleet host uses `machine.Dockerfile`: point it to
   `enclave/fleet-host/deploy/fleet-host.Dockerfile`; `enclave/deploy/config/fleet-host.example.json`
   duplicates `enclave/fleet-host/deploy/fleet-host.example.json` (mine adds `GATEWAY_URL`): keep one.
6. **`admit.ts`** without a deployments file says "ENCLAVE_REGISTRY is not set and
   deployments/hedera-testnet.json has no EnclaveRegistry": could start with "not deployed yet" like
   every other reader (lane A's folder).
7. **`docs/status.md`:** integration row "fleet host on the kit (entry, compose, image), AI decision
   bought in x402 after I16, MCP exact confirm, deployments example, runbook; fleet-host 104, cli 145".

## What must be wired with the other lanes

- **Lane A (gateway):** deploy and admit the gateway before building the fleet host's compose
  (`GATEWAY_URL` is measured there); its ERC-8004 identity must be registered (`agentWallet` = its
  key) or every agent's purchase is refused by I16 (`no-agent-id`).
- **Lane B (site, API):** a `usdc-cost` line may have `receiptHash: null` (paid, refused); the fleet
  host's `/attestation` is now the kit's document (role `fleet-host`, `erc8004.agentId`,
  `ledgerTopic`).
- **Lane C (fleet):** the launch request's `aiModel` must be the host's `AI_MODEL` (the host refuses
  another model at launch, 400 `bad-request`); `aiModel: null` means no AI at all (no top-up, no
  purchase).
- **Lane D (CLI):** nothing more; the bridge's and the MCP's payer handles both sign credit proofs.

## Blockers

None for the code. Live checks left for the first testnet run (runbook): the agent's x402 transfer
accepted by Blocky402 with the facilitator as fee payer; `balanceOf` on Circle USDC's ERC-20 facade
for an alias account; a hollow agent account receiving Circle USDC from `topUp` (auto-association).

## Review (4/12, fix pass)

Main merged (`74d8e10`, no conflict, lockfile unchanged). Root `pnpm typecheck` green (17 packages);
root `pnpm test` green: claude-plugin 50, sdk 301 (+6 skipped), attacker 82, api 92, kit 45,
faucet 11, cli 150, verifier 57, video-cut 106, well-known 6, deploy 30, gateway 20, web 32,
trapped-demo 130, demo-runner 20, fleet-host 114, skill-base 72 (+4 skipped).

Applied (each with a test; the new tests of findings 5, 6 and 7 were run against the old code and fail there):
1. **(major) One host-wide AI day cap** → each agent's day cap is its own vault `topUpDailyCap`
   (passed as `AiAgentContext.dailyCap`); `AI_DAILY_CAP` is only an optional ceiling; a counter is
   kept when the cap changes. Tests: 30 decisions in a day at the 10-minute cap (2.376 USDC); a host
   ceiling still refuses before signing; the host passes the rules' cap. (`ace1081`)
2. **AI bought for an agent launched without AI, and the model ignored** → the decider is called only
   when `record.aiModel !== null`; a launch with another model than the decider's is refused (400).
   Tests: no decide, no top-up, the rule's swap still made; another model refused. (`e56a25b`)
3. **Top-up not cut by the owner's allowance** → `readTopUpRoom` also takes the least of the owner's
   HIP-336 allowance to the vault and the owner's balance (ERC-20 facade of the top-up token; a read
   that fails does not cut). The fake chain now has the token and refuses `topUp` above allowance or
   balance. Tests: 0.28 left → one top-up of 0.28, then none; balance 0.05 → 0.05. (`8c2d1cb`)
4. **A payment of unknown settlement dropped** → `PaymentRefusedError.unconfirmed` (cli) names a
   payment signed and sent whose request then failed; the decider returns `unconfirmed` for it and
   for any paid path without a transaction, reports a settled purchase on a non-200 outer answer,
   and catches any error after payment with what was paid. The host writes an `error` journal line
   ("A payment of 0.015 USDC to 0.0.x … its settlement is not known") and a log line, since a
   `usdc-cost` ledger line needs a transaction. Tests in payments, gatewayAi and fleetHost. (`73c21ce`)
5. **Concurrent activation** → an in-flight promise (`record.activating`) set before the first
   await; concurrent calls join it; cleared on failure so a retry works. Test: two activations
   together give one registration and two topics. (`1b4364f`)
6. **Parallel bridge requests each buy a pack** → one purchase in flight per (model, gateway);
   `put` keeps other usable packs; `consume` and `drop` act on the pack's token only. Test: three
   parallel requests, one signature, one pack with 7 left. (`0ff7918`)
7. **Stale lock broken twice** → the lock folder holds a random owner token; a stale lock is removed
   only under a breaker lock (`<lock>.break`) and only if its token and age are unchanged; a holder
   removes the lock at the end only if the token is still its own. Tests: 6 contenders on a stale
   lock, 10 rounds, one holder at a time; a broken holder does not remove the next one's lock;
   timeout. (`1e1548c`)

Rejected: none.

Still open:
- The decider's day counter is in memory and per UTC day, while the vault's top-up window is a
  rolling 24 h: the vault stays the real bound (the agent only spends what `topUp` sent it).
- The release of a lock checks the token and then removes the folder: a holder that kept the lock
  past `staleMs` and is broken in that instant could still remove the new lock (two steps, not one).
  Only reachable when a task holds the lock over 30 s; the spending task takes milliseconds.
- An unconfirmed payment is in the journal, not the ledger (the ledger format requires a
  transaction). If the team wants it on the ledger, the sdk's `LedgerLineSchema` would need a
  "pending" form: a request to the lead, not done here.
