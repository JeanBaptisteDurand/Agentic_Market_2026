# The local Hedera rehearsal

Runs the product's real code against a **local Hedera network** (consensus node, mirror node, JSON-RPC
relay, real HTS precompiles) before anything goes to testnet. What it found: [`docs/rehearsal.md`](../../docs/rehearsal.md).

```sh
ops/rehearsal/local-node.sh start          # @hashgraph/hedera-local 2.40.2, installed in ops/rehearsal/.local (git-ignored)
node ops/rehearsal/src/run.ts all          # setup (stand-ins, our deploy scripts, our topics script), then the flows
node ops/rehearsal/src/run.ts flows fleet  # one flow again: gateway, bridge, skill, x402, fleet, fleet-ai, data-seller, video-cut, trapped, indexer, clients
node ops/rehearsal/src/run.ts site         # after `all`: the built site behind the Caddyfile's CSP, the local indexer (docs/rehearsal.md § 8)
node ops/rehearsal/src/run.ts chaos provider facilitator   # after `setup`: the infrastructure fails on purpose (docs/chaos.md)
node ops/rehearsal/src/run.ts clean        # this run's containers and images (label am.rehearsal=rehearsal2), the chain 298 broadcasts
ops/rehearsal/local-node.sh stop           # always, even after a failure
```

**The runbook, command by command** (`docs/rehearsal.md` § 7): in a throwaway clone under the system's temporary
folder (never the team's checkout), the runbook's own commands run unchanged on the local network:

```sh
git clone --branch main <repository> "$(mktemp -d)/repo" && cd "$_"     # a throwaway clone
pnpm install --frozen-lockfile && (cd contracts && ~/.foundry/bin/forge soldeer install && ~/.foundry/bin/forge build)
REHEARSAL_HOME=<the checkout where local-node.sh installed the tool>/ops/rehearsal/.local \
  node ops/rehearsal/src/run.ts runbook-env        # the stand-ins, three more accounts, and this clone's .env (0600)
# runbook steps 0 to 3 as written (preflight, associate-usdc, deploy.sh, the forge scripts, create-topics, publish-skill
# know the guarded local mode); then, as the "commit deployments/hedera-testnet.json" of steps 2 and 3:
node ops/rehearsal/src/run.ts runbook-deployments  # deployments/hedera-testnet.json of this clone, from the local file
# every other node command of the runbook (admit.ts, the verifier, the CLI, well-known, the indexer) with the profile:
set -a; . ./.env; set +a
export NODE_OPTIONS="--import ./ops/rehearsal/src/preload.ts"   # refuses to load unless the local mode is on
```

`runbook-env` and `runbook-deployments` refuse to write outside the temporary folder; `.env` is never overwritten.
The local network's block node listens on **127.0.0.1:5005**: never start anything there (a local image registry on
that port stops `local-node.sh start` with "trying to connect to port 5600"). `local-node.sh start` runs the tool's
stop and one more start when the first start fails (B18: "docker's misconfiguration", "error mounting"). A start counts
as good only when the relay on 127.0.0.1:7546 answers chain 298 within `REHEARSAL_RELAY_WAIT_SECONDS` (default 120):
the tool once printed "TERMINATED due to docker's misconfiguration" and exited 0 (§ 6.5, § 8); a second start that
leaves no relay either stops the script with exit 1 (never a third).

**The site under its policy** (`docs/rehearsal.md` § 8): `pnpm --filter @am/web build`, then `run.ts site` serves
`web/dist` on 127.0.0.1:18150 as the VPS's Caddy does (the Content-Security-Policy line read from
`ops/vps/Caddyfile.sealcell` itself, the SPA fallback, `/.well-known/*` without it, `/api/*` to an indexer on the local
mirror node, the fake attacker, the demo runner without its key); then
`SITE_CHECK_TOOLS=<tools> ops/rehearsal/site-check.sh <shots>`. That script runs `web/scripts/check-site.ts` in strict
mode against 127.0.0.1:18150 (it refuses any `SITE_URL` not on this machine, and a `CHROME_PATH` of your own) with
`ops/rehearsal/chromium-local.sh` as its browser: the wrapper ends every Chromium command with
`--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1"`, so the Proofs page's relay calls
(allowed by `connect-src`: the public testnet relays) cannot leave the machine. The real Chromium is
`REHEARSAL_CHROMIUM`, by default playwright-core's own from `SITE_CHECK_TOOLS`.

The second run (`docs/rehearsal.md` § 5) adds the gateway with a model provider stand-in, the bridge,
the fleet host's AI decision, the data seller and the real skill workers: `video-cut` and `trapped-demo`
run in **real Docker containers with no network**, from images built from the repository's Dockerfiles
(`buildWorkerImages` in `src/skillMachine.ts`, tagged `rehearsal2/*:local`), and `ffmpeg` must be on
this machine (it makes the test clips). Every container and image the run creates carries the label
`am.rehearsal=rehearsal2`, and only those are removed at the end.

The `clients` flow (`docs/rehearsal.md` § 6) runs only when named: it needs Claude Code's native binary (the editor
extension's, or `REHEARSAL_CLAUDE_BIN`) and downloads OpenCode 1.19.6 from npm and 2.4.4 from its GitHub release
into a temporary folder, removed at the end with the clients' temporary HOMEs. A fresh clone first needs
`(cd contracts && forge soldeer install && forge build)` for the stand-ins' artifacts.

