# Decisions

One line per decision: time (Paris), who, what. Newest at the bottom. "Lead agent" means the lead coding agent that dispatches the lanes and merges them; its choices are listed so that the team can check them. Smaller choices left open by the specs are in each journal's "Decisions to check".

| When (2026, Paris) | Who | Decision |
|---|---|---|
| Dec 3, 18:20 | JB | Public repository `JeanBaptisteDurand/Agentic_Market_2026` created on GitHub. |
| Dec 3, 18:24 | JB | Work goes through branches and pull requests, merged into `main`, in small commits (this replaces the "main only" rule of the pre-event plan). |
| Dec 3, 18:24 | JB | Commit authors and committers are team members only, with their GitHub noreply address; no AI co-author line. What AI wrote is recorded in `docs/ai/`. |
| Dec 3, 18:35 | lead agent | Working product name `sealcell` in code, in one constant (`packages/sdk/src/brand.ts`). The final name is JB and Florent's call. |
| Dec 3, 18:35 | lead agent | Toolchain: pnpm 10 workspace, TypeScript 7.0.2 for type checking, Vitest 5. Node 22.18 or newer runs the TypeScript sources directly (type stripping): imports use `.ts` extensions, and only erasable syntax is allowed. |
| Dec 3, about 23:30 | JB | Work resumes after the weekly usage limit was reset, with at most three agents at a time (JB's standing budget rule). |
| Dec 3, about 23:30 | lead agent | One reviewer per piece instead of two, to fit that budget. |
| Dec 4, about 02:20 | JB | "About ten times fewer commits." Since then, each agent branch is squashed into one commit before its pull request, and agents make 1 to 3 commits. |
| Dec 4, about 03:00 | lead agent | After merging PRs #27 and #28 before their CI had started, the merge helper waits for the CI jobs to appear and refuses to merge on any failed or cancelled job ([`how-its-made.md`](how-its-made.md#how-we-merge)). |
| Dec 4, from about 05:10 | lead agent | Part of the agent budget goes to testing lanes that only look for what the builders missed: the invariant audit (PR #43), Docker isolation tests in CI (PR #46), a fresh clone (PR #49), two runs on a local Hedera network (PRs #50 and #56), the site in a real browser (PR #52), property tests (PR #55), contract fuzzing (PR #57). A real bug they find stays as a documented expected failure until a fix lane closes it. |
| Dec 4, about 05:25 | JB | "Still credit, keep going at full speed": the agents keep running while JB is away, and the lead takes the open technical decisions with the options it had recommended. |
| Dec 4, 05:50 | lead agent | A12: the generated `SKILL.md` replaces the creator's tool, input and output names with neutral names (`file_1`, `text_1`, `output_1`), so that invariant I4 holds by construction, not by a word list (PR #39). |
| Dec 4, 06:10 | lead agent | A11: AI calls are priced by size (one unit per started 1 MB + 16 KiB), with a daily budget of what the gateway spends at the model provider (PR #41). The other option was one price per call up to 12 MB, where a full 12 MB call could cost the gateway 20 to 28 times what it was paid. |
| Dec 4, about 06:15 | lead agent | Every test gets 30 s instead of Vitest's 5 s default: several timed out on loaded CI runners (PR #42). |
| Dec 4, about 08:45 | lead agent | The Hashgraph Online SDK (`@hashgraphonline/standards-sdk`) is not a dependency: it brought about 660 packages and changed the lockfile entries of the enclave images. The two pieces we use (the HCS-11 profile schema and the HCS-14 identifier) are vendored with their Apache-2.0 license, and the profile is read back through the mirror node (PR #54, [journal](ai/journal/2026-12-04-hol.md)). |
| Dec 4, about 10:00 | lead agent | The bug found by contract fuzzing (a receipt could vote again on an older `ReceiptVotes` deployment) is fixed in the contract before anything is deployed, rather than documented as a limit (PR #60, merged at 10:32). |
| Dec 4, about 10:00 | lead agent | The bugs found by the property tests are fixed (PR #58), and so are those the second local run found that the demo would trip on: `video-cut`'s first AI plan, unique agent names, USDC associated at boot, an AI agent deciding every hour by default with a 20 USDC cap on its AI budget (PR #59). |
| Dec 4, about 10:45 | lead agent | Two more testing lanes before testnet: the real Claude Code and OpenCode clients through the bridge on the local network (PR #63), and the testnet runbook typed command by command from a fresh clone (PR #65). Flaky tests are fixed at their cause, with loop evidence, never retried (PRs #64 and #74). |
| Dec 4, about 11:40 | lead agent | A red team across components: one workflow runs eight attackers one after the other on one branch, each with one goal, each finding proved by a test that fails first (PR #66, [`security-review.md`](security-review.md)). Then load, abuse and soak tests of the public pieces (PR #68, [`load.md`](load.md)). |
| Dec 4, about 13:15 | lead agent | Nothing of ours runs an npm name we do not own: `init` writes the CLI's own path for OpenCode and the pane's launcher, and the site shows commands from a clone, until the name is chosen, reserved and pinned at an exact version (red team S8-1, PR #66). |
| Dec 4, about 13:20 | lead agent | The red team's open items are closed in code before testnet, by three fix lanes with their own reviewers rather than documented as limits: the vault's price floor at half the pool's rate, a quote at every turn and launches signed by the vault's owner (PR #69); a one-call prepaid credit for skill calls, billed errors, charged answers served again and the settlement audit (PR #70); the bridge's local token on every route and the site's Content-Security-Policy (PR #73). |
| Dec 4, about 14:15 | lead agent | From the load tests: the gateway takes 8 large calls at once, 3 per payer (was 12 and 4; 12 held 12 MB calls took 1.2 to 1.5 GB). Every GitHub Action pinned by commit SHA (PR #71), and the gitleaks download checked against the release's SHA-256 (PR #72). |
| Dec 4, about 15:20 | lead agent | Before testnet: a last full regression on a local Hedera network and a second red team (both running at the time of writing); and a documents pass after a simulated jury of three judges (a technical judge, a Hedera partner-prize judge, a security engineer) found overclaims in our own texts. |

## Open

- **Final product name, domain, npm package: the first blocker.** The name is the `name` of the EIP-712 domains (`packages/sdk/src/eip712.ts`), so it must be fixed before the contracts are deployed; the npm name must then be reserved before anyone sets an exact published version (red team goal 8).
- **The entry for Hedera's "Most Profitable Agent":** `video-cut` (0.05 USDC a run, its AI plan 0.015, the rest split 85/10/5) or the data seller (0.02 USDC a snapshot to start, adaptive, its AI summary 0.015). The README's "Hedera prizes" section lists both; the team picks one.
- **The price floor at half the pool's rate at launch** (PR #69): tighter would stop an honest agent after an ordinary move of the thin test pools, since the owner cannot lower a floor while the agent runs; looser lets a hacked host sell lower (hardfleet journal, decision 1).
- **The prepaid skill credit** (PR #70): one call per credit (not a pack), bought for every `skill_run` and not only for long skills; an unspent credit expires after one day and stays with the machine (hardpay journal, decisions 1, 3 and 4).
- **RedPill's accepted compose hashes** in the gateway's settings: `[]` (measured at each check, not pinned) or a pinned hash (rehearsal3 journal, decision 8).
- **Where the skill verifier runs:** on the VPS (`linux/amd64`, like the TDX machines) or on a Mac with Apple silicon (emulated, slower: `video-cut`'s dry run took 61 s) (rehearsal3 journal, decision 4).
- DCAP route (A: on-chain verifier on Hedera; C: off-chain verification published on HCS): after test S2.
- Panel side (right in the terminal; left in the desktop app if test S8 allows it).
- The measurement's public repositories, task and model ([`measurement.md`](measurement.md)).
- After a platform redeploy, whether receipts of machines admitted only in the old `EnclaveRegistry` keep their vote (retire journal, decision 9; [`limits.md`](limits.md#skills)).
