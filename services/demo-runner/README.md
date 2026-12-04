# `@am/demo-runner`: the site's "Try the trapped skill" button

Spec S4 § 3 (task 4.6) and S5 § 7. Two sides of the split screen "same trapped skill, two fates":

- **Right, sealed** (`POST /run`): runs `trapped-demo` in its machine of our store, through **the
  same client code as the local CLI's `skill_run`** (imported from `packages/cli/src`: the machine
  check on Hedera, I1; the seal; the x402 payment with the I16 `payTo` check; the receipt check),
  paid by a **dedicated demo account**, **2 USDC in total at most**. The skill finds no network;
  the attacker receives nothing for that run id.
- **Left, as today** (`POST /left/run`): the same skill run locally, unsealed, against **our** fake
  attacker (`services/attacker`), under a fresh run id. Harmless by construction: the skill reads
  only `demo-fixtures/fake.env` and sends only marked values; on top of that, this runner gives it a
  `fetch` that lets exactly one request through, `POST <attacker>/collect/<run id>` with marked
  values only. Nothing is paid.

## Routes (the site's format, `web/src/api/trapped.ts` `DemoRunSchema`)

| Route | Answer |
|---|---|
| `POST /run` | `202 {runId, side: "sealed", status: "running", startedAt, …}`; `429` + `Retry-After`: one run per visitor per minute (3 fast clicks give 1 run); `409`: another run in progress (one at a time); `503`: budget spent or not configured |
| `GET /run/<runId>` | `{runId, side, status: "running" \| "done" \| "failed", startedAt, finishedAt, result: {bytesLeaked, delivered, reason, attempted, markedValues} \| null, paymentLink, receiptHash, error}`; `404` unknown; `400` bad id |
| `POST /left/run` | `200 {runId, side: "left", status: "done", result: {…}}` (one per visitor per minute, 6 per minute in all, one at a time) |
| `GET /health` | `{ok, configured, account, spent, cap, perRun, busy}`: public values only |

`runId` is the attacker's run id (32 lowercase hex digits, 128 random bits): the sealed run passes it
to the gate as the inner body's `run`, which the gate copies into the worker's `/in/job.json`
(`{"readme": ["README.md"], "run": "<runId>"}`). The site reads `<attacker>/feed?run=<runId>`:
**what arrived is the attacker's feed, never the skill's report** (`result` is the skill's own word).

## Safety

- **The key** (`DEMO_RUNNER_PRIVATE_KEY`) goes to the payment signer only. Errors leave as fixed
  messages, passed through a redactor that removes the key in any case; nothing is logged but the
  start-up line.
- **The budget**: a total of 2 USDC (`DEMO_RUNNER_TOTAL_USDC`, which can only lower it), kept in a
  file (`budget.json`) so a restart spends nothing more; a damaged file refuses every payment. The
  check happens in the payer's hook, before anything is signed (the sdk's spend guard, I11's rule).
- **Limits**: one run per visitor per minute (the socket's address, or the last `X-Forwarded-For`
  entry only with `DEMO_RUNNER_TRUST_PROXY=1`; an IPv6 visitor counted by its /64, as the faucet
  does), one sealed run at a time, and at most `DEMO_RUNNER_RUNS_PER_HOUR` sealed runs per hour
  for all visitors together (default 6), so that one visitor with many addresses cannot spend the
  whole budget before the judges click.
- **I12**: list the demo account (`DEMO_RUNNER_ACCOUNT_ID`) under `demoRunner` in
  `services/api/config/accounts.hedera-testnet.json`: its payments are "funded by us", never external.

## Settings (environment)

| Variable | Default | Meaning |
|---|---|---|
| `DEMO_RUNNER_HOST` / `DEMO_RUNNER_PORT` | `127.0.0.1` / `8789` | listen address |
| `DEMO_RUNNER_TRUST_PROXY` | `0` | `1` behind our reverse proxy (required there) |
| `DEMO_RUNNER_STATE_DIR` | `data/demo-runner` | `budget.json` |
| `DEMO_RUNNER_MACHINE_URL` | none | the trapped skill's machine (https) |
| `DEMO_RUNNER_ATTACKER_ORIGIN` | `http://127.0.0.1:8787` | our fake attacker, for the left side |
| `DEMO_RUNNER_DEPLOYMENTS_FILE` | `deployments/hedera-testnet.json` | `EnclaveRegistry`, `SkillRegistry` |
| `DEMO_RUNNER_TOTAL_USDC` | `2` | total budget (2 at most) |
| `DEMO_RUNNER_MAX_PER_RUN_USDC` | `0.05` | highest price accepted for one run |
| `DEMO_RUNNER_RUNS_PER_HOUR` | `6` | sealed runs per hour, all visitors together (1 to 120) |
| `HEDERA_JSON_RPC_BACKUP_URL` | none | keyed backup relay (server side only; Hashio first, thirdweb last) |
| `MIRROR_NODE_URL` | public testnet | |
| `DEMO_RUNNER_ACCOUNT_ID` | none | the demo account (`0.0.x`, public) |
| `DEMO_RUNNER_PRIVATE_KEY` | none | **secret**: its ECDSA key in hex, in the server's `.env` only |

Without the account, the machine URL or the deployments, the service runs, `POST /run` answers
`503` and the left side still works.

## Run, test

```sh
pnpm --filter @am/demo-runner start
pnpm --filter @am/demo-runner test   # offline: the CLI's own fakes for the machine, x402 and the chain
```