The Docker engine must already be running: `local-node.sh start` and the image build refuse to go on without it and never start it (starting Docker Desktop brings back other projects' containers; that is the machine owner's choice). Docker needs about 6 GB free (plus 1.5 GB for the video-cut worker's limit). The network is the tool's, with two changes made by `local-node.sh` in its
own installed copy so it never collides with other projects of the machine: the mirror node's Postgres on
port 5434 (not 5433) and the consensus node's bridge network on `10.227.0.0/16` (not `172.27.0.0/16`).
The tool's `stop` only removes its own compose project and its `hedera-*` networks; `local-node.sh`
checks that every container running before (other than its own compose project's) is still running after.

## Guards

- **Local mode only.** Our scripts accept chain 298 only with `HEDERA_LOCAL_REHEARSAL=1` AND every
  address on `127.0.0.1` (`ops/src/localRehearsal.ts`, `contracts/script/deploy.sh`,
  `record-deployment.mjs`, `HederaTestnet.requireTestnet`, which also reads `HEDERA_JSON_RPC_URL` and
  `MIRROR_NODE_URL`: run forge scripts with `--rpc-url "$HEDERA_JSON_RPC_URL"`); without the setting nothing
  changes. Only `create-topics`, `publish-skill`, `associate-usdc` and the read-only `preflight` know the mode, and they first check that the relay answers
  298 and the mirror node lists the local node (`ops/src/localLive.ts`); every other ops script refuses it.
- **No request leaves the machine.** The flows install a fetch guard that refuses any non-local URL, and
  Hedera SDK clients for testnet are pointed at the local node (`src/profile.ts`); the run reports every
  URL the product code tried.
- **No key in the repository.** The accounts are the tool's public development keys, read at run time
  from its installed copy; they are scrubbed from every recorded line. Everything the run writes goes to
  `ops/rehearsal/out/` (git-ignored), never to `deployments/`.

## Files

| File | What |
|---|---|
| `local-node.sh` | start, stop, status of the local network |
| `src/setup.ts` | HTS tokens, Solidity stand-ins (`contracts/script/rehearsal/RehearsalMocks.sol`), our deploy and topics scripts |
| `src/profile.ts` | points the process's testnet constants at the local network, then the fetch guard |
| `src/facilitator.ts` | a local x402 facilitator from `@x402/hedera` 2.33.0's own facilitator code |
| `src/machines.ts` | a kit `Machine` with its real edges and a mock TEE; `AllowImage.s.sol`; route C admission |
| `src/skill.ts` | skill publication, status, admission; x402 payment; the split |
| `src/fleet.ts` | fleet host, fleet tools: plan, launch, swap, test vault, Sentinel, stop |
| `src/indexer.ts` | `services/api` on the local mirror node |
| `src/results.ts` | `out/results.json`, the raw material of `docs/rehearsal.md` |
| `src/mockProvider.ts` | the model provider stand-in (OpenAI and Anthropic routes, a signed ACI-like attestation, receipts; a `mode` to make it bad; a `failure` for the chaos run: 5xx, slow, no answer) |
| `src/aciStandIn.ts` | the gateway's `ProviderVerifier` for that stand-in (nonce, pinned key, id-1 to id-4, expiry, receipts) |
| `src/gateway.ts` | the gateway machine (`installGateway`), the bridge (`startBridge`), and what must be refused (413, I11, I16, I2) |
| `src/dataSeller.ts` | the data seller machine, its x402 sales, its AI summaries, its adaptive price |
| `src/skillMachine.ts` | video-cut and trapped-demo: the gate in process, the worker in a container with no network, `skill_add` / `skill_run` |
| `src/costs.ts` | HBAR paid per payer, read on the mirror node |
| `src/runbookEnv.ts` | `run.ts runbook-env` and `runbook-deployments`: a throwaway clone's `.env` and deployments file for the literal runbook run (§ 7) |
| `src/site.ts`, `src/siteRun.ts` | `run.ts site`: the built site served as the Caddyfile serves it (its CSP line read from the Caddyfile, the SPA fallback, the proxies), against the local indexer, for the strict site check (§ 8) |
| `src/chaos.ts` | `run.ts chaos [provider facilitator relay mirror consensus]`: the provider failing, the facilitator down or losing its answer, the relay, the mirror node's read side and its importer paused, the consensus node restarted; what the user is told, the money, the recovery time (report: [`docs/chaos.md`](../../docs/chaos.md)). One fresh network per group of faults: on this machine the consensus node is OOM-killed after about 20 minutes |
| `src/faults.ts` | the fault helpers: pause, unpause, restart only the fault targets of THIS lane's network (compose project `hedera-local`, working directory = this checkout's tool, the ids listed at the start; never a database), every paused one unpaused at the end; the facilitator behind a switch (`down`, `settle-down`, `settle-lost`); `waitUntil` for recovery times |
| `src/preload.ts` | `NODE_OPTIONS=--import`: the local profile for a command a person types (fail-closed outside the local mode) |
| `src/clients.ts` | the real clients through the bridge (`run.ts flows clients`, never part of `all`): Claude Code's own binary started by `sealcell claude`, OpenCode 1.19.6 (npm) and 2.4.4 (GitHub release, SHA-256 pinned) configured by the real `sealcell init`, each in a temporary HOME behind a refusing proxy; the bridge's local token (401 without it, `{file:…}` in OpenCode's config, the token in no output); report: `docs/rehearsal.md` § 6 and § 6.5 |
