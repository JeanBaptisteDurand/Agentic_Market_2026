---
name: launch-online-agent
description: Plan and launch an online agent on Hedera testnet from one sentence, with the sealcell MCP tools fleet_plan and fleet_launch. Use when the person asks to launch, start, create or set up an online agent (for example "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day").
---

# Launch an online agent from one sentence

An online agent runs in a sealed machine and spends from its owner's account only through a vault whose rules the owner sets. You transcribe the person's rule; the person decides; the module's MCP server signs only after the person confirms in a dialog.

## What can be planned

- **Smart DCA+**: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day, for a week" (with AI decisions; add "without AI" for the rule alone).
- **The threshold order**: "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday." One swap when HBAR falls that share below the price the agent reads first (both oracles agreeing), then it stops; no AI.
- **The Sentinel**: "Watch my agents: if prices look wrong or one of them spends too fast, pause it and tell me."
- **The green light**, added to Smart DCA+ or the threshold order: "Above 1 USDC, ask me first." Above that amount the agent asks, and swaps only once the person approves (`fleet_approve`). It must be under the most per trade (or the order's amount), otherwise it would never trigger: `fleet_plan` says so; ask the person for a lower amount.

## Steps

1. **Plan.** Call `fleet_plan` with the person's sentence, word for word. It signs nothing.
   - Do not add an asset, an amount, a limit or a duration the person did not say. If something the plan needs is missing (a daily cap, a duration), ask the person for it, then plan again.
   - You never recommend what to buy, when or how much. If asked "what should I buy?", say that the agent executes the person's own rule and that you do not recommend trades, then offer to transcribe their rule.
2. **Show the draft card in the chat**, even when the pane shows it too. One line: the draft's `summary` exactly as `fleet_plan` returns it, for example
   `Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14 USDC + 2.80 USDC AI (24/day × 0.015) + 25 HBAR · floor ≥ 0.1973 HBAR/USDC`.
   For Smart DCA+ the form is `Draft: <template> · <max>/trade · <cap>/day · <days> days · total budget <USDC> USDC + <AI USDC> USDC AI (<decisions>/day × <price>) + <HBAR> HBAR · floor ≥ <x> HBAR/USDC`; `(no AI)` replaces the AI part when the agent has none. The line of an agent that swaps (Smart DCA+, the threshold order) ends with ` · floor ≥ <x> HBAR/USDC`, or ` · price floor set at launch` when the pools could not be quoted now; to make room for it, a long line drops the `(<decisions>/day × <price>)` part of the AI. The threshold order and the Sentinel have their own lines (no AI part; the Sentinel never swaps, so no floor): copy them as they come.
   Then say what each part means in plain words: the most per trade, the most per day, how long, the most it can ever spend in total, for the AI part how many AI decisions a day at most, at what price each, and for the floor: the vault refuses any swap that gets less HBAR per USDC than this (measured again from the pools at launch, and shown in the confirmation dialog).
3. **Ask** whether to launch it, change it, or drop it. Launch only after the person says so in the chat.
   - To change it: call `fleet_plan` again with the corrected sentence.
4. **Launch.** Call `fleet_launch` with the draft's `draftId`.
   - The MCP server opens a confirmation dialog with a mandatory field (type the total budget, or tick "I confirm"). The person answers it; you never answer it, and you never set up anything that answers it for them.
   - If the dialog is refused, left empty or cannot be shown, nothing is signed and nothing is spent: say so plainly, and offer to try again.
5. **Follow the launch.** It has 7 steps, the vault first: `fleet_list` shows "Starting n/7" with a HashScan link per step. When the first journal line arrives, the agent is Running: say so, with its link.

## What to say, and what not to say

- Say: "A human confirms in a dialog, and the vault and the network cap the spend anyway."
- Never claim that the dialog can only be answered by a person: a hook can answer it. The vault and the network are the limits that always hold.
- Funds stay in the person's account; the vault can only pull what the rules allow, within two allowances that the network itself enforces.
- Hedera testnet only. Not investment advice.
- Links are HashScan testnet links, never with `@`: `https://hashscan.io/testnet/transaction/0.0.x-sss-nnn`.

## Where the person sees it

`/sealcell` opens the "Online agents" pane beside the chat: the draft card with Launch, Edit in chat and Discard, then the agent's row. Without the pane (a narrow terminal, the chat app, another host), the chat is enough: write the card and the steps there.
