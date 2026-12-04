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
   - the lead coding agent merges the pull request into `main` locally, under a team member's git identity, once CI is green (commit authors are team members only: [`../decisions.md`](../decisions.md), December 3, 18:24).
3. **Logs:** one file per agent run in [`journal/`](journal/), named `<date>-<agent>.md`. Each log says what the agent was asked, which files it wrote, its test results, the decisions it left to the team, and what blocked it. Logs never contain a key or a token.
4. **Prompts.** The instructions drafted before the event for overnight agents are in [`../specs/plans/TASKS.md`](../specs/plans/TASKS.md) § 3. The briefs actually given to the agents during the event are in [`prompts/`](prompts/README.md): the shared rules file every agent read first, one brief per lane, and the workflow scripts that sent each brief to a builder, a reviewer and a fixer (local paths replaced by placeholders). The first runs of December 3 (contracts, sdk, panel, CLI skeleton) were launched with one-off prompts that were not saved as files: the first line of their journals ("Asked: …") summarizes them.

## Which parts AI wrote

- **All the code in this repository was written by coding agents (Claude Code) from our specs.** We have not separated lines typed by hand from lines written by agents; until we do, read every line of code here as written by a coding agent. The team decides what to build, answers the decisions the agents list, and will run it on Hedera testnet. The lead coding agent dispatches the runs and merges them under a team member's identity.
- Commit authors are team members; no AI co-author line appears in the history (a git hook refuses one). That is why the record of what AI wrote lives here and in the journals, not in commit trailers.
- **Lines per package**, measured on December 4, 2026, about 04:00 Paris, at `1748872` (after PR #33), with `git ls-tree` and `wc -l`: source files are `.ts`, `.tsx`, `.sol`, `.mjs`, `.js`, `.sh`, `.css`, `.html`, and every file whose name contains `Dockerfile` (with its `.dockerignore`) or `Caddyfile`; generated ABIs and the lockfile excluded; "tests" are files under a `test/`, `tests/` or `unit/` folder, or named `*.test.*`. Blank lines and comments are counted.

  | Package | Source lines | Test lines | Written by (agent runs, from the journals' "Files written") |
  |---|---|---|---|
  | `contracts/` (Solidity and deploy scripts) | 2,719 | 3,515 | contracts, contracts-fix, contracts-integrate |
  | `enclave/kit` | 3,292 | 1,094 | enclave, skillse2e |
  | `enclave/gateway` | 874 | 498 | enclave |
  | `enclave/deploy` | 1,655 | 797 | enclave, dataseller, skillse2e, polish1 |
  | `enclave/fleet-host` | 4,550 | 3,700 | fleet, integration, recipes2, polish1 |
  | `enclave/skill-base` | 2,831 | 1,998 | skillbase, skillse2e |
  | `enclave/data-seller` | 1,372 | 1,001 | dataseller |
  | `packages/sdk` | 4,524 | 3,545 | sdk (with small additions by enclave, services, skillbase, indexer2, recipes2) |
  | `packages/cli` | 6,888 | 3,616 | skeleton (PR #10), local, fleet (`src/mcp/fleet/`), integration, recipes2, skillse2e, polish1 |
  | `packages/claude-plugin` | 2,776 | 1,972 | panel, recipes2 |
  | `services/api` | 4,739 | 2,684 | site, contracts-integrate, indexer2, polish1 |
  | `services/verifier` | 2,554 | 1,300 | services, skillse2e, polish1 |
  | `services/attacker` | 746 | 953 | trapped |
  | `services/demo-runner` | 688 | 338 | services |
  | `services/faucet` | 542 | 207 | services |
  | `services/well-known` | 391 | 162 | services |
  | `skills/video-cut` | 2,489 | 1,588 | videocut, skillbase, polish1 |
  | `skills/trapped-demo` | 701 | 1,029 | trapped, skillbase, polish1 |
  | `web/` | 3,758 | 847 | site, contracts-integrate, indexer2, polish1 |
  | `ops/` | 2,257 | 989 | testnet, polish1 |
  | `demo/measurement` | 2,056 | 857 | measure |
  | **Total** | **52,402** | **32,690** | |

  The repository setup (guards, hooks, CI, monorepo skeleton) was written by the lead coding agent that coordinates the lanes ([`journal/2026-12-03-lead-agent.md`](journal/2026-12-03-lead-agent.md)). The small PRs that carry the agents' requests or repair CI (#10, #16, #21, #25, #29, #32) have no journal of their own; their commit messages say what they change.
- **Documents:** the specs (4,149 lines, pre-event) were drafted with Claude Code from the team's decisions; the formats between pieces in [`../contracts/`](../contracts/README.md) (2,492 lines), the runbook and this page's neighbours (`README.md`, `architecture.md`, `how-its-made.md`, `limits.md`, `status.md`) were written by coding agents during the event.
- **What the team wrote itself:** the idea and the product choices ([`messages-originaux-JB.md`](messages-originaux-JB.md)), the decisions marked JB in [`../decisions.md`](../decisions.md) (the two marked "lead agent" were taken by the lead coding agent), the answers to the agents' "decisions to check", and, soon, the accounts and the testnet run. Merges are made locally by the lead coding agent under a team member's git identity, not typed by the team.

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
