# Brief of lane `sizeprice` (branch fix/price-by-size)

## Folders you own
`enclave/gateway/`, `packages/cli/src/bridge/` (and the credit and payment files it uses in `packages/cli/src/`), `packages/sdk/` (only a shared pricing helper if both ends need it), `docs/contracts/enclave-api.md`, and your journal `docs/ai/journal/2026-12-04-sizeprice.md`. Another agent edits the CLI's skill tools and the SKILL.md generator in parallel: do not touch those.

## What to do
Since PR #36, the bridge's AI routes and the gateway take requests up to 12 MB at a per-call price (0.015 USDC with DeepSeek V4.1 Flash, 0.05 with GLM-5.3). A call that fills the whole context window costs the gateway about 0.30 $ (Flash) or 1.40 $ (GLM-5.3) at its provider: anyone could drain our provider balance during judging (read `docs/ai/journal/2026-12-04-polish2.md`, the "cost" finding, and `docs/contracts/enclave-api.md`, "Request size"). The team's default decision: **price by size**.

1. **The price of a call** = the model's base price for the first 1 MB of the outer sealed body, plus the same base price per started MB beyond (so 12 MB costs 12 times the base). The gateway knows the outer body size before any payment: compute the price from it, and answer the x402 `402` with that exact amount (and the bazaar extension as today).
2. **Credit packs**: a pack holds N "units"; a call consumes as many units as its size in started MB; a call larger than what remains is refused with a clear error (the bridge buys a new pack). Receipts and ledger lines record the units used and the amount.
3. **The bridge** computes the same price before sealing (shared helper in the sdk if needed), keeps the I11 caps (0.20 USDC per call, 1 USDC per day by default): a call whose size-price exceeds the per-call cap is refused before anything is signed, with a message that says how to raise the cap; I16 unchanged.
4. **A daily provider budget in the gateway** (setting, in its own currency estimate per call from the request size): past it, the gateway answers 503 with a reason, before forwarding anything; documented as a safety net next to the provider's own spend limit (a team task in the provider's dashboard).
5. Docs: `docs/contracts/enclave-api.md` (price table by size and model, units, the 503), and the data seller, fleet host and skill base callers still pay the base price for their small calls (check they stay under 1 MB).

Tests: a 0.5 MB call costs the base price; a 3.2 MB call costs 4 times the base, at the bridge and at the gateway; a pack's units are consumed by size; a 12 MB GLM-5.3 call (0.60 USDC) is refused by the bridge's 0.20 cap before signing; the gateway's daily provider budget answers 503 when spent; the small callers (fleet host AI decider, skill base plan purchase, data seller summary) still pay 0.015; root typecheck and tests green.

## Security focus (for the review)
The price cannot be lowered by the caller (size measured by the gateway on the actual body, not a declared header); no payment replay for a larger call; the per-call cap applies to the size-price; the provider budget cannot be bypassed by concurrent calls.
