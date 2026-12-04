# Brief of lane `recipes2` (branch feat/threshold-order)

## Folders you own
`enclave/fleet-host/recipes/` and the fleet host files a new recipe needs, `packages/cli/src/mcp/fleet/` (the plan and rules for the new template, and the soft limit), `packages/claude-plugin/` (only to list the new template and show an approval), `docs/contracts/fleet-tools.md`, `fleet-host-api.md` and `hcs-messages.md` (only for what you add), `packages/sdk` (only the optional `ordersTopic` of the born message), and your journal `docs/ai/journal/2026-12-04-recipes2.md`.

## What to build
Spec S6 § 2 quater (the threshold order, P2) and § 2 quinquies (the green light, P1-P2), with § 3 (guardrails), § 4 (the panel and the MCP tools) and § 6 (tests); spec S7 for the panel. Read `docs/ai/journal/2026-12-03-fleet.md` and `docs/ai/journal/2026-12-04-contracts-integrate.md` first: the vault now takes swaps only on allowed routes with a non-zero minimum output, and large swaps go through `requestLargeSwap` and the owner's `approve`.

1. **The threshold order** recipe (`threshold-order`): "*Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday.*" Every 5 minutes: read both oracles (the same readers and guards as Smart DCA+: age, gap between them); if the relative threshold is crossed AND the oracles agree, one swap through the vault on the same path as the DCA (allowed route, minimum output from the quoter with the slippage bound); then the order closes (one execution only); an HCS line only when something changes. No AI, so no x402 purchase. Guards: the order's maximum amount, its end date, a maximum slippage, a single execution. The threshold is relative to the price at launch (recorded in the birth/rules).
2. **The plan from a sentence** (`fleet_plan`): it must recognize the threshold order and produce its draft (rules with the order's amount, threshold, end date; the same I15 dialog at launch).
3. **The green light** ("*Above 1 USDC, ask me first.*"): `fleet_plan` accepts a soft limit for Smart DCA+ (and the threshold order), written into the rules (`softLimitOf`), and refuses a soft limit at or above the per-operation maximum (it would never trigger: say so). The fleet host already sends a swap above the soft limit as `requestLargeSwap`; check the whole path end to end with the fakes: request → panel row "Approve?" → `fleet_approve` (I15 dialog showing route and minimum output) → the host executes the approved swap once, within the window, or the request expires.
4. **The panel and the site** list the new template (the panel's templates and the `GET /api/templates` contract: if the API needs a change, write it under "Requests to the lead"; do not edit `services/api`).

5. **Requests from the merged lanes** (do them):
   - add an optional `ordersTopic` to the sdk's `BornMessageSchema` and have the fleet host write it in every born message (the indexer already reads it raw and currently guesses the Sentinel's orders topic);
   - the panel (`packages/claude-plugin`): read the new optional `action` and `swap` fields of approval rows (sdk `ApprovalRow`) and show "one swap of X on route R, at least Y out" with the approve action;
   - the fleet host now refuses at launch an `aiModel` other than its own, and `aiModel: null` means no AI: make sure `fleet_plan` drafts match that.
   You may edit `packages/sdk` for the `BornMessageSchema` field only (backward compatible, with its docs in `docs/contracts/hcs-messages.md`).

Tests (offline): threshold crossed with agreeing oracles → one swap, then closed; crossed with disagreeing or stale oracles → nothing, with the reason; never twice; ends at its date; the plan from the sentence; a soft limit at or above maxPerOp is refused; the green-light path end to end with fakes.

## Security focus (for the review)
One execution only, even across restarts and concurrent turns; no swap outside the vault, its routes and its minimum output; I15 on launch and approval; the approval binds the exact route and minimum output the agent asked for; the Sentinel's pause still wins.
