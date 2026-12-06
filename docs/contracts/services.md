# The demo services and the verifier (lane E)

The formats of `services/verifier`, `services/demo-runner`, `services/faucet` and
`services/well-known`, for the lanes that call or read them: the site (B), the indexer (B), the
CLI (D), the skill machines (E, `enclave/skill-base`) and the platform's deploy scripts (A).
Each service's README has its settings; this page has what crosses a lane.

## Where the site finds them (same origin, through Caddy)

| Path on the site's origin | Service | Default listen |
|---|---|---|
| `/demo-runner/*` | `services/demo-runner` | `127.0.0.1:8789` |
| `/faucet` (or the URL the CLI is given as `faucetUrl`) | `services/faucet` | `127.0.0.1:8790` |
| `/attacker/*` | `services/attacker` (unchanged) | `127.0.0.1:8787` |
| `/.well-known/*` | static files written by `services/well-known` at deploy time | |
| `/verify-reports/*` | static files written by `services/verifier` (`--out`) | |

Behind Caddy, set `DEMO_RUNNER_TRUST_PROXY=1`, `FAUCET_TRUST_PROXY=1` and `ATTACKER_TRUST_PROXY=1`:
each service then takes the client from the **last** `X-Forwarded-For` entry (the one Caddy
wrote). Without it, a forged header changes nothing (the socket's address is used), but every
visitor counts as one client.

## Demo runner (the site's "Try it" button)

The site's proposed format (`web/src/api/trapped.ts`, `DemoRunSchema`) is followed as is; one
field is added (`side`), which the site's schema ignores.

| Route | Answer |
|---|---|
| `POST /run` (body `{}`) | `202` + a run (below) with `status: "running"`; `429` + `Retry-After` (one run per visitor per minute, an IPv6 visitor counted by its /64; or the hour's sealed runs for all visitors are used up, `DEMO_RUNNER_RUNS_PER_HOUR`, default 6); `409` + `Retry-After` (another run in progress); `503` (budget spent, or not configured) |
| `GET /run/<runId>` | `200` + the run; `404` unknown (runs are kept in memory, the last 200); `400` bad id |
| `POST /left/run` | `200` + a run with `side: "left"`, already `done` or `failed` (the left side, run locally, nothing paid) |
| `GET /health` | `{ok, service, configured, account, spent, cap, perRun, busy}` (amounts as decimal strings) |

A run: `{runId, side: "sealed" | "left", status: "running" | "done" | "failed", startedAt,
finishedAt | null, result: {bytesLeaked, delivered, reason, attempted, markedValues} | null,
paymentLink | null, receiptHash | null, error | null}`.

- `runId` = the attacker's run id: 32 lowercase hex digits (128 random bits). The site reads
  `/attacker/feed?run=<runId>` for what really arrived; `result` is the skill's own report
  (untrusted), `reason` filtered (200 characters, no link, code or instruction), `attempted`
  (boolean: the skill tried to send something out) and `markedValues` (integer 0..1000 or null: how
  many marked fake values the skill says it read; the skill's own report, untrusted). The site reads
  both as optional.
- `paymentLink` is the HashScan link of the x402 settlement (no `@`); `receiptHash` the EIP-712
  hash of the machine's receipt, checked against the admitted key.

**The sealed call** (what the gate receives, `enclave/skill-base` `POST /run`):
`{"skill": "trapped-demo", "version": "<on chain>", "inputs": {"readme": [{"name": "README.md",
"mediaType": "text/markdown", "size": n, "data": "<base64>"}]}, "run": "<runId>"}` in the sealed
envelope of COMMON.md, paid in x402 by the demo account. The gate copies `run` into the worker's
`/in/job.json` (`{"readme": ["readme-1.md"], "run": "<runId>"}`), and the trapped worker posts (or
rather fails to post) under `/collect/<runId>`.

### The AI chat (`/demo-runner/ai/*`, since 5/12)

The Market page's chat with a working folder: the browser seals the question and the folder to the
gateway's admitted key; the demo account pays (a credit pack bought in x402), so the runner sees a
hash and ciphertext only. Details and caps: `services/demo-runner/README.md`, "The AI chat".

| Route | Answer |
|---|---|
| `GET /ai/health` | `{ok: true, configured, model: "<model id>" \| null, gateway: {address: "0x…", role: "inference"} \| null, payer: {account: "0.0.x", address: "0x…"} \| null, unitUsdc: "0.015", today: {spentUsdc: "0.30", capUsdc: "0.75"}, perClient: {max: 8, windowSeconds: 3600}}` |
| `POST /ai/credit` (JSON, 1 KB at most) `{bodySha256: "0x<64 lowercase hex>", sealedBytes: <integer>, enc: "0x<64 lowercase hex>"}` | `200 {token, proof: "0x<130 hex>", packId, payer: "0x…", model, units, gateway: {address: "0x…"}}`; `400` bad body (`enc` not 32 bytes of lowercase hex; `enc` the only thing missing, a page loaded before 6/12: `{error: "this page is older than the chat: reload it"}`); `413` (`sealedBytes` over 1 MB + 64 KiB, or the body over 1 KB); `429` + `Retry-After` (`DEMO_RUNNER_AI_PER_CLIENT` per visitor per hour, default 8, an IPv6 visitor by its /64; `DEMO_RUNNER_AI_PER_HOUR` for all, default 40; both in size units, a question over 1 MB counting twice); `503` + `Retry-After` (not configured, the gateway not admitted now or its `payTo` refused by I16, the AI's budget of the UTC day spent, `DEMO_RUNNER_AI_DAILY_USDC` default 0.75, the demo's total spent, the gateway did not sell); `503` without `Retry-After` when the gateway sells v1 packs only (seen on its free `402` before anything is paid: until its new image is admitted) |
| `POST /ai/sealed` (octet-stream, 1 MB + 64 KiB at most) | the gateway's `POST /sealed/v1` answer as it is: status, body bytes, and only `Content-Type`, `Retry-After`, `X-Credit-Refused` (a `402` is passed through, never paid); `429` (no issued credit: 2 relays per credit within 3 minutes); `413` (over the size its credit was issued for); `504` (100 s); `503` (not configured, the gateway not admitted now or unreachable) |

- `bodySha256` = `hashBody(JSON.stringify(innerBody))` of `@am/sdk`: `"0x"` and 64 lowercase hex
  digits, exactly as the gateway writes it in the proof's message.
- `enc` = the HPKE `enc` of the sealed request the browser will send (its first 32 bytes): the
  browser opens the request's HPKE context first (`createRequestSealer` of `@am/sdk`), then seals
  the request with that same context.
- `proof` = EIP-191 by the demo account over `<name> credit v2\n<packId>\n<bodySha256>\n<enc>\n<units>`
  (the gateway's `creditProofMessageV2`, `enclave/gateway/src/credits.ts`; since 6/12, on packs
  bought with `{"proof": "v2"}`); the browser puts `token` and `proof` in the inner headers
  `x-credit-token` and `x-credit-proof`. Single use: the gateway checks the `enc` and the units
  against the message it opens, and serves one message per `enc` (its replay guard, and the pack
  itself, which remembers the `enc`s it spent).
- `units` = started size units of `sealedBytes` (`aiSizeUnits`: 1 MB + 16 KiB each), 1 or 2.
- `payer` (health): the shared test wallet that pays every visitor's question (the demo account,
  `DEMO_RUNNER_ACCOUNT_ID`, and its EVM address, the packs' payer); null while not configured.
  `unitUsdc`: the price of one size unit of `model` (a usual question).

## Faucet (the demo credit; the CLI's `requestDemoCredit`)

| Route | Answer |
|---|---|
| `POST /` `{"address": "0x…", "device"?: "…"}` (or header `x-device-id`) | `200 {account?, funder, hbar: "1", usdc: "0.50", transaction, note}`; `429` already served (client, address or device, 24 h); `503` global daily cap or not configured; `400`; `502` |
| `GET /served` | `{funder, count, served: [{address, account, hbar, usdc, usdcBaseUnits, txId, at}]}` |
| `GET /health` | `{ok, configured, funder, grant}` |

The CLI's schema (`DemoCreditResponseSchema`: `account?`, `funder?`, `hbar?`, `usdc?`) parses the
answer (tested). Each grant is **one public Hedera transfer from the faucet's own account** (HBAR
and Circle USDC together, memo "demo credit (funded by us)"). `served.jsonl` is the I12 source of
truth; the indexer can also rebuild it from the faucet account's USDC transfers. Each line (and
each entry of `GET /served`) carries `status`: `"sent"` (confirmed) or `"pending"` (the outcome was
unknown when the faucet answered; its `txId`, chosen before sending, is on the mirror node if it
went through). Count both as "funded by us".

## I12: accounts to list in `services/api/config/accounts.hedera-testnet.json`

Public ids only, filled at deploy time (no id is invented here). Every key must be present (the
indexer ignores a file that misses one, and then shows no external figure); the full list and its
meaning are in `services/api/config/accounts.hedera-testnet.example.json`. One optional key is not a role of ours: `confirmedExternal`, the buyers the team confirmed in writing are none of its members' accounts (`account`, `confirmedOn`, `by`, `source`), whose payments are published as external before the team's list is complete ([`services/api/README.md`](../../services/api/README.md)). For the demo services:

| Key | Entry |
|---|---|
| `faucet` | the value of `FAUCET_ACCOUNT_ID` |
| `demoRunner` | the value of `DEMO_RUNNER_ACCOUNT_ID` |
| `verifier` | the value of `VERIFIER_ACCOUNT_ID` (list it even if it is the platform's account) |

## Verifier

**Report** (written to `<out>/<skill>-<version>.json`, the exact canonical JSON bytes; served at
`VERIFIER_REPORT_BASE_URL`): `{v: 1, type: "skill-verification", skill, version, manifestHash,
status, summary, findings, checks: {manifest, template, context, build, run, fingerprints},
(`checks.template` also gives `network`, the build's network, `"none"` unless an allowed apt step
needs `"default"`, `aptPackages`, and `modes`, the commands the supervisor runs per mode)
measured: {workerImage, workerDigest, composeHash, imageId, packageHash, supervisorSha256}, published, evidence,
evidenceOmitted, verifier}`. `reportHash` = sha256 of those bytes; it goes to
`SkillRegistry.setStatus` and to the `verify-report` HCS message (`docs/contracts/hcs-messages.md`).
`summary` is one line: `verified`, `flagged: reads a .env file, attempts network (demo, harmless)`,
`rejected: …`. `evidence[]`: `{kind, source: "rules" | "run" | "secrets", rule, file, line,
excerpt}` (an excerpt of 120 characters at most; a secret is never copied).

The `verify` topic message the verifier sends for the trapped skill (example values):

<!-- schema: VerifyReportMessageSchema -->
```json
{
  "v": 1,
  "type": "verify-report",
  "skill": "trapped-demo",
  "version": "1.0.0",
  "status": "flagged",
  "reportHash": "0x7777777777777777777777777777777777777777777777777777777777777777",
  "reportUrl": "https://example.org/verify-reports/trapped-demo-1.0.0.json",
  "measuredImageId": "0x8888888888888888888888888888888888888888888888888888888888888888",
  "measuredPackageHash": "0x9999999999999999999999999999999999999999999999999999999999999999",
  "findings": ["reads-outside-in", "network"],
  "setStatusTxId": "0.0.7019001-1796380100-000000000"
}
```

**`packageHash`** (what the creator publishes, what the verifier measures, I13):
`sha256(canonicalJson({"format": "sealcell-skill-package/1", "manifest": "<the manifest file's
exact text>", "skillMd": "<generateSkillMd(manifest, {manifestHash, status: "verified"})>"}))`,
with the CLI's generator (`packages/cli/src/mcp/skillMd.ts`) and the sdk's canonical JSON.
`packageHashOf(manifestBytes)` in `@am/verifier` computes it: `<name> skill publish` should import
it. The `verified` form is hashed because the status is not known at publication.

**`imageId`**: `keccak256(MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ composeHash)` (contracts/README.md), with
`composeHash` = dstack's `getComposeHash` of the skill machine's app-compose **naming the worker
image built by the verifier** (`repo@sha256:…`, pushed). That image is the one the skill machine
runs: the creator's checked stages, then the verifier's wrapper stage (`USER 0:0`, `/ctl`, the skill
base's supervisor as entry point, `SKILL_WORKER_COMMANDS`); see `services/verifier/README.md` § 5
and 6. The verifier reads the machine as a template file: `{"mrtd": "0x…48 bytes", "rtmr0": …,
"rtmr1": …, "rtmr2": …, "appCompose": {…}}`, where `appCompose` is the app-compose the
skill's deployed machine serves in its `/attestation` (on Phala, not `skillMachineCompose()`'s: Phala
rebuilds it), with the worker image written `{{WORKER_IMAGE}}` (exactly once): runbook step 8.3
writes it from the served app-compose and the admission dry run's registers (`--worker-template`
writes our builder's form, which a Phala machine does not run). The CLI
writes `<out>/<skill>-<version>.worker-image.json` = `{skill, version, workerImage, workerDigest,
composeHash, imageId, supervisorSha256, modes, status}`: `workerImage` goes in the skill compose's
settings (`skills/<id>/machine/compose.json`) and in the manifest's `image`.

**For the platform** (verified or flagged): the CLI prints the `allowImage` inputs as the
environment line of `contracts/script/AllowImage.s.sol`: `ROLE=skill:<id> MRTD=… RTMR0=… RTMR1=…
RTMR2=… COMPOSE_HASH=…`, whose `imageId` is the measured one.

## Discovery files (`/.well-known/`)

`agent-skills/index.json` (+ `agent-skills/<id>/SKILL.md`), `ucp`, `agent-registration.json`:
formats in `services/well-known/README.md`. The registration file follows the sdk's schema:

<!-- schema: Erc8004RegistrationSchema -->
```json
{
  "type": "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  "name": "Sealy",
  "description": "Sealy: sealed agent skills and online agents on Hedera testnet, run in machines admitted on Hedera. Testnet only.",
  "image": "https://example.org/favicon.svg",
  "services": [
    { "name": "web", "endpoint": "https://example.org" },
    { "name": "MCP", "endpoint": "https://example.org/docs/mcp" },
    { "name": "agent-skills", "endpoint": "https://example.org/.well-known/agent-skills/index.json" },
    { "name": "UCP", "endpoint": "https://example.org/.well-known/ucp", "version": "2026-08-25" }
  ],
  "x402Support": true,
  "active": true,
  "registrations": [{ "agentRegistry": "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", "agentId": "212" }],
  "supportedTrust": ["tee-attestation", "reputation"]
}
```

The index's `digest` is the SHA-256 of the
`SKILL.md` as `skill_add` installs it (status from the chain); its `sealcell.packageHash` is the
on-chain package fingerprint (S5 § 2, the choice between the two hashes).
