# Brief of lane `panel2` (branch test/panel-new-features)

## Folders you own
`packages/claude-plugin/` (the mod, its unit tests in `unit/` and its engine tests in `tests/`), and your journal `docs/ai/journal/2026-12-04-panel2.md`.

## What to do
The panel module (spec S7) was merged in PR #7 with 36 engine tests (`tests/*.tsx`, run by the coding assistant's own engine with `claude plugin test`) and unit tests. Since then the product gained features the panel shows, but no engine test covers them: the swap approval row ("Approve? one swap of X: tokenIn -> tokenOut on SaucerSwap V2, at least Y out", PR #28), the threshold order template and its states (PR #28), a final stop shown as Stopped (PR #30), the data seller (PR #31), the host's AI model in drafts (PR #30). Read `docs/contracts/fleet-api.md`, `docs/contracts/fleet-tools.md`, the journals `2026-12-04-recipes2.md` and `2026-12-04-polish1.md`, and the panel's README.

1. **Engine tests** for each new feature the panel shows: the swap approval row and its Approve action (calls `fleet_approve` with the right id, through the I15 dialog), a row whose route is not read yet, the threshold order row in each state it can have (watching, filled once and closed, ended), a Stopped agent from a final stop, the templates list with the threshold order (and the green light only as the API lists it); safety: nothing drawn looks like a key, every link is HashScan testnet without `@`, on every surface (terminal, desktop, VS Code, mobile).
2. Fix any display bug these tests find, in the panel only.
3. Run them for real: the coding assistant binary is at `~/.vscode/extensions/anthropic.claude-code-2.1.335-darwin-arm64/resources/native-binary/claude` (the `claude` in PATH is broken): `CLAUDE_BIN=<that path> pnpm --filter @am/claude-plugin test:mod` and `... validate`. Never install or enable the plugin, never write under `~/.claude`.

Definition of done: engine tests and unit tests green, validate passes, journal written, few grouped commits, worktree clean.

## Security focus (for the review)
The panel signs nothing and reads no key; every spend still goes through the MCP's I15 dialog; on-chain strings rendered as text; links built only from validated ids.
