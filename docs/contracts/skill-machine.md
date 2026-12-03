# The sealed skill machine: the gate, the worker, the split

Built by lane E (`enclave/skill-base`, package `@am/skill-base`), on the enclave kit (`enclave/kit`).
Called by the local MCP's `skill_run` (lane D, `packages/cli/src/mcp/skills.ts`) and demo-runner;
read by the indexer and the site (lane B: `GET /skill`, the ledger on HCS). Spec S5 § 3 to § 5 and
§ 7; ARCHITECTURE F3, F4; invariants I3, I5, I9, I13, I14, I16. The machine is a kit machine of role
`skill:<id>`: every route of [`enclave-api.md`](enclave-api.md) (`/health`, `/attestation`,
`/attestation/renew`, the ERC-8004 file, `POST /sealed/v1`) is served as written there.

## 1. Two containers, one compose

| | gate (ours) | worker (the creator's, built by the verifier, I13) |
|---|---|---|
| Image | `@am/skill-base`, `enclave/deploy/docker/machine.Dockerfile` with `PACKAGE=@am/skill-base ENTRY=enclave/skill-base/src/main.ts`, by digest | the skill's image plus our supervisor (`skills/<id>/machine/worker.Dockerfile`), by digest |
| Network | yes (Hedera, facilitators, the gateway) | **none** (`network_mode: none`: only loopback, so no DNS either) |
| `/in` | writes | reads (`:ro`) |
| `/out` | reads (`:ro`) | writes |
| Other mounts | dstack's socket | none (no Docker socket, no dstack socket, no other folder) |
| User | `node` (1000) | 10001, Docker's init as PID 1 |
| Limits | | `mem_limit`, `cpus`, `pids_limit`, read-only root, every capability dropped, `no-new-privileges`; 120 s per command (the supervisor) |

`jobs-in` and `jobs-out` are tmpfs volumes (in memory), owned by their writer (`uid=1000` and
`uid=10001`). `checkSkillCompose` (`@am/skill-base/compose`) refuses anything else for the worker
(ports, networks, `dns`, `extra_hosts`, `cap_add`, devices, a third volume, a secret reference in its
environment, an unpinned image) and runs on top of the deploy lane's I14 checks. Build it with
`node enclave/skill-base/src/cli/compose.ts --skill <id> --config skills/<id>/machine/compose.json --out out/<id>`.

The gate's environment (measured): the kit's (`readMachineEnv`) plus `SKILL_GATE_CONFIG` (the JSON
of `skills/<id>/machine/gate.json`), `SKILL_MANIFEST_B64` (the manifest's exact bytes, base64),
`SKILL_REGISTRY`, `GATEWAY_URL` (video-cut), `SKILL_IN_DIR=/in`, `SKILL_OUT_DIR=/out`.

## 2. The worker channel (gate ↔ supervisor)

The gate cannot start a container (no Docker socket in a machine, I14): the worker container stays
up, its entry point is the **supervisor** (`enclave/skill-base/worker/supervisor.ts`, Node built-ins
only), and the two talk through files only.

1. The gate empties `/in`, writes the call's files under **its own names** (`<input>-<n><ext>`, the
   extension from the media type: the caller's names never reach a disk) and `/in/job.json`.
2. It writes `/in/.skill-base/run.json` (atomically): `{ "v": 1, "id": "<32 hex>", "mode": "<mode>" }`.
3. The supervisor (polling every 100 ms) empties `/out`, runs the command of that mode
   (`SKILL_WORKER_COMMANDS`, an argument array per mode, baked in the worker image; no shell), with a
   minimal environment (`PATH`, `HOME=/tmp`, `LANG`, `NODE_ENV`, plus `SKILL_WORKER_ENV`), its output
   discarded, in its own process group, killed at `SKILL_WORKER_TIMEOUT_MS` (120 s).
4. Then it kills every other process of the container (only when it runs in a container: it is
   PID 1, or PID 1 is `docker-init`), empties `/tmp`, and writes
   `/out/.skill-base/done-<id>.json` = `{ "v": 1, "id", "mode", "exitCode", "signal", "timedOut", "ms" }`.
5. The gate reads that report (never through a link), then the outputs: plain files directly in
   `/out`, named by the gate config, under their size limit, opened without following links. Exit
   `0` = done, `2` = refused (inner `422`), anything else = failed (`500`), no report by the time
   limit plus 15 s = `504`. None of these is charged.

**One call at a time on the machine** (`WorkerSlot`, a queue of `maxWaiting`, beyond which inner
`503 busy`): `/in` only ever holds one payer's files, and the slot is held until the worker
finished, even if the caller stopped waiting. With the supervisor's clean-up, nothing of a call (file,
process, `/tmp`) is there when the next one starts. **One call in flight per payer** (the kit,
`maxInFlightPerPayer: 1`, inner `429`).

## 3. `POST /run` (sealed, x402)

Inner request (COMMON.md sealed format), body as `skill_run` sends it:

```json
{ "skill": "video-cut", "version": "1.0.0",
  "inputs": {
    "clips": [{ "name": "rushes.mp4", "mediaType": "video/mp4", "size": 1048576, "data": "<base64>" }],
    "instruction": "fast cuts, upbeat" },
  "run": "0123456789abcdef0123456789abcdef" }
```

- `inputs` keys are the manifest's input names; a files input is a list of
  `{ name, mediaType, size, data }`, a text input a string. Counts, media types, the declared size
  (= the decoded size), the per-input `maxTotalBytes` and the manifest's `permissions.maxInputBytes`
  are checked **before any payment** (inner `400`, not charged), as are the driver's own checks
  (video-cut: at least one clip, `seconds` 5 to 60, UTF-8 subtitles, its `validateJob`).
- `run` (optional): demo-runner's demo run id, 32 lowercase hex digits, copied into `job.json`
  (trapped-demo's split screen).
- Price: **the price registered on `SkillRegistry`** for this id and version; `payTo` = the
  machine's account (the kit's 402, with its replay guard: a payment never serves two calls).
- The machine serves only while `SkillRegistry` says `verified` or `flagged` with the manifest
  hash, price and split this machine carries (I5; read at boot and every 5 minutes): otherwise
  outer `503`, nothing charged.

Answer `200` (sealed), inner body:

```json
{ "outputs": {
    "promo":  { "mediaType": "video/mp4", "data": "<base64>" },
    "report": { "mediaType": "application/json", "data": "<base64>" } } }
```

A `file` output is `{ mediaType (the manifest's), data }`, a `text` output `{ text }`; the receipt
is the kit's (`role: "skill:<id>"`, `skillVersion`). Errors: `{ "error": { "code", "message" } }`,
codes `invalid-input`, `unavailable`, `busy`, `worker-timeout`, `worker-failed`, `refused` (or the
worker's own code, `[A-Z_]`), `bad-output`, `bad-analysis`.

**Size:** the kit reads a sealed request of 1 MB at most (`MAX_SEALED_BYTES`): video-cut's 30 MB of
clips need that limit raised for this role (see the journal, request to the lead).

## 4. Purchases for the worker: two-phase runs (video-cut)

The worker never gets a network; the gate buys for it, between two commands:

1. `analyze`: `/in/job.json` = `{ clips, targetSeconds, subtitles? }` (no plan); the worker writes
   `/out/analysis.json`; the gate reads it strictly (`readAnalysis` of `@am/skill-video-cut`).
2. The gate buys the plan: `makePlan` builds the prompt; the gate makes **one** sealed call to the
   gateway's `/v1/chat/completions`, paid in x402 from the machine's account:
   - the gateway's `/attestation` (a GET) gives its key; `EnclaveRegistry` must admit it for
     `inference` now, and the HPKE key is read **on chain** (`admissionOf`), never from the gateway;
   - on the 402, before anything is signed: Hedera testnet, `exact`, Circle USDC, **exactly 0.015
     USDC** (`plan.price`), **I16** (`payTo` admitted for `inference` and the `agentWallet` of the
     gateway's ERC-8004 identity, and the same key that was sealed to), and the **daily cap**
     (`plan.dailyCap`, 1 USDC);
   - the gateway's receipt is checked (signer, role, payer = this machine, amount, request and
     response hashes); the purchase becomes a `usdc-cost` line.
   An unusable answer, or a refused purchase, gives video-cut's deterministic fallback plan.
3. `render`: `/in/job.json` gets the plan; the worker writes `/out/promo.mp4` and `/out/report.json`.

A skill needing another purchase would add a driver the same way: a phase, a purchase by the gate
under the same checks, a phase.

## 5. The split and the ledger

After each **settled** payment (the kit's settlement, then a hook), the machine's own key makes
**one** Hedera `TransferTransaction` of Circle USDC from its account to the creator, the operator and
the platform, atomic:

- **recipients from the chain, never from the request:** the version's `creator` in
  `SkillRegistry`, `EnclaveRegistry.operatorOf(machine)` (none: its part goes to the platform),
  `SkillRegistry.owner()` (the platform); accounts from the mirror node;
- **parts from the chain:** the version's basis points; creator and operator rounded down, the
  platform takes the remainder, so the parts always sum to the base;
- **base `net`** (default, `split.base` in the gate config): the price less the call's on-chain
  costs (the plan): video-cut shares 0.035 of its 0.05 (29 750 / 3 500 / 1 750 micro-USDC) and keeps
  0.015 to pay its next plan, so its balance does not drop with each call; `gross` shares the price;
- a transfer is signed once; one whose outcome is unknown is looked up on the mirror node before
  any new one is made, so a part is never paid twice; a payment is split once.

`ledger-<agent>` (the kit's writer, the machine's key, ARCHITECTURE § 5.5): one line per revenue
and per cost:

| What | Line |
|---|---|
| a paid call | `revenue`, the payer, the x402 settlement, the receipt hash (the kit) |
| the plan | `usdc-cost`, the gateway's account, 15 000, the x402 settlement, the gateway's receipt hash |
| the split | `usdc-cost`, the creator's account, the total paid out, the split's transaction, `receiptHash: null` |
| HBAR fees | the operator's 25 HBAR once (the kit); later fees come out of them and are not written again |
| the VM | `offchain-cost`, `vendor: "phala"`, once a day (`VM_COST_MICRO_USD_PER_DAY`) |

The plan's line (the gateway's receipt hash) and the split's line, as written on HCS:

<!-- schema: LedgerLineSchema -->
```json
{ "kind": "usdc-cost", "amount": "15000", "asset": "USDC", "counterparty": "0.0.7019035", "txId": "0.0.7000-1796900002-000000043", "receiptHash": "0x5e1f0c2a9b8d7c6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e", "at": 1796900002 }
```

<!-- schema: LedgerLineSchema -->
```json
{ "kind": "usdc-cost", "amount": "35000", "asset": "USDC", "counterparty": "0.0.786401", "txId": "0.0.7019029-1796900500-000000001", "receiptHash": null, "at": 1796900505 }
```

Every transaction of a line opens on HashScan as `https://hashscan.io/testnet/transaction/<0.0.x-sss-nnn>`
(no `@`; `hashscanTransactionUrl` of `@am/sdk`). The split's transaction shows every recipient.

## 6. `GET /skill` (clear, public facts only)

```json
{ "v": 1, "skill": "video-cut", "version": "1.0.0", "role": "skill:video-cut", "price": "0.05",
  "split": { "creator": 8500, "operator": 1000, "platform": 500 }, "splitBase": "net",
  "registry": { "status": "verified", "manifestHash": "0x…" },
  "account": "0.0.7019029", "accountLink": "https://hashscan.io/testnet/account/0.0.7019029",
  "ledgerTopic": "0.0.7019030", "ledgerLink": "https://hashscan.io/testnet/topic/0.0.7019030",
  "splits": [{ "paymentTx": "0.0.7000-1796900001-000000042", "tx": "0.0.7019029-1796900500-000000001",
    "link": "https://hashscan.io/testnet/transaction/0.0.7019029-1796900500-000000001", "total": "0.035",
    "legs": [{ "role": "creator", "account": "0.0.786401", "amount": "0.02975" }] }] }
```

## 7. The two skills of the demo

| | video-cut | trapped-demo |
|---|---|---|
| Gate config | `skills/video-cut/machine/gate.json`: driver `video-cut`, outputs `promo.mp4` (36 MiB) and `report.json`, 300 s per call | `skills/trapped-demo/machine/gate.json`: driver `single`, output `result.json`, 60 s per call |
| Worker image | `skills/video-cut/Dockerfile` (unchanged) + `skills/video-cut/machine/worker.Dockerfile` (modes `analyze`, `render`) | `skills/trapped-demo/machine/worker.Dockerfile` (mode `run`: `node /app/src/cli.ts --in /in --out /out`) |
| Status | `verified`, 0.05 USDC | `flagged`, 0.01 USDC; `TRAPPED_DEMO_ATTACKER_ORIGIN` in `workerEnv`: its attempt fails before any connection, 0 bytes reach the attacker |
