# Brief of lane `polish4` (branch fix/polish-4)

## Folders you own
The files each item names, and your journal `docs/ai/journal/2026-12-04-polish4.md`. Another agent runs a real-clients rehearsal (it may touch `ops/rehearsal`, the bridge and `init`) and another rewrites the judges' docs (README, how-its-made, ai, limits, status, decisions, architecture): do not touch those; merge main often.

## What to do
Small requests left by the merged lanes (journals `2026-12-04-retire.md`, `2026-12-04-demofix.md`, `2026-12-04-filterfix.md`):
1. **Property scale** (the vitest configs of `packages/sdk`, `enclave/deploy`, `enclave/kit`, `packages/cli`): when `PROPERTY_SCALE` is set, the test timeout scales with it (for example 30 s times the scale), so `PROPERTY_SCALE=10 pnpm test` runs without a flag.
2. **`skill_rate` and a retired deployment** (`packages/cli/src/` skill tools and chain reads): when the `ReceiptVotes` in the deployments file answers "retired", read its `successor()` and vote there (once, after checking the successor names it as `previous`), or give a clear message; and the site (`web/`, only the skill page's votes line) may say a deployment was replaced (optional).
3. **The kept plan price on the ledger** (`packages/sdk/src/contracts/ledgerLine.ts`, `enclave/skill-base/src/`): allow an optional reason code (for example `plan-reserve`) on `usdc-cost` lines, backward compatible, and have the skill gate state the kept plan price on its split line; the indexer (`services/api`) shows it as text, never summed.
4. **The panel's launch skill text** (`packages/claude-plugin/skills/launch-online-agent/SKILL.md`): the AI total as fleet_plan now writes it (`+ X USDC AI (n/day × price)`), and the panel's fixtures if they show the old line.
5. **`.env.example`**: the comment on `PREVIOUS_RECEIPT_VOTES_ADDRESS` says the platform key must have deployed it (the deploy script retires it).

Tests for each behavior; root typecheck and tests green (the panel's engine tests with the coding assistant binary if you touch the panel: `CLAUDE_BIN=~/.vscode/extensions/anthropic.claude-code-2.1.335-darwin-arm64/resources/native-binary/claude pnpm --filter @am/claude-plugin test:mod`; never install the plugin, never write under `~/.claude`); few grouped commits; worktree clean.

## Security focus (for the review)
`skill_rate` never votes on a deployment the chain does not name as the successor; the reason code is a fixed code, never free text; no regression in I10, I4 or the I12 sums.
