# Brief of lane `polish8` (branch fix/polish-8)

## Folders you own
`packages/sdk/src/` (a new shared module and its tests), `packages/cli/src/mcp/` (the look-alike import and the fleet tools' token display), `web/src/lib/` (the look-alike import), `packages/claude-plugin/` (the token display in the pane, with its engine tests), and your journal `docs/ai/journal/2026-12-04-polish8.md`. Another lane runs the final regression on a local Hedera network (`ops/rehearsal`): merge main often, keep changes small.

## What to do
Requests left by the local hardening (journal `2026-12-04-hardlocal.md`):
1. **One look-alike rule**: move `lookAlike.ts` (today one copy in `packages/cli/src/mcp/` and one in `web/src/lib/`, kept equal by `web/test/redteamLookAlike.test.tsx`) into `packages/sdk` and import it from both; keep every case of the existing tests.
2. **Unknown tokens show their id everywhere**: the site does it since PR 73 (`web/src/lib/tokens.ts`); the MCP fleet tools (`fleet_status`, `fleet_logs`, the plan and confirmation texts where a token symbol from the network is shown) and the panel's pane still show an unknown token's symbol alone. Put the known-token table and the `tokenUnit` rule in the sdk, use it in the three places, with tests; run the panel's engine tests (`CLAUDE_BIN=~/.vscode/extensions/anthropic.claude-code-2.1.335-darwin-arm64/resources/native-binary/claude pnpm --filter @am/claude-plugin test:mod`; never install the plugin, never write under `~/.claude`).

Tests for each behavior; root typecheck and tests green; few grouped commits; worktree clean.

## Security focus (for the review)
No token the product does not know is ever shown with a known token's name alone; the look-alike rule is the same everywhere it runs.
