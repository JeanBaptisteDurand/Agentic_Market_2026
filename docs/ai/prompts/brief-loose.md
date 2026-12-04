# Brief of lane `loose` (branch fix/loose-ends)

## Folders you own
`packages/sdk/` (the small schema additions below, backward compatible, with their docs), `packages/cli/src/mcp/fleet/` (plan and top-up), `packages/claude-plugin/` (drawing the new links and the data seller's template), `enclave/fleet-host/` (the born reference), `enclave/data-seller/` (publishing its public URL), `services/api/` and `services/well-known/` (reading the URL and the reference), and your journal `docs/ai/journal/2026-12-04-loose.md`. Another agent runs a local network rehearsal and may fix bugs in the kit, the fleet host, ops or the contracts; another polishes `web/`: merge main often and keep changes small.

## What to do
Small loose ends left by the merged lanes (journals `2026-12-04-indexer3.md`, `2026-12-04-panel2.md`, `2026-12-04-recipes2.md`, `2026-12-04-dataseller.md`):
1. **`fleet_topup`'s links in the panel**: add `vault` (nullable HashScan link) and `links` (up to 4 HashScan links) to the sdk's `FleetTopupOutputSchema`, fill them in the tool (the allowance transactions and the HBAR transfer), and have the panel draw them through its safe-link rule (engine tests with the coding assistant binary at `~/.vscode/extensions/anthropic.claude-code-2.1.335-darwin-arm64/resources/native-binary/claude`: `CLAUDE_BIN=<it> pnpm --filter @am/claude-plugin test:mod`; never install the plugin, never write under `~/.claude`).
2. **The data seller's template**: it is a machine, not an agent `fleet_plan` can launch. `fleet_plan` answers its sentence with a clear `not-supported` that points to its page, and the panel shows that template without "Use this example" (a "See it" link to the site page instead).
3. **The data seller's public URL** (discovery): the machine publishes its public URL (its `PUBLIC_URL`) in its ERC-8004 registration file and in its machine proof message on the `machines` topic; the indexer reads it from there (validated https URL, never followed); the site's `/data-seller` page shows how to buy a snapshot (the URL and an example x402 call); `services/well-known` includes it in the discovery files.
4. **A typed reference for the threshold order**: an optional `reference: { price, triggerPrice }` in the sdk's born message, written by the fleet host at activation, read by the indexer and shown on the agent page (today it is only in the born text).

Tests for each; root typecheck and tests green; few grouped commits; worktree clean.

## Security focus (for the review)
Links only HashScan testnet without `@`, built from validated ids; the published URL validated as https and never fetched by the indexer; schema changes backward compatible; the panel still signs nothing.
