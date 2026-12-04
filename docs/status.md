# Status, lane by lane

Updated at each checkpoint. Last update: Friday, December 4, 2026, about 22:45 Paris, on `main` at `272d746` (after PR #84).

Every package below was written by coding agents from our specs, reviewed by a second agent, fixed, and merged locally by the lead coding agent under a team member's git identity (see [`ai/README.md`](ai/README.md), [`how-its-made.md`](how-its-made.md) and the journals in [`ai/journal/`](ai/journal/)). **Nothing has run on Hedera testnet yet: the accounts and keys are not set up.** The whole product did run on a local Hedera network, with stand-ins for Intel, the model provider, SaucerSwap and the oracles: the harness's flows, the real Claude Code and OpenCode clients, the testnet runbook typed command by command, and a last full regression on the code of PR #75 (170 steps, none failed) ([`rehearsal.md`](rehearsal.md)); then the same network was made to fail on purpose, one fault at a time, and the two money bugs it found are fixed ([`chaos.md`](chaos.md)). It was attacked by two red teams ([`security-review.md`](security-review.md), [`security-review-2.md`](security-review-2.md)), loaded ([`load.md`](load.md)), and its security guards were mutated to check that the tests can fail ([`mutation.md`](mutation.md)). The way to testnet is [`runbook-testnet.md`](runbook-testnet.md).

| Lane | Scope | State |
|---|---|---|
| A | machines and trust: `contracts/EnclaveRegistry*`, `enclave/kit`, `enclave/gateway`, `enclave/deploy`, `deployments/` | contracts merged (#9); the 16 audit findings fixed and rechecked (#19); enclave kit, private inference gateway, Phala deploy and admission merged (#18); machine images keep only their role's packages, large sealed bodies per role, skill admission bound to the expected compose (#26); route C topic messages signed with the verifier key, operator HBAR for 5 machines (#30); long sessions up to 12 MB through the gateway (#36); price by size and a daily provider budget (#41); the compose check is an allowlist, the provider check requires id-1 to id-4 (#45); the relay's gas estimate doubled for the machines' EVM calls (#50); the admission's public URL (#51); the compose check reads the worker's log settings by value (#58); machines associate Circle USDC at boot (#59); a paid call stops 15 s before its x402 transfer expires (#67); billed errors counted, charged answers kept 5 minutes and served again to the same bytes, a 90 s gateway limit (#70); a gateway pool of 8 large calls, 3 per payer (#71); a kept answer served again twice at most, a waiting retry that hangs up leaves at once, a purchase whose caller has gone is not settled, a payment valid more than 185 s from now refused (#79); a route's late answer dropped after its deadline and a 2 s grace (#82); a payment whose facilitator lost its answer looked up on the mirror node before the machine answers, payment twins (a nonce, the scheduled flag) refused, and the look-up counts only a transfer debited from the payer's own account (#84) |
| B | `web/`, `services/api/`, `demo/`, the video | website and indexer merged (#17); new contract events, the Sentinel, the accounts list, swap approvals, the trapped page end to end (#24, #25); `born.ordersTopic`, final stop, green light listing (#30); the leak measurement tooling (#33); the data seller in the indexer and on the site (#47); the site checked in a real browser, 112 views (#52, #53); the kept plan price under split lines (#67); the indexer's 64-vault cap reads our own vaults first (#68); revenue counted only once its settlement shows on the mirror node, money from our faucet followed hop after hop (#70); refused and pending revenue shown, never counted (#72); a Content-Security-Policy, token ids next to unknown symbols, look-alike skill ids (#73); the faucet's money followed in time order and through our machines' payouts, a transaction's lines audited together across ledgers (#79); the site check's live owner setting, `SITE_CHECK_OWNER` (#80) |
| C | `contracts/AgentVault*`, `enclave/fleet-host/` (and `recipes/`), `packages/cli/src/mcp/fleet*` | vault and factory merged (#9, #19); fleet host, Smart DCA+, the Sentinel and the `fleet_*` tools (#15, #19); the AI decision bought in x402 (#23); the threshold order and the green light (#28); the AI cap priced with the drafted model (#30); the threshold order's reference (#48); the agent's ERC-8004 registration gas raised from 1.2 M to 3 M (#50); a new vault read again until the relay sees it (#56); unique agent names across workstations, AI agents every hour by default with a 20 USDC AI cap (#59); an unregistered first turn tried again after 10 s (#65); 8 turn lanes, the Sentinel outside them, orders read on every pass (#68); a price floor per swap route set at launch, a pool quote at every turn, launches signed by the vault's owner, at most 3 agents per owner (#69); the owner allowlist in the measured compose (#71); unknown tokens named by their id in the MCP and the pane (#75); at most 5 launches a minute per owner, counted after the signature (#79); a launch signature with a high `s` refused by the host (#82); a swap of unknown outcome journaled as possibly gone through, never sent again (#84) |
| D | `packages/cli/`, `packages/sdk/`, `packages/claude-plugin/` (the pane) | pane module (#7), sdk (#11), `init`, the bridge and the MCP server (#14); security review and the exact I15 confirmation (#23); `skill_run` with named inputs (#26); long coding sessions, `count_tokens` answered locally (#36); I4 for names, then neutral names in `SKILL.md` (#37, #39); payments bound to the verified machine (I16, #45); 47 engine tests of the pane and its display fixes (#44); the bridge lists only the models the gateway prices (#56); Unicode-proof text filters and receipts that never throw (#58); `skill_rate` follows a retired votes deployment (#62); the red team's fixes: `init` writes the CLI's own path instead of an npm name, the bridge's proof to the launcher, filtered tool names (#66); the bridge's hang-up cuts the sealed call (#68); `skill_run` buys a one-call prepaid credit before the upload (#70); the bridge resends the same sealed bytes once after a lost answer (#72); the bridge requires its local token on every route (#73); one look-alike rule and one token naming rule in the sdk (#75); the store's real listing shape in the MCP, so the look-alike check compares with the real store; look-alikes read as `rn`→`m`, `vv`→`w`, `cl`→`d`, `0`→`o`, `1`→`l`; the bridge's proof names its port, and `sealcell claude` checks it every second and stops the assistant when it fails (#79); `credits.json` changed under a lock, the bridge's token file checked (a plain 0600 file of this account, no link), the local credit pack set to the gateway's count after a refused resend (#82); tests that kill the guards' surviving mutants (#83) |
| E | `skills/`, `enclave/skill-base/`, `enclave/data-seller/`, `contracts/SkillRegistry*`, `contracts/ReceiptVotes*`, `services/verifier`, `attacker`, `demo-runner`, `faucet` | registries (#9, #19); trapped demo, fake attacker, video-cut worker, verifier, demo runner, faucet, discovery files (#12, #13, #20); the skill base with the 85/10/5 split (#22); I13 end to end (#26); the data seller (#31); the outside creator's template and guide (#35); the creator-only publish mode (#37); the supervisor says when its boot clean-up is over, so the Docker test waits for it (#45); `video-cut` keeps one plan price when it could not buy its first plan (#59); a receipt votes once across `ReceiptVotes` deployments: the old one is retired to the new one (#60); the supervisor's flaky tests fixed at their cause (#64); the time limits of a paid call fit inside each other (#67); a prepaid skill credit, the plan purchase finished in the background (#70); the data seller's concurrent buyers share one snapshot (#71); at most 20 unspent credits per payer, and a call paid per call refused before any work when its payment's window cannot cover the skill's worst case (#79); the faucet keeps the place of an asker whose transfer failed at consensus (#79); the Docker test's control case, the payment-window test on the machine's clock (#80); a cut call's worker stopped at once by the supervisor, not at its time limit (#82) |
| Testnet | `ops/`, `.env.example`, `docs/runbook-testnet.md` | the ops scripts, the VPS compose and Caddy, the runbook (#27); the recorder's mirror URL (#30); the local Hedera rehearsal harness and its guarded local mode (#50, #56); the Hashgraph Online listing script, dry run only (#54); runbook step 8 funds `video-cut` with 0.10 USDC (#59); the runbook typed command by command from a fresh clone, 14 fixes (#65); load, abuse and soak tests in `ops/load` (#68); every GitHub Action pinned by commit, the fleet host's demo settings in runbook step 7 (#71); the gitleaks download checked against its SHA-256 (#72); the last regression's harness: the floor, the prepaid credit, a broken download, the settlement audit, the site under the Caddyfile's policy, `local-node.sh` waits for the relay (#78); the README's judge commands checked on a fresh clone (#77); the mutation runner, `ops/mutation/` (#83); the chaos rehearsal, `run.ts chaos` with its fault helpers (#84) |

## Merged since the last update (PR #81 to #84)

| PR | What |
|---|---|
| #81 | the judges' documents v4: the second red team, the last regression and the walkthrough, counts to PR #80 ([journal](ai/journal/2026-12-04-docs4.md)) |
| #82 | six limits of the second red team closed, each with a test that fails first: a locked credits file, a checked token file, low-`s` launch signatures, late answers dropped, cut workers stopped, the credit pack after a refused resend ([journal](ai/journal/2026-12-04-hard3.md)) |
| #83 | mutation testing of the security guards: 213 mutants over 63 guards; the 41 survivors of the first 198 each killed by a new test or shown equivalent, no product change ([`mutation.md`](mutation.md), [journal](ai/journal/2026-12-04-mutation.md)) |
| #84 | the infrastructure made to fail on purpose on a local network: a lost settlement answer now checked on the mirror node (C1), a swap of unknown outcome never resent (C2), the look-up attacked by three skeptics before merging ([`chaos.md`](chaos.md), [journal](ai/journal/2026-12-04-chaos.md)) |

## Merged before (PR #76 to #80)

| PR | What |
|---|---|
| #76 | the judges' documents after a simulated jury: the route named in the headline, "For a judge in 2 minutes", "Hedera prizes", counts to PR #75 ([journal](ai/journal/2026-12-04-docs3.md)) |
| #77 | the README's judge commands typed on a fresh public clone: Docker with buildx, every remote host named, pnpm without `sudo` ([journal](ai/journal/2026-12-04-judgewalk.md)) |
| #78 | the last local regression before testnet: 170 steps, none failed; the real clients with the bridge's token; the site under its policy ([`rehearsal.md`](rehearsal.md) § 8, [journal](ai/journal/2026-12-04-rehearsal4.md)) |
| #79 | the second red team on the code added since the first: 146 attacks, 126 held, 20 found and fixed (5 medium, 15 low) ([`security-review-2.md`](security-review-2.md), [journal](ai/journal/2026-12-04-redteam2.md)) |
| #80 | the sealed side's Docker test can fail, with a control case; the payment-window test on the machine's clock; the kit's expected warning checked; the site check's owner setting ([journal](ai/journal/2026-12-04-polish9.md)) |

## Merged before (PR #61 to #75)

| PR | What |
|---|---|
| #61 | the judges' documents brought to PR #60 ([journal](ai/journal/2026-12-04-docs2.md)) |
| #62 | `skill_rate` follows a retired votes deployment; the plan price a split kept is said on the ledger ([journal](ai/journal/2026-12-04-polish4.md)) |
| #63 | the real Claude Code and OpenCode 1 and 2 clients through the bridge on the local network ([`rehearsal.md`](rehearsal.md) § 6, [journal](ai/journal/2026-12-04-clients.md)) |
| #64 | the supervisor's flaky tests fixed at their cause, a boot race ([journal](ai/journal/2026-12-04-flaky.md)) |
| #65 | the testnet runbook run literally on a local network: 14 fixes, the demo's moments timed, the 162-step run again ([`rehearsal.md`](rehearsal.md) § 7, [journal](ai/journal/2026-12-04-rehearsal3.md)) |
| #66 | the red team across components: 136 attacks, 102 held, 30 found and fixed, 4 left open at the report (the price floor, closed by #69; 3 low side channels, still open) ([`security-review.md`](security-review.md), [journal](ai/journal/2026-12-04-redteam.md)) |
| #67 | the time limits of a paid skill call fit inside each other, the payment's window included; the kept plan price on the site; a nightly deep fuzz run ([journal](ai/journal/2026-12-04-polish5.md)) |
| #68 | load, abuse and soak tests, and the eight problems they found ([`load.md`](load.md), [journal](ai/journal/2026-12-04-load.md)) |
| #69 | the vault's price floor set at launch, a quote at every turn, launches signed by the vault's owner ([journal](ai/journal/2026-12-04-hardfleet.md)) |
| #70 | prepaid credits for skill calls, billed errors, charged answers served again, settlements audited on the mirror node ([journal](ai/journal/2026-12-04-hardpay.md)) |
| #71 | a gateway pool of 8, a shared snapshot in the data seller, actions pinned by commit, the fleet host's demo settings ([journal](ai/journal/2026-12-04-polish6.md)) |
| #72 | the bridge resends a lost answer without paying twice; only audited revenue counted on the site; the gitleaks download checked ([journal](ai/journal/2026-12-04-polish7.md)) |
| #73 | the bridge requires its local token, a Content-Security-Policy for the site, token ids, look-alike skill ids ([journal](ai/journal/2026-12-04-hardlocal.md)) |
| #74 | the kit's and the gateway's concurrency tests wait for state, not for delays ([journal](ai/journal/2026-12-04-flaky2.md)) |
| #75 | one look-alike rule and one token naming rule in the sdk, used by the MCP, the pane and the site ([journal](ai/journal/2026-12-04-polish8.md)) |

## Merged before (PR #34 to #60)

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

`pnpm typecheck` passes for every package. At `272d746` (after PR #84): 2,779 Vitest tests passed and 13 skipped (opt-in: live reads, Docker) in 22 packages, and 264 Foundry tests passed, none skipped; with Docker, the skill base's 137 of 137, its control case included. CI passed on that commit, and on every merge from PR #60 to PR #84; the Docker control case passed on CI's Linux runner. The counts per package and the environment are in the [README](../README.md#what-runs-today). The two flaky supervisor tests that failed on `main`'s CI after #42, #53 and #59 were fixed at their cause in PR #64 (a race with the supervisor's boot clean-up), and the kit's and the gateway's timing tests in PR #74 ([`how-its-made.md`](how-its-made.md#how-we-merge)); the skill base's payment-window test runs on the machine's clock since PR #80. Run under an extreme load (a load average of about 100 on 10 cores, four suites at once) with Vitest's default 5 s limit instead of the package's 30 s, up to 10 other skill base tests time out; with the package's own `test` script they pass (polish9 journal, "Still open"). On December 4 around 07:45 Paris, at `3b7f772` (after PR #48), a fresh clone from GitHub with an empty home folder and no `.env` passed every step of the README's [Quick check](../README.md#quick-check) (journal [`2026-12-04-fresh`](ai/journal/2026-12-04-fresh.md)); at `d601235` (after PR #63), the runbook's step 0 passed in a fresh clone too ([`rehearsal.md`](rehearsal.md) § 7.1).

## In progress

Nothing besides this documents pass (branch `docs/jb-decisions`, JB's decisions of December 4 and the counts to PR #84). No other lane is running.

## The first blocker: the accounts

The name is decided: `sealcell` stays (JB, December 4, about 22:40), as it already is in the contracts' EIP-712 domains, so the contracts can be deployed as they are. Machines are admitted by route C; route A can be added later without redeploying (`setDcapVerifier`) if test S2 passes quickly. What blocks testnet now is the team's accounts and keys. The domain is not bought yet, and the npm name is not reserved (red team goal 8).

## Waits for the `.env` (the team's accounts and keys, filled locally, never committed)

Every step of [`runbook-testnet.md`](runbook-testnet.md):

1. accounts created with an EVM alias, funded, associated with Circle's test USDC (preflight);
2. contracts deployed and recorded in `deployments/hedera-testnet.json`;
3. the platform topics (`machines`, `skills`, `verify`);
4. images pinned by digest; the gateway, the fleet host, the skill machines and the data seller deployed on Phala (dstack 0.6.6) and admitted;
5. `video-cut` and `trapped-demo` verified and published; `video-cut` funded with 0.10 USDC;
6. the site, the indexer and the demo services on the VPS (the domain is not bought yet);
7. the demo owner's accounts in the fleet host's allowlist, then the demo owner and the demo agent launched (the owner is a new dedicated account, never a personal one: JB, December 4);
8. the Hashgraph Online listing (`ops/scripts/register-hol.ts`, with its own HOL account).

The Thursday tests that need keys or a Phala VM (S2, route A, which comes only if it passes quickly; S3, S4's model provider half, S5, S8) run along these steps ([`spikes.md`](spikes.md)). The testnet checklist of what only a live run proves is in [`invariants.md`](invariants.md#checklist-for-testnet-what-only-a-live-run-proves).

## What remains after that

1. **The measurement:** revenue and costs read on testnet once agents and skills run, first the data seller's, our Most Profitable Agent entry; the "before and after" leak measurement runs (tooling merged in #33; the repositories, task and model wait for the team's confirmation, [`measurement.md`](measurement.md)).
2. **The live proofs** in the README's "Live on Hedera testnet" table (HashScan links only).
3. **The domain and the npm package**; then pin the pane's install line (a git tag) and, once the npm name is ours, set the exact published version (`SEALCELL_PUBLISHED_VERSION`, `VITE_CLI_VERSION`); until then `init` and the site use the CLI from a clone (red team goal 8).
4. **The video and the submission.**
