# How we use AI

ETHGlobal asks every team to say which AI tools it uses, how, and which parts of the project AI wrote, and, for spec-driven work, to publish the specs, prompts and working documents. This file is kept up to date during the event. The final shares are measured at submission.

## Tools

- **Claude Code**, on the team members' own accounts: research and planning before the event; coding agents during the event.
- **OpenCode** (1.19.6 and 2.4.4) and **Claude Code** (2.1.335 and 2.1.336) as user-side clients of our private inference: run for real through the bridge on the local Hedera network, in temporary folders ([`../rehearsal.md`](../rehearsal.md) § 6); on testnet on December 5, OpenCode installed by the one-line installer, and Claude Code 2.1.337 in print mode ([`../status.md`](../status.md), item 6 of "What is still open"). The model provider half of test S4, RedPill, passed on testnet on December 5 ([`../spikes.md`](../spikes.md)).

## Method: spec-driven

1. **Before the event**, we wrote plain-text specs and plans (in French) with Claude Code, from the team's decisions. They are in [`../specs/`](../specs/README.md), dated December 1 and 2, 2026, and contain no code. Everything written before the start is declared in [`../prior-work.md`](../prior-work.md).
2. **During the event**, each piece is built by coding agents from its spec (the full method, with the review counts: [`../how-its-made.md`](../how-its-made.md)):
   - a builder agent works on its own branch, in its own git worktree;
   - an independent reviewer agent checks the branch against the spec and the invariants and tries to break it;
   - a fix run applies the findings, one test per finding, and records them in the journal's "Review" section;
   - the lead coding agent merges the pull request into `main` locally, under a team member's git identity, once CI is green (commit authors are team members only: [`../decisions.md`](../decisions.md), December 3, 18:24); since December 4, about 02:20, each branch is squashed into one commit first, at JB's request for fewer commits;
   - from December 4, testing lanes (an invariant audit, runs on a local Hedera network, the real clients, the runbook typed literally, contract fuzzing, property tests, a browser check of the site, a fresh clone, two red teams, load tests, a judge's walkthrough of the README) look for what the builders missed, and fix lanes close what they find ([`../how-its-made.md`](../how-its-made.md#how-we-tested-it-and-what-each-method-found));
   - **the red team** ran as one workflow of eight attackers **one after the other** on one branch, each with one goal across components and each finding proved by a test that fails first, then one reviewer who also attacked the fixes, then the lead attacker who fixed what the reviewer found ([`prompts/wf-redteam.js.txt`](prompts/wf-redteam.js.txt)): sequential, so that each attacker builds on the previous fixes and only one agent writes to the branch at a time; a second red team ran the same workflow on six goals over the code added since ([`prompts/wf-redteam2.js.txt`](prompts/wf-redteam2.js.txt), [`../security-review-2.md`](../security-review-2.md));
   - **after a merge**, when another lane's branch was merged in and broke this lane's tests, the lane's own builder was resumed with the failing tests and fixed them in its branch before review (the fleet hardening after the load tests: [`journal/2026-12-04-hardfleet.md`](journal/2026-12-04-hardfleet.md), last section; that step was a one-off prompt, not a saved file).
3. **Logs:** one file per agent run in [`journal/`](journal/), named `<date>-<agent>.md`. Each log says what the agent was asked, which files it wrote, its test results, the decisions it left to the team, and what blocked it. Logs never contain a key or a token.
4. **Prompts.** The instructions drafted before the event for overnight agents are in [`../specs/plans/TASKS.md`](../specs/plans/TASKS.md) § 3. The briefs actually given to the agents during the event are in [`prompts/`](prompts/README.md): the shared rules file every agent read first, one brief per lane (58 briefs, from the first waves to the two red teams, the load tests, the hardening lanes, the judge walkthrough and the documents pass of PR #81; briefs of later lanes, such as `brief-mutation.md`, which the mutation journal names, are not in the folder), and the workflow scripts that sent each brief to a builder, a reviewer and a fixer, plus `review-fix-workflow.js.txt`, which reviews code already merged and fixes it on a branch, and `wf-redteam.js.txt` and `wf-redteam2.js.txt`, the two red teams' sequential workflows (local paths replaced by placeholders). The first runs of December 3 (contracts, sdk, panel, CLI skeleton) were launched with one-off prompts that were not saved as files: the first line of their journals ("Asked: …") summarizes them.

## Which parts AI wrote

- **All the code in this repository was written by coding agents (Claude Code) from our specs, except Florent's commits in `front/`.** We have not separated lines typed by hand from lines written by agents; until we do, read every line of code here as written by a coding agent. The team decides what to build and answers the decisions the agents list. The lead coding agent dispatches the runs, merges them under a team member's identity, and ran the testnet runbook with the team's accounts on December 4 and 5.
- **`front/` started as Florent's:** the landing and the Market page (now the Chat) come from his branch, merged with his commits under his name (63 in PR #93, one more in PR #96: Sealy's console scene); how he wrote them is his to state here. A coding agent then wired them to the live data, renamed the product and made them pass the site's policy (PR #95, [`journal/2026-12-05-front.md`](journal/2026-12-05-front.md)), and reworded the hero line, one of Sealy's steps and the Market's demo hint for route C (PR #97, [`journal/2026-12-05-docs-final.md`](journal/2026-12-05-docs-final.md)). From the evening of December 5, coding agents added the rest of `front/` in his style: the name Sealy (PR #98), the hosted installer `front/public/install.sh` (PRs #100 and #104), the Proofs page and its eight tabs (`front/src/pages/proofs/`, PRs #101 to #103 and #113), the Market's chat and its working folder (`front/src/ai/`, PRs #106 and #110), the guided tour and the Technology page (PR #107), the landing's three argument chapters and the Technology page's blocks on our Hedera agents and the tokenomics (PR #112); the Publish page and its read-only wallet (PRs #115 and #116, its review fixes in PR #125); on top of Florent's last landing (PR #118, merged under his name), the hero and the link preview on the private AI in the coding assistants (PR #118, commit `368d0b8`); the installer's question, terminal, art and OpenCode install (PRs #119, #120, #122 and #123); the Chat page, which the Market became, with skills switched on in it and the visitor's agents controlled from it (`front/src/ai/`, `front/src/pages/Market.tsx`, PR #121). Outside `front/`, PR #124 starts OpenCode 2.x on the sealed model (`packages/cli`). Each has its journal in [`journal/`](journal/), except PRs #98, #100, #113, #116, #118 to #120 and #122 to #124, whose commit messages say what they change. `git log -- front/` tells which commits are his.
- Commit authors are team members; no AI co-author line appears in the history (a git hook refuses one). That is why the record of what AI wrote lives here and in the journals, not in commit trailers.
- **Lines per package**, measured on December 4, 2026, about 22:40 Paris, at `272d746` (after PR #84), with `git ls-tree` and `wc -l`: source files are `.ts`, `.tsx`, `.sol`, `.mjs`, `.js`, `.sh`, `.css`, `.html`, and every file whose name contains `Dockerfile` or `Caddyfile`; generated ABIs and the lockfile excluded; "tests" are files under a `test/`, `tests/` or `unit/` folder, or named `*.test.*` (so `ops/load`'s opt-in `*.load.ts` files count as source). Blank lines and comments are counted. The same script gives 71,020 source and 57,248 test lines at `5b6ce65` (PR #80), the previous table, 70,019 and 54,723 at `7fbc988` (PR #75), and 62,490 and 46,576 at `f2df388` (PR #60).

  | Package | Source lines | Test lines | Written by (agent runs, from the journals' "Files written" and the PRs that touched it) |
  |---|---|---|---|
  | `contracts/` (Solidity and deploy scripts) | 3,091 | 7,197 | contracts, contracts-fix, contracts-integrate, invariants, rehearsal, fuzzsol, retire, flaky, rehearsal3, redteam, polish5, hardfleet, redteam2, mutation |
  | `enclave/kit` | 4,729 | 3,917 | enclave, skillse2e, rehearsal, polish3, fuzzts, demofix, polish4, redteam, polish5, hardpay, flaky2, docs3, redteam2, polish9, hard3, mutation, chaos |
  | `enclave/gateway` | 1,305 | 1,626 | enclave, polish2, sizeprice, invariants, gaps, polish3, redteam, hardpay, polish6, flaky2, mutation |
  | `enclave/deploy` | 2,025 | 1,827 | enclave, dataseller, skillse2e, polish1, invariants, gaps, fresh, rehearsal, polish3, fuzzts, filterfix, polish4, rehearsal3, redteam, polish5, load, polish6, mutation |
  | `enclave/fleet-host` | 5,212 | 5,245 | fleet, integration, recipes2, polish1, gaps, loose, rehearsal, polish3, rehearsal2, rehearsal3, redteam, load, hardfleet, polish6, redteam2, hard3, mutation, chaos |
  | `enclave/skill-base` | 3,571 | 3,783 | skillbase, skillse2e, gaps, fresh, demofix, polish4, flaky, redteam, polish5, hardpay, rehearsal4, redteam2, polish9, hard3, mutation |
  | `enclave/data-seller` | 1,463 | 1,236 | dataseller, polish2, invariants, gaps, loose, polish3, polish5, polish6 |
  | `packages/sdk` | 5,456 | 5,724 | sdk (with additions by enclave, services, skillbase, indexer2, recipes2, polish2, i4names, sizeprice, loose, polish3), fuzzts, filterfix, polish4, redteam, polish8, docs3, redteam2, mutation |
  | `packages/cli` | 9,045 | 8,511 | skeleton (PR #10), local, fleet (`src/mcp/fleet/`), integration, recipes2, skillse2e, polish1, polish2, i4names, aliases, sizeprice, invariants, gaps, indexer3, loose, polish3, fuzzts, rehearsal2, demofix, polish4, rehearsal3, redteam, polish5, load, hardfleet, hardpay, polish7, hardlocal, polish8, redteam2, hard3, mutation |
  | `packages/claude-plugin` | 3,104 | 3,116 | panel, recipes2, panel2, loose, polish4, redteam, polish6, polish8 |
  | `services/api` | 5,572 | 4,172 | site, contracts-integrate, indexer2, polish1, indexer3, loose, polish4, redteam, load, hardpay, polish7, docs3, redteam2, mutation |
  | `services/verifier` | 2,606 | 1,444 | services, skillse2e, polish1, i4names, aliases, fresh, polish3, rehearsal3, mutation |
  | `services/attacker` | 746 | 953 | trapped |
  | `services/demo-runner` | 694 | 356 | services, gaps, rehearsal3 |
  | `services/faucet` | 644 | 367 | services, redteam, load, redteam2 |
  | `services/well-known` | 446 | 211 | services, loose |
  | `skills/video-cut` | 2,495 | 1,588 | videocut, skillbase, polish1, polish5 |
  | `skills/trapped-demo` | 701 | 1,029 | trapped, skillbase, polish1, polish5 |
  | `skills/_template` | 357 | 720 | creator, i4names, aliases, polish5 |
  | `web/` | 4,938 | 1,938 | site, contracts-integrate, indexer2, polish1, polish2, indexer3, fresh, siteqa, polish4, rehearsal3, redteam, polish5, polish7, hardlocal, polish8, docs3, polish9 |
  | `ops/` (with `ops/rehearsal/` and `ops/mutation/`, without `ops/load`) | 11,614 | 3,837 | testnet, polish1, i4names, fresh, rehearsal, hol, rehearsal2, clients, flaky, rehearsal3, redteam, polish6, hardlocal, rehearsal4, mutation, chaos |
  | `ops/load` | 1,834 | 35 | load, hardfleet, polish6, hardlocal, rehearsal4 |
  | `demo/measurement` | 2,056 | 897 | measure, polish2, fresh, hardlocal, redteam2 |
  | **Total** | **73,704** | **59,729** | |

  Since PR #80 (`5b6ce65`), the source grew by about 2,700 lines and the tests by about 2,500: the mutation runner and its mutant list (`ops/mutation/`) and its new tests in ten packages (PR #83), the chaos harness and its fault helpers (`ops/rehearsal/`), the settlement look-up in the kit and the swap of unknown outcome in the fleet host (PR #84), and the six limits closed after the second red team (PR #82). Between PR #75 (`7fbc988`) and PR #80, the source grew by about 1,000 lines and the tests by about 2,500: the second red team's fixes and tests (most in `services/api`, `packages/cli`, `enclave/skill-base` and `enclave/kit`), the last regression's harness (`ops`), the Docker control case. Between PR #60 (`f2df388`) and PR #80, the source grew by about 8,500 lines and the tests by about 10,700: the first red team's fixes and tests, the load harness (`ops/load`), the hardening lanes (the price floor and signed launches, the prepaid skill credit and the settlement audit, the bridge's token and the site's policy), then the second red team. Since the first measurement (at `1748872`, after PR #33: 52,402 source and 32,690 test lines), most of the growth went into tests. The repository setup (guards, hooks, CI, monorepo skeleton) was written by the lead coding agent that coordinates the lanes ([`journal/2026-12-03-lead-agent.md`](journal/2026-12-03-lead-agent.md)). The small PRs that carry the agents' requests, repair CI or touch the site (#10, #16, #21, #25, #29, #32, #38, #40, #42, #46, #53) have no journal of their own; their commit messages say what they change.
- **Documents:** the specs (4,149 lines, pre-event) were drafted with Claude Code from the team's decisions; the formats between pieces in [`../contracts/`](../contracts/README.md) (3,338 lines at `272d746`), the runbook, the creator's guide, [`../invariants.md`](../invariants.md), [`../rehearsal.md`](../rehearsal.md), [`../security-review.md`](../security-review.md), [`../security-review-2.md`](../security-review-2.md), [`../load.md`](../load.md), [`../chaos.md`](../chaos.md), [`../mutation.md`](../mutation.md), [`../measurement.md`](../measurement.md) and this page's neighbours (`README.md`, `architecture.md`, `how-its-made.md`, `limits.md`, `status.md`, `decisions.md`) were written by coding agents during the event.
- **What the team wrote itself:** the idea and the product choices ([`messages-originaux-JB.md`](messages-originaux-JB.md)), the decisions marked JB in [`../decisions.md`](../decisions.md) (those marked "lead agent" were taken by the lead coding agent, some under JB's standing instruction to keep going at full speed), the answers to the agents' "decisions to check", and JB's funded Hedera portal accounts, from which the testnet run started (the lead coding agent ran the runbook with them on December 4 and 5). Merges are made locally by the lead coding agent under a team member's git identity, not typed by the team.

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
| Threshold order | Inspired by Hedera's idea list: "*Order manager. Places, moves and cancels limit orders on SaucerSwap as conditions change.*" Ours is a conditional swap through the vault, executed once, not a SaucerSwap limit order (SaucerSwap's order API answered 404 on testnet: [`../spikes/S9.md`](../spikes/S9.md)) |
| Green light for large amounts | Hedera's idea list: "*Treasury agent. Proposes moves for a multisig to approve, then executes them once signed.*", and the bonus "*human approval for large moves*" |
| Data seller ("Hedera DeFi snapshot") | Hedera's idea list, Most Profitable Agent: "*Service agent. Sells inference, research or data behind x402 and pays its own model costs from the earnings.*" It is our entry for that prize (JB's decision, December 4, about 22:40; README, "Hedera prizes"); `video-cut` stays the sealed skill store's example |
| Sentinel | not on the list: it answers the bonus "*Guardrails like spending limits or human approval for large moves*" |

Only the templates that actually run are listed in the README.
