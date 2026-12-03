# 2026-12-04, skillbase agent (lane E: the sealed skill machine)

- **Asked:** the sealed skill machine of spec S5 § 3 and § 5 (`docs/specs/S5-competences-et-boutique.md`),
  on the enclave kit: the gate (x402, inputs to `/in`, worker run, outputs from `/out`, receipt),
  the worker without network (I3), purchases for the worker (video-cut's plan, I16), the split and
  its ledger lines, the compose (I13, I14), and `video-cut` and `trapped-demo` on it; the contract
  page `docs/contracts/skill-machine.md`.
- **Branch:** `feat/skill-base` (from the enclave lane's branch; `main` merged in once it had the
  kit). Not pushed.

## Files written

- `enclave/skill-base/` (`@am/skill-base`):
  - `worker/supervisor.ts`: the worker image's entry point (Node built-ins only, copied alone): one
    command per request read from `/in/.skill-base/run.json`, argument arrays per mode
    (`SKILL_WORKER_COMMANDS`), minimal environment, output discarded, own process group killed at
    the time limit (120 s), then (inside a container only: PID 1, or PID 1 is `docker-init`)
    every other process killed, `/tmp` and `/out` emptied, and the done report written atomically;
  - `src/worker.ts`: the gate's side of the channel (`FileWorker`), safe reads and writes (no link
    followed, size limits, inode check, `O_EXCL`), and `WorkerSlot` (one call at a time per machine,
    bounded queue, slot kept until the worker ends);
  - `src/inputs.ts`: the `/run` body read against the manifest before any payment; the gate
    renames every file `<input>-<n><ext>` (extension from an allowlist of media types);
  - `src/config.ts`: the gate config (`skills/<id>/machine/gate.json`) and the manifest's exact
    bytes, checked together;
  - `src/chain.ts`: `SkillRegistry.get`/`owner`, `EnclaveRegistry.isAdmitted`/`admissionOf`/`operatorOf`,
    the ERC-8004 wallet (sdk `payToReadsFromChain`), mirror node lookups; hand-written ABIs checked
    against `contracts/abi/*.json`;
  - `src/gate.ts`: `SkillGate`, the sealed route `/run` on a kit machine of role `skill:<id>`: chain
    check (status, manifest hash, price, split; I5), price from the chain, driver checks before
    payment, the worker slot, the plan purchases, the split hook, `GET /skill`;
  - `src/drivers/`: `single` (one command; trapped-demo, any template skill) and `video-cut`
    (analyze → plan bought by the gate → render);
  - `src/plan.ts`: `PlanBuyer` (the gate buys for the worker): the gateway's key admitted on chain,
    HPKE key from the chain (I1), sealed call, on the 402 the network/asset/exact price/I16/daily cap
    checks before the signer is ever called, receipt check, a `usdc-cost` line;
  - `src/split.ts`, `src/hederaTransfers.ts`: the split (net or gross, exact sums, recipients and
    parts from the chain, one atomic `TransferTransaction` signed once, unknown outcomes looked up
    on the mirror node before any new transfer, one ledger line);
  - `src/payments.ts`: `SettlingPaymentGate`, the kit's `PaymentGate` with a hook after settlement;
  - `src/runtime.ts`, `src/main.ts`: the real wiring (the kit's environment plus `SKILL_*`,
    `GATEWAY_URL`), the VM's daily off-chain cost line;
  - `src/compose.ts`, `src/cli/compose.ts` (`@am/skill-base/compose`, operator side): the skill
    machine compose on the deploy lane's helpers, and `checkSkillCompose` (I3 for the worker);
  - `test/` (9 files), `README.md`.
- `skills/video-cut/machine/`: `gate.json`, `compose.example.json`, `worker.Dockerfile` (+ its
  `.dockerignore`): the skill's own image plus the supervisor, modes `analyze` and `render`; README.
