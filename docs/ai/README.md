# How we use AI

ETHGlobal asks every team to say which AI tools it uses, how, and which parts of the project AI wrote, and, for spec-driven work, to publish the specs, prompts and working documents. This file is kept up to date during the event. The final shares are measured at submission.

## Tools

- **Claude Code**, on the team members' own accounts: research and planning before the event; coding agents during the event.
- **OpenCode**: will be used as a user-side client to test our private inference and MCP server (test S4, pending in [`../spikes.md`](../spikes.md)). Until then, `init`'s tests check our OpenCode 1.x and 2.x config files against a fake `opencode` binary.

## Method: spec-driven

1. **Before the event**, we wrote plain-text specs and plans (in French) with Claude Code, from the team's decisions. They are in [`../specs/`](../specs/README.md), dated December 1 and 2, 2026, and contain no code. Everything written before the start is declared in [`../prior-work.md`](../prior-work.md).
2. **During the event**, each piece is built by coding agents from its spec (the full method, with the review counts: [`../how-its-made.md`](../how-its-made.md)):
   - a builder agent works on its own branch, in its own git worktree;
   - an independent reviewer agent checks the branch against the spec and the invariants and tries to break it;
   - a fix run applies the findings, one test per finding, and records them in the journal's "Review" section;
   - the lead coding agent merges the pull request into `main` locally, under a team member's git identity, once CI is green (commit authors are team members only: [`../decisions.md`](../decisions.md), December 3, 18:24); since December 4, about 02:20, each branch is squashed into one commit first, at JB's request for fewer commits;
   - from December 4, testing lanes (an invariant audit, two runs on a local Hedera network, contract fuzzing, property tests, a browser check of the site, a fresh clone) look for what the builders missed, and fix lanes close what they find ([`../how-its-made.md`](../how-its-made.md#how-we-tested-it-and-what-each-method-found)).
3. **Logs:** one file per agent run in [`journal/`](journal/), named `<date>-<agent>.md`. Each log says what the agent was asked, which files it wrote, its test results, the decisions it left to the team, and what blocked it. Logs never contain a key or a token.
4. **Prompts.** The instructions drafted before the event for overnight agents are in [`../specs/plans/TASKS.md`](../specs/plans/TASKS.md) § 3. The briefs actually given to the agents during the event are in [`prompts/`](prompts/README.md): the shared rules file every agent read first, one brief per lane (38 briefs, from the first waves to the testing and fix lanes of December 4), and the workflow scripts that sent each brief to a builder, a reviewer and a fixer, plus `review-fix-workflow.js.txt`, which reviews code already merged and fixes it on a branch (local paths replaced by placeholders). The first runs of December 3 (contracts, sdk, panel, CLI skeleton) were launched with one-off prompts that were not saved as files: the first line of their journals ("Asked: …") summarizes them.

## Which parts AI wrote

- **All the code in this repository was written by coding agents (Claude Code) from our specs.** We have not separated lines typed by hand from lines written by agents; until we do, read every line of code here as written by a coding agent. The team decides what to build, answers the decisions the agents list, and will run it on Hedera testnet. The lead coding agent dispatches the runs and merges them under a team member's identity.
- Commit authors are team members; no AI co-author line appears in the history (a git hook refuses one). That is why the record of what AI wrote lives here and in the journals, not in commit trailers.
- **Lines per package**, measured on December 4, 2026, about 10:40 Paris, at `f2df388` (after PR #60), with `git ls-tree` and `wc -l`: source files are `.ts`, `.tsx`, `.sol`, `.mjs`, `.js`, `.sh`, `.css`, `.html`, and every file whose name contains `Dockerfile` (with its `.dockerignore`) or `Caddyfile`; generated ABIs and the lockfile excluded; "tests" are files under a `test/`, `tests/` or `unit/` folder, or named `*.test.*`. Blank lines and comments are counted. The same script, run on `1748872`, gives the first version's table within 7 lines (`skills/video-cut`: 2,496 instead of 2,489).

  | Package | Source lines | Test lines | Written by (agent runs, from the journals' "Files written" and the PRs that touched it) |
  |---|---|---|---|
  | `contracts/` (Solidity and deploy scripts) | 3,079 | 6,966 | contracts, contracts-fix, contracts-integrate, invariants, rehearsal, fuzzsol, retire |
  | `enclave/kit` | 3,576 | 1,650 | enclave, skillse2e, rehearsal, polish3, fuzzts, demofix |
  | `enclave/gateway` | 1,291 | 1,202 | enclave, polish2, sizeprice, invariants, gaps, polish3 |
  | `enclave/deploy` | 1,830 | 1,612 | enclave, dataseller, skillse2e, polish1, invariants, gaps, fresh, rehearsal, polish3, fuzzts, filterfix |
  | `enclave/fleet-host` | 4,575 | 3,780 | fleet, integration, recipes2, polish1, gaps, loose, rehearsal, polish3, rehearsal2 |
  | `enclave/skill-base` | 2,953 | 2,179 | skillbase, skillse2e, gaps, fresh, demofix |
  | `enclave/data-seller` | 1,442 | 1,145 | dataseller, polish2, invariants, gaps, loose, polish3 |
  | `packages/sdk` | 5,233 | 5,428 | sdk (with additions by enclave, services, skillbase, indexer2, recipes2, polish2, i4names, sizeprice, loose, polish3), fuzzts, filterfix |
  | `packages/cli` | 7,564 | 5,524 | skeleton (PR #10), local, fleet (`src/mcp/fleet/`), integration, recipes2, skillse2e, polish1, polish2, i4names, aliases, sizeprice, invariants, gaps, indexer3, loose, polish3, fuzzts, rehearsal2, demofix |
  | `packages/claude-plugin` | 2,968 | 2,831 | panel, recipes2, panel2, loose |
  | `services/api` | 4,949 | 3,248 | site, contracts-integrate, indexer2, polish1, indexer3, loose |
  | `services/verifier` | 2,595 | 1,421 | services, skillse2e, polish1, i4names, aliases, fresh, polish3 |
  | `services/attacker` | 746 | 953 | trapped |
  | `services/demo-runner` | 688 | 355 | services, gaps |
  | `services/faucet` | 542 | 207 | services |
  | `services/well-known` | 446 | 211 | services, loose |
  | `skills/video-cut` | 2,496 | 1,588 | videocut, skillbase, polish1 |
  | `skills/trapped-demo` | 701 | 1,029 | trapped, skillbase, polish1 |
  | `skills/_template` | 363 | 720 | creator, i4names, aliases |
  | `web/` | 4,622 | 1,190 | site, contracts-integrate, indexer2, polish1, polish2, indexer3, fresh, siteqa |
  | `ops/` (with `ops/rehearsal/`) | 7,798 | 2,481 | testnet, polish1, i4names, fresh, rehearsal, hol, rehearsal2 |
  | `demo/measurement` | 2,046 | 856 | measure, polish2, fresh |
  | **Total** | **62,503** | **46,576** | |

  Since the first measurement (at `1748872`, after PR #33: 52,402 source and 32,690 test lines), the source grew by about 10,100 lines and the tests by about 13,900: most of the work after PR #33 went into tests (the invariant audit, the contract fuzzing, the property tests, the rehearsal harness in `ops/rehearsal/`). The repository setup (guards, hooks, CI, monorepo skeleton) was written by the lead coding agent that coordinates the lanes ([`journal/2026-12-03-lead-agent.md`](journal/2026-12-03-lead-agent.md)). The small PRs that carry the agents' requests, repair CI or touch the site (#10, #16, #21, #25, #29, #32, #38, #40, #42, #46, #53) have no journal of their own; their commit messages say what they change.
- **Documents:** the specs (4,149 lines, pre-event) were drafted with Claude Code from the team's decisions; the formats between pieces in [`../contracts/`](../contracts/README.md) (2,980 lines at `f2df388`), the runbook, the creator's guide, [`../invariants.md`](../invariants.md), [`../rehearsal.md`](../rehearsal.md), [`../measurement.md`](../measurement.md) and this page's neighbours (`README.md`, `architecture.md`, `how-its-made.md`, `limits.md`, `status.md`, `decisions.md`) were written by coding agents during the event.
- **What the team wrote itself:** the idea and the product choices ([`messages-originaux-JB.md`](messages-originaux-JB.md)), the decisions marked JB in [`../decisions.md`](../decisions.md) (those marked "lead agent" were taken by the lead coding agent, some under JB's standing instruction to keep going at full speed), the answers to the agents' "decisions to check", and, soon, the accounts and the testnet run. Merges are made locally by the lead coding agent under a team member's git identity, not typed by the team.

## What AI proposed, and what we kept

Before the event, Claude (in Claude Code):
- **did the research**: ETHGlobal's rules, past winners, Hedera's capabilities, with sources;
- **listed ideas of its own**: JB turned down its top pick, a "sealed exam", as a rare use case (November 28, 15:49);
- **ran simulated judging** to compare candidate ideas with past winners; JB made the choice;
- **wrote the plans and the specs**, from JB's requirements (December 1, 18:10) and his build decision (December 1, 19:23);
- **proposed name candidates, public repositories for our measurement, and openly licensed clips**; the team chooses;
- **on December 2, after JB's request (19:36)**, studied the standards for online agents (ERC-8004 and others), the kinds of online agents people use, what Hedera testnet allows, and how a panel can sit next to the chat in Claude Code. The team chose what to build.

## Where the idea comes from

- **The idea is JB's**: a private-inference home for coding agents (November 28, 15:43), extended to installable sealed skills, a community store, and autonomous agents that pay and act without his laptop (November 29, 14:08; December 1, 18:10).
- **The panel is JB's too** (December 2, 19:36): start online agents easily from one's installed Claude, see them all next to the chat, and manage them simply. His message also asks the AI which standards, agent types and services to look at; what the AI did next is written just above.
- **His original messages**, word for word, with date and time (November 28 to December 2, 2026), are in [`messages-originaux-JB.md`](messages-originaux-JB.md). They are in French, as dictated.

## Where our agent templates come from

From the December 2 study, the team kept the templates that **Hedera itself suggests on its prize page**, plus one guardrail:

| Our template | Where the idea comes from |
|---|---|
| Smart DCA+ | Hedera's idea list, Smartest DeFi Agent: "*Smart DCA. A recurring buy that sizes each purchase based on price and volatility.*" |
| Threshold order | Hedera's idea list: "*Order manager. Places, moves and cancels limit orders on SaucerSwap as conditions change.*" |
| Green light for large amounts | Hedera's idea list: "*Treasury agent. Proposes moves for a multisig to approve, then executes them once signed.*", and the bonus "*human approval for large moves*" |
| Data seller ("Hedera DeFi snapshot") | Hedera's idea list, Most Profitable Agent: "*Service agent. Sells inference, research or data behind x402 and pays its own model costs from the earnings.*" |
| Sentinel | not on the list: it answers the bonus "*Guardrails like spending limits or human approval for large moves*" |

Only the templates that actually run are listed in the README.
