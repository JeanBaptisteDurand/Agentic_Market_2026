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

## Open

- DCAP route (A: on-chain verifier on Hedera; C: off-chain verification published on HCS): after test S2.
- Panel side (right in the terminal; left in the desktop app if test S8 allows it).
- Final product name, domain, npm package. The name is the `name` of the EIP-712 domains (`packages/sdk/src/eip712.ts`), so it must be fixed before the contracts are deployed.
- The measurement's public repositories, task and model ([`measurement.md`](measurement.md)).
- After a platform redeploy, whether receipts of machines admitted only in the old `EnclaveRegistry` keep their vote (retire journal, decision 9; [`limits.md`](limits.md#skills)).
