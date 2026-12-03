# How we use AI

ETHGlobal asks every team to say which AI tools it uses, how, and which parts of the project AI wrote, and, for spec-driven work, to publish the specs, prompts and working documents. This file is kept up to date during the event. The final shares are measured at submission.

## Tools

- **Claude Code**, on the team members' own accounts: research and planning before the event; coding agents during the event.
- **OpenCode**: used as a user-side client to test our private inference and MCP server.

## Method: spec-driven

1. **Before the event**, we wrote plain-text specs and plans (in French) with Claude Code, from the team's decisions. They are in [`../specs/`](../specs/README.md), dated December 1 and 2, 2026, and contain no code. Everything written before the start is declared in [`../prior-work.md`](../prior-work.md).
2. **During the event**, each piece is built by a coding agent from its spec:
   - the agent works on its own branch;
   - a team member reviews the pull request, runs the tests and merges it.
3. **Logs:** one file per agent run in [`journal/`](journal/), named `<date>-<agent>.md`. Each log says what the agent did, which files it wrote, and what blocked it. Logs never contain a key or a token.
4. **Prompts** for overnight runs are in [`../specs/plans/TASKS.md`](../specs/plans/TASKS.md) § 3; the prompts actually used are added to `prompts/` as they run.

## Which parts AI wrote

- **Most of the code in this repository is written by coding agents from our specs.** The team decides what to build, reviews it, tests it on Hedera testnet and fixes it.
- Commit authors are team members; no AI co-author line appears in the history. That is why the record of what AI wrote lives here, in the journal, rather than in commit trailers.
- Shares per package (measured at submission):

  | Package | Share written by AI | What the team wrote or rewrote |
  |---|---|---|
  | `contracts/` | to be measured | |
  | `enclave/` | to be measured | |
  | `packages/` | to be measured | |
  | `services/` | to be measured | |
  | `web/` | to be measured | |
  | `skills/` | to be measured | |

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
