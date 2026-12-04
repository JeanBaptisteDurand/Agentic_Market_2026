# Brief of lane `indexer3` (branch feat/indexer-data-seller)

## Folders you own
`services/api/`, `web/`, `packages/cli/src/mcp/fleet/` (only `fleet_topup`'s output links), the docs lines of these (`docs/contracts/fleet-api.md`, `fleet-tools.md`), and your journal `docs/ai/journal/2026-12-04-indexer3.md`. Another agent edits `packages/cli/src/payments.ts`, `enclave/deploy`, `enclave/gateway` and `enclave/skill-base` (invariant gaps), and another runs a local network rehearsal: keep to your folders.

## What to do
Requests from the merged lanes (read the journals `2026-12-04-panel2.md`, `2026-12-04-polish2.md` (service-change), `2026-12-04-dataseller.md` (requests 2 and 6), `2026-12-04-recipes2.md`):
1. **The data seller in the indexer and the site**: read its machine's `ledger-<agent>` (revenue lines with the payer for I12, AI cost lines, the declared VM cost, and the new `service-change` lines with `event`, `previousAmount`, `reason`), show it on the site as a paid service with its books (sales, costs, the price history), and list it in `GET /api/templates` once it has sold once; fix its catalog sentence and price to the spec's ("sells a Hedera price snapshot to other agents for 0.02 USDC a call, and pays for its own AI").
2. **`service-change` ledger lines** in the ledger API and the site rows (event, previous price, reason code), never summed as money; update the `?kind=` error text.
3. **The threshold order's journal text**: use the host's own text ("Watching: buys 1.00 USDC of HBAR at … or under", "Order filled once: closed.") as the agent's `lastAction.text` where the API builds it.
4. **`fleet_topup`'s output**: add the HashScan links of the allowance transactions (and the HBAR transfer) so the panel can show them (the panel already draws links when present: check `packages/claude-plugin` reads them, without editing it; write a request if it does not).
5. Tests on recorded mirror-node shapes for each item; root typecheck and tests green.

## Security focus (for the review)
I12 honesty (the data seller's own top-ups and our accounts never count as external); every on-chain string rendered as text; ids validated before links; bounded mirror-node work.