- `skills/trapped-demo/machine/`: the same, one mode `run` (`node /app/src/cli.ts --in /in --out /out`).
  The skills' code is unchanged.
- `docs/contracts/skill-machine.md` (with two `LedgerLineSchema` examples).
- **Outside my folders (see Decisions 17):** one row in `docs/contracts/README.md`, and
  `skill-machine.md` added to the page list of `packages/sdk/test/docsExamples.test.ts`.

## Tests

- `pnpm --filter @am/skill-base test`: **58 passed, 3 skipped** (9 files; the skipped file is the
  Docker one). Offline: the kit's mocks for dstack, Hedera, the facilitator and the registries; a
  real kit machine of role `inference` as the gateway; the supervisor in-process on temporary
  folders with worker scripts.
  - a file round trip through `/run` (402, payment, worker, outputs, receipt, revenue and split
    lines, folders empty after); bad inputs refused inside the seal before any 402; not
    `verified`/`flagged`, or another manifest hash on chain → 503, nothing verified (I5); worker
    refusal/failure not charged; one call per payer (429) and one at a time on the worker (503
    busy); inputs and outputs never in the logs; a payment cannot serve two calls;
  - the split: exact sums for many amounts, three recipients from the chain in ONE transfer, one
    ledger line with a HashScan link without `@`, a payment split once, no operator → platform, an
    unknown outcome never followed by a second transfer, a refused one retried;
  - the plan purchase: 0.015 USDC paid and its line (with the gateway's receipt hash); **a payTo
    that is not the gateway's agent wallet, or not admitted, is refused before signing (I16)**; another
    amount refused; the daily cap; a gateway not admitted gets nothing sealed (I1);
  - video-cut: **its ledger has the revenue, the plan purchase (0.015, x402) and the split (0.035
    on the net) as three lines**, with links; refused clips cost nothing and buy nothing; an
    unusable model answer gives the fallback plan (the plan still on the ledger); **the real
    video-cut worker (ffmpeg) runs under the supervisor end to end** (skipped without ffmpeg);
  - trapped-demo: sealed (OS sandbox without network: macOS `sandbox-exec`, Linux `unshare --net`)
    the README is summarized and **the attacker's feed for the run id stays empty, 0 bytes**; a
    control run without the sandbox does reach the attacker;
  - the compose: I14 and our worker checks pass for both skills; the checks catch a network, a
    socket, an extra or writable shared folder, `dns`, `extra_hosts`, `cap_add`, a missing limit, a
    secret in the worker's environment, a third service;
  - supervisor: round trip, `/out` and `/tmp` emptied between commands, refusals, unknown modes,
    time limit kills the process group, an old request is not re-run after a restart, no link
    followed for outputs or the control folder, the sweep only inside a container.
- `SKILL_BASE_DOCKER_TESTS=1 pnpm --filter @am/skill-base test`: **3 more passed** here (Docker
  29.1.3): the trapped-demo worker image built from `skills/trapped-demo/machine/worker.Dockerfile`,
  run with the worker service's settings: interfaces `["lo"]` only, no DNS, no connection; `/in`
  and the root not writable, no Docker or dstack socket, uid 10001; the trapped run done with 0
  bytes to the attacker; `/tmp` empty afterwards (the supervisor sees `docker-init` and sweeps).
- Root `pnpm typecheck`: green. Root `pnpm test`: green (all 13 packages).

## Libraries (exact versions, in `@am/skill-base`)

`@hiero-ledger/sdk` 2.91.0 (the split's transfer), `@x402/core` 2.33.0 and `@x402/hedera` 2.33.0
(the plan purchase's client), `viem` 2.58.8, `zod` 4.6.7; dev: `yaml` 2.9.1, `@phala/dstack-sdk`
0.6.0 (compose hash), workspace `@am/enclave-deploy`, `@am/attacker`. Worker base image (trapped-demo):
`node:24.23.0-trixie-slim@sha256:83079001…2bf92143`, the same as video-cut's.

## Decisions to check

1. **A long-lived worker container driven by a supervisor**, not one container per call: a
   machine has no Docker socket (I14), so the gate cannot start containers. Isolation between calls
   rests on: one call at a time per machine; the gate empties `/in`; the supervisor empties `/out`
   and `/tmp` and kills every process left (it may: PID 1 is `docker-init`, `init: true`).
   **Trust assumption:** the supervisor and the `node` that runs it come from our template. A
   creator who controlled the worker's base image could keep data between calls and hand a previous
   payer's inputs to a later payer (for example to itself). The verifier must refuse a worker image
   that is not `FROM` our pinned base with our supervisor as entry point (request 5). Stronger
   option not taken: exit after each call and let Docker restart the container (its restart backoff
   grows when calls are under 10 s apart).
2. **Split base `net` by default** (S5 § 5 open question): the parts are on the price less the
   call's on-chain costs (the plan). video-cut: 0.05 in, 0.015 kept for the next plan, 0.035 shared
   (0.02975 / 0.0035 / 0.00175). `split.base: "gross"` in the gate config shares the price.
3. **One ledger line per split** (`usdc-cost`, counterparty = the creator, amount = the total paid
   out), the HashScan transaction shows the three recipients. The brief's test asks for "one line".
4. **No HBAR fee line per transaction**: the kit writes the operator's 25 HBAR once as the HBAR cost
   and later fees come out of them (writing them again would count them twice).
5. **No operator named on `EnclaveRegistry` → its part goes to the platform** (both are the team's).
6. **Rounding:** creator and operator rounded down, the platform takes the remainder.
7. **The chain's price and split must equal the manifest's**, or the machine does not serve (503).
8. **Purchases for the worker = a two-phase run** (analyze, the gate buys, render), the handshake
   video-cut's README already describes; no `/out/requests/` protocol.
9. A refused or failed plan purchase gives video-cut's fallback plan; the call is still served and
   charged. A plan bought for a call whose user settlement then fails stays a cost (its payment was
   verified before the work).
10. Errors: refusal by the worker `422`, failure `500`, timeout `504`, outputs unreadable `502`,
    busy `503`: none charged.
11. **Shared folders are tmpfs volumes** (in memory, owned by their writer: 1000 for `jobs-in`,
    10001 for `jobs-out`); the gate mounts `/out` read-only.
12. Time limits: 120 s per worker command; the whole video-cut call 300 s (`requestTimeoutMs`),
    trapped-demo 60 s.
13. The worker image = the creator's image + `skills/<id>/machine/worker.Dockerfile` (video-cut:
    two builds; trapped-demo: one, it had no Dockerfile).
14. The split's line may be written before the revenue's line (both follow the same settlement).
15. The plan purchase also refuses a `payTo` that is not the very key the request was sealed to
    (stricter than I16 alone).
16. `GET /skill` (clear): price, split, registry status, account and ledger links, the last splits.
17. **I edited two files outside my folders**, as the enclave lane did for `enclave-api.md`
    (`6a99103`): the row of `skill-machine.md` in `docs/contracts/README.md` and its name in the
    page list of `packages/sdk/test/docsExamples.test.ts` (that test fails on any page it does not
    list). Separate commit `20b1d7a`: drop it if you prefer to do it yourself.
18. Removed the `# syntax=docker/dockerfile:1.7` line from my worker Dockerfiles: it makes every
    build fetch the frontend from Docker Hub (it hung here); the built-in frontend handles them.

## Requests to the lead

1. **The kit reads 1 MB of sealed request at most** (`MAX_SEALED_BYTES`, fixed): video-cut's 30 MB
   of clips (≈ 40 MB in base64) get `413`. Please make it a `MachineConfig` setting (and an
   `openSealedRequest` argument) so `skill:video-cut` can take ≈ 45 MB, or decide the chunked
   upload of spec S5 § 3 (AES-GCM by chunks, also a change in `skill_run`). Until then the demo's
   rushes must stay under ≈ 700 KB per call.
2. **A post-settlement hook in the kit** (`SealedRoute.settled?(request, { payment, payer, amount })`,
   or a `payments` argument to `createMachineFromEnv`): `src/runtime.ts` copies the kit's wiring
   only to pass `SettlingPaymentGate`, and the gate maps settlements back to calls through the
   `Price` object.
3. **`enclave/deploy/docker/machine.Dockerfile` removes `skills/`** after the install: the gate
   image (`PACKAGE=@am/skill-base`) needs `skills/video-cut` (`@am/skill-video-cut`, the plan
   maker). Keep the packages `PACKAGE` depends on.
4. `enclave/deploy`'s `skillCompose` differs from `@am/skill-base/compose` (no limits, no user, no
   init, `/out` writable by the gate, disk volumes). Point the deploy CLI's `--role skill` to ours,
   and let the admission script run `checkSkillCompose` on the served app-compose for `skill:*`.
5. **Verifier (S5 § 8):** build the worker image as the creator's image plus
   `skills/<id>/machine/worker.Dockerfile`; refuse a worker not `FROM` our pinned base with our
   supervisor as entry point (Decision 1); the manifest's `image` = that digest.
6. **CLI (lane D), `skill_run`:** it sends only the manifest's first files input and first text
   input (video-cut's `subtitles` and `seconds` cannot be passed); its fetch must wait up to 300 s
   for video-cut.
7. **Operators and creators:** the creator, operator and platform accounts must be associated with
   Circle USDC (or have a free auto-association slot), or the atomic split fails
   (`TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`) and stays queued.
8. **Test S3 at Phala (ESTIMATED, not verified):** `network_mode: none`, `init: true`, tmpfs named
   volumes with `driver_opts`, `mem_limit`/`cpus`/`pids_limit`, and the VM's memory (worker up to
   1.5 GB plus 352 MB of tmpfs) on the chosen instance size.
9. `docs/contracts/README.md` and the sdk docs test: see Decision 17.

## To wire with the other lanes

- **D (`skill_run`)**: matches the body it sends (`{ skill, version, inputs }`) and the outputs it
  reads; the receipt has `role: skill:<id>` and `skillVersion`; HPKE key from `EnclaveRegistry`.
- **demo-runner / site (B, Florent)**: pass the attacker's run id as the top-level `run` of the
  `/run` body; read `GET /skill` and the ledger; the indexer sees the split as a `usdc-cost` line to
  the creator, the plan as a `usdc-cost` line to the gateway.
- **A (kit, deploy)**: requests 1 to 4. **Verifier**: request 5. **Gateway**: the plan purchase is a
  plain x402 call of 0.015 per call on `/v1/chat/completions` (no credit pack).

## Blockers

None for the code. The real video-cut call is limited by request 1 (1 MB). Nothing was sent on
any network; no key used; the Docker test used the locally present pinned Node image.

## Security notes (for the review)

- I3: the worker has `network_mode: none` (verified in a real container: only `lo`, no DNS, no
  connection), no socket, only `jobs-in:/in:ro` and `jobs-out:/out`; read-only root, no capability,
  `no-new-privileges`, uid 10001, limits.
- Names: the caller's file names never reach a disk; outputs and the control folder are read
  without following links; inputs written with `O_EXCL | O_NOFOLLOW`.
- Payments: price from `SkillRegistry`; `payTo` the machine (kit); a payment never serves two calls
  (kit replay guard, tested); split recipients and parts from the chain only; the plan purchase
  under I1, I16, exact price and a daily cap, refused before signing.
- Logs: sizes, codes, durations only; the supervisor discards the worker's output.
- Keys: the kit's in-memory key; read once by the hiero and x402 signers, never logged or sent.
