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
| Image | `@am/skill-base`, `enclave/deploy/docker/machine.Dockerfile` with `PACKAGE=@am/skill-base ENTRY=enclave/skill-base/src/main.ts` (keeps `skills/video-cut` for video-cut's driver), by digest | built by the verifier: the skill's checked stages, then its wrapper stage with our supervisor as entry point (`services/verifier`, I13; `skills/<id>/machine/worker.Dockerfile` documents the same recipe), by digest |
| Network | yes (Hedera, facilitators, the gateway) | **none** (`network_mode: none`: only loopback, so no DNS either) |
| `/in` | writes | reads (`:ro`) |
| `/out` | reads (`:ro`) | the creator's command writes |
| `/ctl` | reads (`:ro`) | the supervisor writes (root); the command only reads |
| Other mounts | dstack's socket | none (no Docker socket, no dstack socket, no other folder) |
| User | `node` (1000) | the supervisor: root with **only** `KILL`, `SETUID`, `SETGID` (`cap_drop: [ALL]`); the creator's command: **10001, no capability**; Docker's init as PID 1 |
| Limits | | `mem_limit`, `cpus`, `pids_limit`, read-only root, `no-new-privileges`; `worker.timeoutMs` per command (the supervisor; 120 s by default, video-cut 75 s, see § 2.1) |

`jobs-in`, `jobs-out` and `jobs-ctl` are tmpfs volumes (in memory), owned by their writer
(`uid=1000`, `uid=10001`, `uid=0`), mounted with `nocopy` (Docker never gives a volume the owner of
the image's folder at that path). Why two users in the worker: the command must never be able to
write the done report nor signal the supervisor; otherwise a hostile command could forge
"done", get the gate to release the machine while it keeps running, and hand one payer's inputs
to the next payer. `checkSkillCompose` (in `@am/enclave-deploy`, re-exported by `@am/skill-base/compose`) checks the
worker service against an allowlist (§ 1.1); `checkDockerCompose` runs it, and the binding
(`checkSkillComposeBinding`: the manifest in the gate's environment is the role's skill, agrees with
the gate config, names the worker image unless still a placeholder), for every `skill:<id>` role and
every compose with a `gate` or `worker` service: the deploy wrapper and the admission script (on the
served app-compose) cannot skip them. The admission of a skill machine also requires the app-compose
it must be running (`admit.ts --expected-compose`): on Phala, the one the deployed machine serves in its
`/attestation`, since Phala rebuilds the app-compose around the docker compose file that
`node enclave/skill-base/src/cli/compose.ts --skill <id> --config skills/<id>/machine/compose.json --out out/<id>` builds (runbook step 8.3).

### 1.1 What `checkSkillCompose` accepts

- Top level: `services` (exactly `gate` and `worker`) and `volumes` (exactly `jobs-in`, `jobs-out`,
  `jobs-ctl`, each `driver: local`, `driver_opts` = `type: tmpfs`, `device: tmpfs`,
  `o: size=<n>[k|m],uid=<owner>,gid=<owner>,mode=0755` and nothing else).
- The worker, **an allowlist of keys**: `image` (by digest), `restart` (`unless-stopped`),
  `network_mode: none`, `environment`, `volumes` (exactly the three above), `read_only: true`,
  `tmpfs` (only `/tmp:size=<n>`), `cap_drop: [ALL]`, `cap_add` = exactly `KILL`, `SETGID`, `SETUID`,
  `security_opt` = exactly `[no-new-privileges:true]`, `logging` (the template's `json-file`),
  `user: "0:0"`, `init: true`, `mem_limit`, `memswap_limit`, `cpus`, `pids_limit`. Anything else is
  refused: `entrypoint` or `command` (they would skip the supervisor), another `security_opt`
  (`seccomp`, `apparmor`, `systempaths`), `shm_size`, `ipc`, `runtime`, `group_add`, devices…
- The worker's environment: only `SKILL_WORKER_TIMEOUT_MS` (1000 to 600000) and `SKILL_WORKER_ENV`
  (a JSON object of strings whose names do not start with `SKILL_WORKER_` or `SKILL_BASE_`), no
  `${…}` reference. (In a container the supervisor also ignores any other setting.)
- The gate: exactly its four volumes, `security_opt` exactly `[no-new-privileges:true]`, and no
  `entrypoint`, `command`, `network_mode`, `privileged`, `cap_add`, `pid`, `ipc`, `devices`,
  `volumes_from`, `user`, `userns_mode`, `runtime`.

The gate's environment (measured): the kit's (`readMachineEnv`) plus `SKILL_GATE_CONFIG` (the JSON
of `skills/<id>/machine/gate.json`), `SKILL_MANIFEST_B64` (the manifest's exact bytes, base64),
`SKILL_REGISTRY`, `GATEWAY_URL` (video-cut), `SKILL_IN_DIR=/in`, `SKILL_OUT_DIR=/out`, `SKILL_CTL_DIR=/ctl`.

## 2. The worker channel (gate ↔ supervisor)

The gate cannot start a container (no Docker socket in a machine, I14): the worker container stays
up, its entry point is the **supervisor** (`enclave/skill-base/worker/supervisor.ts`, Node built-ins
only), and the two talk through files only.

1. The gate empties `/in`, writes the call's files under **its own names** (`<input>-<n><ext>`, the
   extension from the media type: the caller's names never reach a disk) and `/in/job.json`. The
   extension comes from the gate's table (`EXTENSIONS`, `enclave/skill-base/src/inputs.ts`): for a
   media type with several extensions in the sdk's `SKILL_FILE_MEDIA_TYPES`, the first one listed
   there (`text/x-typescript` → `.ts`, `text/yaml` → `.yaml`, `image/jpeg` → `.jpg`). Since 6/12 it
   knows the data, code and config types too, all `text/...` (`text/csv` → `.csv`,
   `text/x-solidity` → `.sol`, `text/x-python` → `.py`, …, `text/x-dotenv` → `.env`,
   `text/x-dockerfile` → `.dockerfile`, `text/x-makefile` → `.mk`; the full list is in
   [docs/creators.md](../creators.md) § 5). A media type the manifest does not accept is still
   refused (`text/plain` alone refuses `text/x-python`), and so is a `text/...` type the table does
   not know, even under `text/*`.
2. It writes `/in/.skill-base/run.json` (atomically): `{ "v": 1, "id": "<32 hex>", "mode": "<mode>" }`.
3. The supervisor (polling every 100 ms) has the **cleaner** (the same file, `--clean`, run as
   10001) empty `/out`, `/tmp`, `/dev/shm`, `/dev/mqueue` and remove 10001's System V IPC objects;
   then it runs the command of that mode (`SKILL_WORKER_COMMANDS`, an argument array per mode, baked
   in the worker image; no shell) **as 10001**, with a minimal environment (`PATH`, `HOME=/tmp`,
   `LANG`, `NODE_ENV`, plus `SKILL_WORKER_ENV`, whose names may not start with `SKILL_WORKER_`), its
   output discarded, killed at `SKILL_WORKER_TIMEOUT_MS` (the gate config's `worker.timeoutMs`).
4. Then it kills every other process of the container (`kill(-1)`, one system call), has the
   cleaner empty `/tmp`, `/dev/shm`, `/dev/mqueue` and the System V objects again (`/out` keeps the
   outputs), and writes `/ctl/done-<id>.json` = `{ "v": 1, "id", "mode", "exitCode", "signal",
   "timedOut", "ms" }` (plus `"cancelled": true` for a run the gate stopped, item 6). A clean-up that
   fails stops the supervisor: no report, the container restarts.
5. The gate reads that report **in `/ctl` only** (never through a link; a report anywhere else is
   ignored), then the outputs: plain files directly in `/out`, named by the gate config, under their
   size limit, opened without following links. Exit `0` = done, `2` = refused (inner `422`),
   anything else = failed (`500`), no report by the time limit plus 25.1 s = `504`. None of these is
   charged. (The grace covers the supervisor's poll and its two clean-ups of at most 10 s each, so a
   worker that ran out of time gets its own report, not a no-answer, and holds the slot until then.)
6. When the gate gives up on a call (the kit cut it at its deadline or at its payment's window), it
   writes `/in/.skill-base/cancel.json` = `{ "v": 1, "id" }`. The supervisor reads it before starting
   the command and at every poll while it runs, kills the command's process group, cleans up as in
   item 4 and reports `"cancelled": true`, so the worker slot is free one poll after the cut instead
   of at the worker's own time limit. A caller that only hangs up does not cancel the run (a retry of
   the same bytes may wait for its answer).

A request already in `/in` when the supervisor starts (its boot clean-up done) is never run: a
restarted supervisor does not run a call again. So a call written while the worker container
(re)starts gets the `504` above (not charged); the supervisor signals the moment it starts reading
requests (`{"event":"supervisor.idle"}` on its output), which the tests wait for before their first call.

In a container the supervisor takes no folder, user or sweep setting from the environment (only
the commands, the command's environment and the time limit); outside one (tests) it never sweeps
nor switches user.

**One call at a time on the machine** (`WorkerSlot`, a queue of `maxWaiting`, beyond which inner
`503 busy`): `/in` only ever holds one payer's files, and the slot is held until the supervisor
reported, even if the caller stopped waiting. Since the report comes only after the sweep and the
clean-up, nothing of a call (process, file in `/out`, `/tmp` or shared memory, System V object) is
there when the next one starts. **One call in flight per payer** (the kit,
`maxInFlightPerPayer: 1`, inner `429`).

### 2.1 Time limits, end to end

Each limit a paid call meets ends after the ones inside it, so the payer gets the innermost report
(the worker's own `TIMEOUT`, the worker's time-out, the fallback plan), never a machine's time-out
instead, and no client stops waiting while a machine may still settle. From the inside out, with
video-cut's values (tests: `packages/cli/test/timeoutChain.test.ts` reads the real configs,
`enclave/skill-base/test/timeBudget.test.ts`, `enclave/kit/test/paymentWindow.test.ts`):

| # | Limit | Where | video-cut |
|---|---|---|---|
| 1 | the worker's own deadline per run | `LIMITS.runTimeoutMs` (`skills/video-cut/src/limits.ts`) | 65 s |
| 2 | the supervisor kills the command | `worker.timeoutMs` (gate.json → `SKILL_WORKER_TIMEOUT_MS`) | 75 s |
| 3 | the gate waits for the done report | 2 + `DEFAULT_GRACE_MS` | 100.1 s |
| 4 | the plan purchase (video-cut) | `PLAN_BUDGET_MS` (`enclave/skill-base/src/budget.ts`), then the fallback plan | 30 s |
| 5 | the gate's worst case | `workBudgetMs` = every run's 3, plus 4, plus `GATE_STEPS_MS` (2 s) | 232.2 s |
| 6 | the kit's request limit | `requestTimeoutMs`, counted **from the body's receipt** (the payment's verification, the payer's look-up and the work all fit in it) ≥ 5; a call that waited for the worker starts only while the time the kit still gives it (6, or 7 when sooner) ≥ 5, else inner `503 busy`, not charged | 240 s Since the second red team (G1): a call paid per call whose payment's window cannot cover the skill's worst case gets an inner `402` with code `payment-window` before any work (nothing charged), and is told to buy a prepaid credit or sign a new payment. |
| 7 | the payment's window on Hedera | the payer's transfer is valid ≈ 112 to 117 s from its signature (`@x402/hedera` 2.33.0 signs with the SDK's defaults); the kit stops the work `SETTLEMENT_MARGIN_MS` (15 s) before it: inner `504`, not charged | **≈ 97 s, under 5**, for a call paid per call; `skill_run` pays with a prepaid credit (11), which has no such window: see below A payment still valid more than 185 s from now (`X402_MAX_PAYMENT_WINDOW_MS`, the longest Hedera validity plus 5 s of clock difference) starts in the future: `402`, no work (G3). |
| 8 | the settlement | one facilitator call, `FACILITATOR_TIMEOUT_MS` (30 s), after 6 | 270 s after the body |
| 9 | the client, once the body is sent | `SKILL_RUN_TIMEOUT_MS` (295 s; `skill_run` waits that plus two uploads at the machines' least pace, 10 s + 256 KiB/s each) and Node's fetch (300 s for the headers, counted after the body) | 295 s |
| 10 | the answer's download | `skill_run` gives it its own time once the headers are in (its size at the least pace): a settled answer is never cut by the wait for the work | |
| 11 | the credit's purchase (since 4/12) | `POST /v1/credits` in the clear, x402 at the registered price, before the upload; no work, so it settles at once, well inside its own payment window (`enclave/skill-base/src/credit.ts`) | ≈ 1 s |

**The queue's margin, per skill** (a call that waited for the worker is served only while the
time left covers 5; tested: a skill with `maxWaiting` > 0 keeps at least 30 s of queue, inside both
6 and the usable payment window, 97 s):

| Skill | 5, worst case | 6 | Queue margin (min(6, 97 s) − 5) | `maxWaiting` |
|---|---|---|---|---|
| `_template` (and the skills made from it) | 57.1 s | 120 s | ≈ 39.9 s (a run of the demo takes ≈ 1 s) | 4 |
| `trapped-demo` | 57.1 s | 120 s | ≈ 39.9 s | 4 |
| `video-cut` | 232.2 s | 240 s | none (5 passes the window): a second call is refused at once, `503 busy` | 0 |

Not on a skill call's path: the bridge (Claude Code's AI calls) and our edge Caddy (`ops/vps`: the
site and its services; the demo runner answers `202` and is polled), which sets no time limit.
**Unknown:** the time limits of Phala's gateway in front of each machine (`dstack-gateway`, TLS
passed through to the machine) are not in its public documentation `[À VÉRIFIER]`; a call held
for 4 to 5 minutes without a byte back must be tried once on the testnet before the video.

**The gap of 7, closed on 4/12 by the prepaid credit (11):** one x402 transfer cannot pay a call
longer than ≈ 97 s of work (less the second upload), and video-cut's worst case is 232 s. So
`skill_run` first buys one call, prepaid (`docs/contracts/enclave-api.md`, "Prepaid skill credit"):
the sealed `/run` then carries no transfer, only the credit's token, and has the skill's whole
request limit (6); the credit is consumed only by a charged answer and given back otherwise. A
machine that sells no credit (an older image: `404`) is still paid per call, and the gap stays for
it. A skill whose `workBudgetMs` passes the window is listed by name in the chain test.

## 3. `POST /run` (sealed, x402)

Inner request (COMMON.md sealed format), body as `skill_run` sends it:

```json
{ "skill": "video-cut", "version": "1.0.0",
  "inputs": {
    "clips": [{ "name": "rushes.mp4", "mediaType": "video/mp4", "size": 1048576, "data": "<base64>" }],
    "instruction": "fast cuts, upbeat" },
  "run": "0123456789abcdef0123456789abcdef" }
```

- `skill_run` sends **every input the manifest declares, by the manifest's name** (the agent
  names them by the neutral names of the generated `SKILL.md`: its `files` and `instruction` fill
  `file_1` and `text_1`, its `inputs` any one, `{"file_2": ["subs.srt"], "text_2": "30"}` for
  video-cut's `subtitles` and `seconds`; `skill_run` maps them to the manifest's names, see
  [README](README.md#the-generated-skillmd-i4)), checked on the workstation first, and waits up to 295 s for the answer (under Node's 300 s
  for response headers; a gate must answer within it, and a machine whose caller has gone settles
  nothing).
- `inputs` keys are the manifest's input names; a files input is a list of
  `{ name, mediaType, size, data }`, a text input a string. `skill_run` picks `mediaType` from the
  file's extension, or from its whole name for `.env`, `.env.*`, `Dockerfile` and `Makefile`
  (`skillFileMediaType` of the sdk). A **folder** given to `skill_run` is expanded on the
  workstation (sorted, without `.git`, `node_modules`, builds, caches, links, binary files and
  types the manifest does not take; `.env` files only when the manifest names `text/x-dotenv`;
  within `maxCount` and `maxTotalBytes`, a note says what was left out); the `name` of a file from
  a folder is the gate's own (`<input>-<n><ext>`), so no path or file name of the person is sent.
  The result returns, on the workstation only, `sent`: each gate name (`files-3.ts`; an input name
  that is not a plain word of ours shows as `<input>`, I4) and the local path it stands for. Counts, media types, the declared size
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
    "report": { "mediaType": "application/json", "data": "<base64>" } },
  "salt": "0x<32 random bytes of the gate>" }
```

`salt` (since 4/12, red team R4-1): the gate adds a fresh random value to every answer under 400,
which the worker never sees, so that the receipt's `responseHash` (published in full by a vote)
cannot be chosen by the creator's code. Readers ignore it; it is part of the hashed body.
`skill_run` sends an inner header `x-request-salt` (32 random bytes, hex) for the same reason
on `requestHash` (R4-2); the gate does not read it.

A `file` output is `{ mediaType (the manifest's), data }`, a `text` output `{ text }`, keyed by
the manifest's output names; `skill_run` writes them as `<id>-output_<n><ext>` and shows the agent
`output_<n>` only (an output the manifest does not declare is dropped). The receipt
is the kit's (`role: "skill:<id>"`, `skillVersion`). Errors: `{ "error": { "code", "message" } }`,
codes `invalid-input`, `unavailable`, `busy`, `worker-timeout`, `worker-failed`, `refused` (or the
worker's own code, `[A-Z_]`), `bad-output`, `bad-analysis`.

**Size:** one sealed body carries the whole call. The machine's limit is computed from the
manifest (`sealedBodyLimit`, `@am/skill-base`): `permissions.maxInputBytes` in base64 (each file
padded to 4 characters), 4 KB per file entry, 12 bytes per character of each text input, 16 KB for
the inner request's fields and 16 KB for the HPKE envelope; never under the kit's default 1 MB, never
over its 64 MiB ceiling (`MachineConfig.maxSealedBytes`, read as a stream; outer `413` above it).
video-cut: ≈ 42 MB (its 30 MB of clips); trapped-demo: 1 MB. A machine with a limit above 1 MB
holds at most `maxWaiting + 3` sealed requests at once (outer `503` with `Retry-After: 5` beyond,
before reading the body), so unpaid large bodies cannot fill its memory; and every body is read at
a least pace (10 s of grace, then 256 KiB/s; outer `408` and the slot freed below it), so a few
connections that trickle bytes cannot hold every slot. A client sends the same body twice
when it pays after a 402 (the x402 retry). The base64 of each file is checked in one linear pass.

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
   - **per payer**: a plan bought for a call that is then not charged (the render failed, the
     payment did not settle) stays "unpaid" for that payer until the UTC day ends; a payer with
     `plan.unpaidPerPayerDaily` (3) unpaid plans gets the fallback plan, nothing bought, so nobody
     can burn the daily cap for free. A charged call frees its plan.
   - **after signing**: a purchase whose settlement id is known is a cost with its line, even when
     the answer is not usable; one whose outcome is unknown (the paid call failed, no settlement id)
     is counted as a cost of the call (the split stays on the safe side) with no line, and logged
     (`plan.cost.unconfirmed`); a 402 on the paid call, or an inner error without a settlement, is
     not a cost.
   - **short of funds (B15, 4/12)**: before anything is signed, the gate reads its own Circle USDC
     balance on the mirror node (`usdcBalanceOf`); under one plan price it buys nothing
     (`plan.not.bought insufficient-funds`, nothing signed: the facilitator would refuse it) and the
     call keeps the plan's price out of its split (§ 5). A balance that cannot be read: the purchase
     is tried as before. Case met in the rehearsal: on its first call a machine never funded in USDC
     holds nothing (the client's payment settles **after** the run).
   An unusable answer, or a refused purchase, gives video-cut's deterministic fallback plan.
3. `render`: `/in/job.json` gets the plan; the worker writes `/out/promo.mp4` and `/out/report.json`.

A skill needing another purchase would add a driver the same way: a phase, a purchase by the gate
under the same checks, a phase.

## 5. The split and the ledger

After each **settled** payment (the kit's settlement, its receipt and revenue line, then the `/run`
route's `settled` hook of the kit, once per payment), the machine's own key makes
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
- **the kept plan price** (`net` only, B15): a charged call whose plan was not bought for lack of
  funds keeps the plan's price (0.015) out of its split, so the next call can buy the AI plan: the
  split shares 0.05 − 0.015 = 0.035 on the chain's parts (29 750 / 3 500 / 1 750). **Bounded:** the
  gate keeps one plan price at most in all (`planReserve` of `GET /skill`), less the plans it bought
  for calls that were then not charged (an answer of 400 or more; or a 200 whose caller had gone or
  whose settlement failed: the kit's `unsettled` route hook); a short call beyond that keeps nothing and shares its whole
  net, as before (log `plan.price.not.kept`). The split's ledger line carries the smaller amount
  (`usdc-cost`, 35 000 against a `revenue` of 50 000 with no plan line) and says what it kept with
  the fixed code `"reason": "plan-reserve"` and `"kept": "15000"` (hcs-messages.md; never added to a
  sum: the indexer shows it as text); also the log `plan.price.kept` and `kept` of the split in
  `GET /skill`. A split with nothing to share (a price at or under one plan) writes no line. The operator who
  funds the machine with 0.10 USDC after its admission (runbook, step 8) never meets this case;
- a transfer is signed once; one whose outcome is unknown is looked up on the mirror node before
  any new one is made (for as long as it may still answer, 15 minutes at most), so a part is never
  paid twice; a payment is split once;
- a transfer Hedera refuses (for example `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`) is tried 3 times (each
  try pays its HBAR fee); then the split is **kept** in `failedSplits` of `GET /skill` and logged
  (`split.kept.failed`), never dropped silently. **Nothing retries it automatically**:
  `Splitter.retryFailed()` would queue it again, but no route, timer or operator command calls it
  today (only the tests do), so a refused split stays in `failedSplits` (the last 20 are shown).
  The queue and `failedSplits` are in memory: a restart loses the pending and the refused splits
  (the revenue lines on the ledger find them again).

`ledger-<agent>` (the kit's writer, the machine's key, ARCHITECTURE § 5.5): one line per revenue
and per cost:

| What | Line |
|---|---|
| a paid call | `revenue`, the payer, the x402 settlement, the receipt hash (the kit) |
| the plan | `usdc-cost`, the gateway's account, 15 000, the x402 settlement, the gateway's receipt hash |
| the split | `usdc-cost`, the creator's account, the total paid out, the split's transaction, `receiptHash: null` |
| HBAR fees | the operator's 25 HBAR once (the kit; not written on testnet so far: the deployed images' look-up of the funding on the mirror node gets an empty first page and does not follow the link to the next; fixed for the next images in PR #97); later fees come out of them and are not written again |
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
  "split": { "creator": 8500, "operator": 1000, "platform": 500 }, "splitBase": "net", "planReserve": "0.015",
  "registry": { "status": "verified", "manifestHash": "0x…" },
  "account": "0.0.7019029", "accountLink": "https://hashscan.io/testnet/account/0.0.7019029",
  "ledgerTopic": "0.0.7019030", "ledgerLink": "https://hashscan.io/testnet/topic/0.0.7019030",
  "splits": [{ "paymentTx": "0.0.7000-1796900001-000000042", "tx": "0.0.7019029-1796900500-000000001",
    "link": "https://hashscan.io/testnet/transaction/0.0.7019029-1796900500-000000001", "total": "0.035", "kept": "0",
    "legs": [{ "role": "creator", "account": "0.0.786401", "amount": "0.02975" }] }],
  "failedSplits": [{ "paymentTx": "0.0.7000-1796900009-000000017", "reason": "refused",
    "tx": "0.0.7019029-1796900600-000000001", "at": 1796900640 }] }
```

`failedSplits`: the splits given up for now (`refused`, `error`, `outcome-unknown`), last 20.
`planReserve`: the plan price kept out of splits for the next plan (B15), 0 to one plan price;
`kept` of a split: what that call kept for it.

## 7. The two skills of the demo

| | video-cut | trapped-demo |
|---|---|---|
| Gate config | `skills/video-cut/machine/gate.json`: driver `video-cut`, outputs `promo.mp4` (36 MiB) and `report.json`, 240 s per call, `maxWaiting` 0 | `skills/trapped-demo/machine/gate.json`: driver `single`, output `result.json`, 120 s per call |
| Worker image | `skills/video-cut/Dockerfile` (unchanged) + `skills/video-cut/machine/worker.Dockerfile` (modes `analyze`, `render`) | `skills/trapped-demo/machine/worker.Dockerfile` (mode `run`: `node /app/src/cli.ts --in /in --out /out`) |
| Status | `verified`, 0.05 USDC | `flagged`, 0.01 USDC; `TRAPPED_DEMO_ATTACKER_ORIGIN` in `workerEnv`: its attempt fails before any connection, 0 bytes reach the attacker |
