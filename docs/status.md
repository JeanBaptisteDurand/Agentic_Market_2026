# Status, lane by lane

Updated at each checkpoint. Last update: Friday, December 4, 2026, about 10:45 Paris, on `main` at `f2df388` (after PR #60).

Every package below was written by coding agents from our specs, reviewed by a second agent, fixed, and merged locally by the lead coding agent under a team member's git identity (see [`ai/README.md`](ai/README.md), [`how-its-made.md`](how-its-made.md) and the journals in [`ai/journal/`](ai/journal/)). **Nothing has run on Hedera testnet yet: the accounts and keys are not set up.** The whole product did run twice on a local Hedera network, with stand-ins for Intel, the model provider, SaucerSwap and the oracles ([`rehearsal.md`](rehearsal.md)). The way to testnet is [`runbook-testnet.md`](runbook-testnet.md).

| Lane | Scope | State |
|---|---|---|
| A | machines and trust: `contracts/EnclaveRegistry*`, `enclave/kit`, `enclave/gateway`, `enclave/deploy`, `deployments/` | contracts merged (#9); the 16 audit findings fixed and rechecked (#19); enclave kit, private inference gateway, Phala deploy and admission merged (#18); machine images keep only their role's packages, large sealed bodies per role, skill admission bound to the expected compose (#26); route C topic messages signed with the verifier key, operator HBAR for 5 machines (#30); long sessions up to 12 MB through the gateway (#36); price by size and a daily provider budget (#41); the compose check is an allowlist, the provider check requires id-1 to id-4 (#45); the relay's gas estimate doubled for the machines' EVM calls (#50); the admission's public URL (#51); the compose check reads the worker's log settings by value (#58); machines associate Circle USDC at boot (#59) |
| B | `web/`, `services/api/`, `demo/`, the video | website and indexer merged (#17); new contract events, the Sentinel, the accounts list, swap approvals, the trapped page end to end (#24, #25); `born.ordersTopic`, final stop, green light listing (#30); the leak measurement tooling (#33); the data seller in the indexer and on the site (#47); the site checked in a real browser, 112 views (#52, #53) |
| C | `contracts/AgentVault*`, `enclave/fleet-host/` (and `recipes/`), `packages/cli/src/mcp/fleet*` | vault and factory merged (#9, #19); fleet host, Smart DCA+, the Sentinel and the `fleet_*` tools (#15, #19); the AI decision bought in x402 (#23); the threshold order and the green light (#28); the AI cap priced with the drafted model (#30); the threshold order's reference (#48); the agent's ERC-8004 registration gas raised from 1.2 M to 3 M (#50); a new vault read again until the relay sees it (#56); unique agent names across workstations, AI agents every hour by default with a 20 USDC AI cap (#59) |
| D | `packages/cli/`, `packages/sdk/`, `packages/claude-plugin/` (the pane) | pane module (#7), sdk (#11), `init`, the bridge and the MCP server (#14); security review and the exact I15 confirmation (#23); `skill_run` with named inputs (#26); long coding sessions, `count_tokens` answered locally (#36); I4 for names, then neutral names in `SKILL.md` (#37, #39); payments bound to the verified machine (I16, #45); 47 engine tests of the pane and its display fixes (#44); the bridge lists only the models the gateway prices (#56); Unicode-proof text filters and receipts that never throw (#58) |
| E | `skills/`, `enclave/skill-base/`, `enclave/data-seller/`, `contracts/SkillRegistry*`, `contracts/ReceiptVotes*`, `services/verifier`, `attacker`, `demo-runner`, `faucet` | registries (#9, #19); trapped demo, fake attacker, video-cut worker, verifier, demo runner, faucet, discovery files (#12, #13, #20); the skill base with the 85/10/5 split (#22); I13 end to end (#26); the data seller (#31); the outside creator's template and guide (#35); the creator-only publish mode (#37); the supervisor says when its boot clean-up is over, so the Docker test waits for it (#45); `video-cut` keeps one plan price when it could not buy its first plan (#59); a receipt votes once across `ReceiptVotes` deployments: the old one is retired to the new one (#60) |
| Testnet | `ops/`, `.env.example`, `docs/runbook-testnet.md` | the ops scripts, the VPS compose and Caddy, the runbook (#27); the recorder's mirror URL (#30); the local Hedera rehearsal harness and its guarded local mode (#50, #56); the Hashgraph Online listing script, dry run only (#54); runbook step 8 funds `video-cut` with 0.10 USDC (#59) |

## Merged since the last update (PR #34 to #60)

| PR | What |
|---|---|
| #34 | the judges' documents, first version ([journal](ai/journal/2026-12-04-docs.md)) |
| #35 | the outside creator's template and guide ([journal](ai/journal/2026-12-04-creator.md), [`creators.md`](creators.md)) |
| #36 | long coding sessions through the bridge and the gateway (12 MB), `count_tokens` locally, the data seller's price changes on its ledger ([journal](ai/journal/2026-12-04-polish2.md)) |
| #37 | I4 for skill names and media types; a creator-only publish mode ([journal](ai/journal/2026-12-04-i4names.md)) |
| #38 | the creator guide, the ops README, the limits and the status brought up to PR #37 |
| #39 | neutral input and output names in `SKILL.md`: I4 by construction ([journal](ai/journal/2026-12-04-aliases.md)) |
| #40 | the sdk refuses duplicate output names |
| #41 | AI calls priced by size, with a daily provider budget ([journal](ai/journal/2026-12-04-sizeprice.md)) |
| #42 | every test gets 30 s; the docs brought to the price by size |
| #43 | the audit of the 18 invariants, with new tests and four gaps made visible ([`invariants.md`](invariants.md), [journal](ai/journal/2026-12-04-invariants.md)) |
| #44 | 47 engine tests of the pane, and the display fixes they found ([journal](ai/journal/2026-12-04-panel2.md)) |
| #45 | the four invariant gaps closed: payee binding (I16), compose allowlist (I14), provider verdict (I2), the Docker test's wait (I3) ([journal](ai/journal/2026-12-04-gaps.md)) |
| #46 | CI runs the sealed worker's Docker isolation tests and the verifier's Docker build |
| #47 | the data seller in the indexer and on the site; the threshold order's own words ([journal](ai/journal/2026-12-04-indexer3.md)) |
| #48 | loose ends: top-up links in the pane, the data seller's page and public URL, the order's reference ([journal](ai/journal/2026-12-04-loose.md)) |
| #49 | the README works from a fresh clone: a Quick check and measured counts ([journal](ai/journal/2026-12-04-fresh.md)) |
| #50 | the first local Hedera rehearsal: 57 steps, none failed, and the bugs it found ([`rehearsal.md`](rehearsal.md), [journal](ai/journal/2026-12-04-rehearsal.md)) |
| #51 | operator tools: clear failures, quiet compose checks, the admission's public URL, package READMEs ([journal](ai/journal/2026-12-04-polish3.md)) |
| #52 | the site checked in a real browser, 112 views, and the fixes ([journal](ai/journal/2026-12-04-siteqa.md)) |
| #53 | the site says the CLI is not on npm yet, and shows how to buy from the data seller |
| #54 | the Hashgraph Online directory listing script (HCS-10, HCS-11), the HOL SDK vendored in part ([journal](ai/journal/2026-12-04-hol.md)) |
| #55 | property tests of the security-critical code, with the real bugs they found kept as expected failures ([journal](ai/journal/2026-12-04-fuzzts.md)) |
| #56 | the second local rehearsal: the gateway, AI decisions, the data seller and real skill workers, 162 steps, none failed ([`rehearsal.md`](rehearsal.md) § 5, [journal](ai/journal/2026-12-04-rehearsal2.md)) |
| #57 | contract invariant fuzzing: 18 invariants on the vault, the registry and the votes ([journal](ai/journal/2026-12-04-fuzzsol.md)) |
| #58 | the fixes for the property tests' bugs: Unicode-proof filters, receipts that never throw, the compose read by value ([journal](ai/journal/2026-12-04-filterfix.md)) |
| #59 | demo readiness: `video-cut` keeps its next plan, USDC associated at boot, unique agent names, a sane AI budget ([journal](ai/journal/2026-12-04-demofix.md)) |
| #60 | `ReceiptVotes`: an older deployment is retired to its successor, so a receipt votes once across deployments; the fuzzing's two known-bug tests became normal tests ([journal](ai/journal/2026-12-04-retire.md)) |

## Tests on `main`

`pnpm typecheck` passes for every package. At `f2df388`: 2,218 Vitest tests passed and 12 skipped (opt-in: live reads, Docker) in 21 packages, and 254 Foundry tests passed, none skipped; CI passed on that commit. The counts per package and the environment are in the [README](../README.md#what-runs-today). On December 4 around 07:45 Paris, at `3b7f772` (after PR #48), a fresh clone from GitHub with an empty home folder and no `.env` passed every step of the README's [Quick check](../README.md#quick-check) (journal [`2026-12-04-fresh`](ai/journal/2026-12-04-fresh.md)). Since PR #42 every test has 30 s instead of Vitest's 5 s. Two timing tests of the skill-base supervisor still failed on `main`'s CI three times after that (after #42, #53 and #59; each next merge passed): they are not timeouts, and they are not fixed yet ([`how-its-made.md`](how-its-made.md#how-we-merge), [`limits.md`](limits.md#skills)).

## In progress

- **The real clients** (branch `test/real-clients`): OpenCode and Claude Code run against the bridge on the local network rehearsal.
- **These documents** (branch `docs/judges-v2`).

## Waits for the `.env` (the team's accounts and keys, filled locally, never committed)

Every step of [`runbook-testnet.md`](runbook-testnet.md):

1. accounts created with an EVM alias, funded, associated with Circle's test USDC (preflight);
2. contracts deployed and recorded in `deployments/hedera-testnet.json` (after the name is chosen: it is in the EIP-712 domains);
3. the platform topics (`machines`, `skills`, `verify`);
4. images pinned by digest; the gateway, the fleet host, the skill machines and the data seller deployed on Phala (dstack 0.6.6) and admitted;
5. `video-cut` and `trapped-demo` verified and published; `video-cut` funded with 0.10 USDC;
6. the site, the indexer and the demo services on the VPS (the domain is not chosen yet);
7. the demo owner and the demo agent launched;
8. the Hashgraph Online listing (`ops/scripts/register-hol.ts`, with its own HOL account).

The Thursday tests that need keys or a Phala VM (S2 route A or C, S3, S4, S5, S8) run along these steps ([`spikes.md`](spikes.md)). The testnet checklist of what only a live run proves is in [`invariants.md`](invariants.md#checklist-for-testnet-what-only-a-live-run-proves).

## What remains after that

1. **The measurement:** revenue and costs read on testnet once agents and skills run; the "before and after" leak measurement runs (tooling merged in #33; the repositories, task and model wait for the team's confirmation, [`measurement.md`](measurement.md)).
2. **The live proofs** in the README's "Live on Hedera testnet" table (HashScan links only).
3. **The name, the domain and the npm package**; then pin the pane's install line (a git tag) and, once the npm name is ours, set the exact published version (`SEALCELL_PUBLISHED_VERSION`, `VITE_CLI_VERSION`); until then `init` and the site use the CLI from a clone (red team goal 8).
4. **The video and the submission.**
