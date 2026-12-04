# Status, lane by lane

Updated at each checkpoint. Last update: Friday, December 4, 2026, about 05:10 Paris, on `main` at `1981ae5` (after PR #37).

Every package below was written by coding agents from our specs, reviewed by a second agent, fixed, and merged locally by the lead coding agent under a team member's git identity (see [`ai/README.md`](ai/README.md), [`how-its-made.md`](how-its-made.md) and the journals in [`ai/journal/`](ai/journal/)). **Nothing has run on Hedera testnet yet: the accounts and keys are not set up.** The way there is [`runbook-testnet.md`](runbook-testnet.md).

| Lane | Scope | State |
|---|---|---|
| A | machines and trust: `contracts/EnclaveRegistry*`, `enclave/kit`, `enclave/gateway`, `enclave/deploy`, `deployments/` | contracts merged (#9); the 16 audit findings fixed and rechecked (#19); enclave kit, private inference gateway, Phala deploy and admission merged (#18); machine images keep only their role's packages, large sealed bodies per role, skill admission bound to the expected compose (#26); route C topic messages signed with the verifier key, operator HBAR for 5 machines (#30) |
| B | `web/`, `services/api/`, `demo/`, the video | website and indexer merged (#17); new contract events, the Sentinel, the accounts list, swap approvals as one swap on the exact route, the trapped page end to end (#24, #25); the indexer reads `born.ordersTopic`, shows a final `stop` as Stopped, lists the green light only from soft limits (#30); the leak measurement tooling in `demo/measurement/` (#33) |
| C | `contracts/AgentVault*`, `enclave/fleet-host/` (and `recipes/`), `packages/cli/src/mcp/fleet*` | vault and factory merged (#9, #19); fleet host, Smart DCA+, the Sentinel and the `fleet_*` tools merged (#15, #19); the fleet host on the enclave kit and the AI decision bought in x402 (#23); the threshold order and the green light (soft limit, approval of one exact swap) (#28); the AI cap priced with the drafted model, the host's model and price in `/health` (#30) |
| D | `packages/cli/`, `packages/sdk/`, `packages/claude-plugin/` (the pane) | pane module (#7), sdk (#11), `init`, the bridge and the MCP server (#14) merged; security review and the exact I15 confirmation (#23); `skill_run` with named inputs (#26); the pane shows a swap approval's route (#28); long coding sessions (12 MB on the AI routes, `count_tokens` answered locally) (#36); creator names and media types checked in the manifest schema, `skill_add` and the generator (I4) (#37) |
| E | `skills/`, `enclave/skill-base/`, `enclave/data-seller/`, `contracts/SkillRegistry*`, `contracts/ReceiptVotes*`, `services/verifier`, `attacker`, `demo-runner`, `faucet` | registries merged (#9, #19); trapped demo, fake attacker, video-cut worker, verifier, demo runner, faucet, discovery files (#12, #13, #20); the skill base, gate and network-less worker with the 85/10/5 split (#22); I13 end to end, the verifier builds the exact worker image the skill machine runs (#26); the verifier's `--worker-image` (#30); **the data seller** (#31); the outside creator's template and guide (`skills/_template`, `docs/creators.md`) (#35); the data seller's price changes on its ledger (#36); the creator-only publish mode (#37) |
| Testnet | `ops/`, `.env.example`, `docs/runbook-testnet.md` | the ops scripts (preflight, addresses, associate-usdc, create-topics, publish-skill, vps-env), the VPS compose and Caddy, `.env.example` reconciled, the runbook rewritten (#27); the deployment recorder reads `MIRROR_NODE_URL` (#30) |

## Merged since the last update (PR #29 to #33)

| PR | What |
|---|---|
| #29 | `main`'s tests green again: the ops workspace glob in the deploy test, and a trickling-body test that holds under load |
| #30 | fixes before the first testnet run (journal [`2026-12-04-polish1`](ai/journal/2026-12-04-polish1.md)): route C machines topic, the verifier's `--worker-image`, 170 HBAR for the operator, the recorder's mirror URL, the indexer's `ordersTopic` and final stop, the green light listing, the AI price per decision in the host's `/health` and in `fleet_plan` |
| #31 | the data seller: a Hedera DeFi snapshot sold in x402 (0.02 USDC) that pays for its own AI summary, on its own admitted machine (journal [`2026-12-04-dataseller`](ai/journal/2026-12-04-dataseller.md)) |
| #32 | CI bounded: the ffmpeg install may not hold the tests, and the job stops after 25 minutes |
| #33 | the leak measurement tooling: a recording relay, the analyzer, a repository with a fake `.env`, the runner; `demo/*` added to the workspace (journal [`2026-12-04-measure`](ai/journal/2026-12-04-measure.md), method in [`measurement.md`](measurement.md)) |

## Tests on `main`

`pnpm typecheck` passes for every package. `pnpm test` (Vitest, offline, no key): the counts per package are in the [README](../README.md#what-runs-today). On December 4 around 07:45 Paris, at `3b7f772` (after PR #48), a fresh clone from GitHub with an empty home folder and no `.env` passed every step of the README's [Quick check](../README.md#quick-check): 1,997 Vitest tests passed and 14 skipped (opt-in: live reads, Docker), and 220 Foundry tests passed (journal [`2026-12-04-fresh`](ai/journal/2026-12-04-fresh.md)). On a heavily loaded machine (other agents running), the tests that start a Node process for a dry run can hit their 5 s timeout; they pass when run alone.

## In progress

- **The judges' documents** (branch `docs/judges-v1`): the README, [`architecture.md`](architecture.md), [`how-its-made.md`](how-its-made.md), [`limits.md`](limits.md), this page, and the measured shares in [`ai/README.md`](ai/README.md).

## Waits for the `.env` (the team's accounts and keys, filled locally, never committed)

Every step of [`runbook-testnet.md`](runbook-testnet.md):

1. accounts created with an EVM alias, funded, associated with Circle's test USDC (preflight);
2. contracts deployed and recorded in `deployments/hedera-testnet.json`;
3. the platform topics (`machines`, `skills`, `verify`);
4. images pinned by digest; the gateway, the fleet host, the skill machines and the data seller deployed on Phala (dstack 0.6.6) and admitted;
5. `video-cut` and `trapped-demo` verified and published;
6. the site, the indexer and the demo services on the VPS (the domain is not chosen yet);
7. the demo owner and the demo agent launched.

The Thursday tests that need keys or a Phala VM (S2 route A or C, S3, S4, S5, S8) run along these steps ([`spikes.md`](spikes.md)).

## What remains after that

1. **The measurement:** revenue and costs read on testnet once agents and skills run; the "before and after" leak measurement runs (tooling merged in #33; the repositories, task and model wait for the team's confirmation, [`measurement.md`](measurement.md)).
2. **The live proofs** in the README's "Live on Hedera testnet" table (HashScan links only).
3. **The name, the domain and the npm package**; then pin the pane's install line and `npx` command to the published version.
4. **The video and the submission.**
