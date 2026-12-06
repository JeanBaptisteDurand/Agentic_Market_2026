# 2026-12-04, coding agent "sizeprice" (price by size, daily provider budget)

- **Asked:** close the "cost" finding of [`2026-12-04-polish2.md`](2026-12-04-polish2.md) ("Still
  open" 1) with the team's default decision, **price by size**: the gateway and the bridge price a
  sealed AI call by its size, credit packs hold units, the bridge keeps the I11 caps on the size
  price, and the gateway gets a daily provider budget (spec [S2 § 2](../../specs/S2-enclaves.md),
  [S3 § 2](../../specs/S3-poste-local.md); [`docs/contracts/enclave-api.md`](../../contracts/enclave-api.md)).
- **Branch:** `fix/price-by-size`, from `main` at `ae31fd7`. Not pushed.

## Files written

- `packages/sdk`: `src/aiPricing.ts` (new: `AI_SIZE_UNIT_BYTES`, `SEALED_REQUEST_OVERHEAD_BYTES`,
  `AI_MAX_SIZE_UNITS`, `AI_PACK_UNITS`, `AI_UNIT_PRICES`, `aiUnitPrice`, `sealedBytesOf`,
  `aiSizeUnits`, `aiSizePrice`, `formatMegabytes`), `src/index.ts`; test `aiPricing.test.ts` (new).
- `enclave/gateway`: `src/models.ts` (prices from the sdk; `perCallPrice` → `unitPrice`,
  `packRequests` → `packUnits`), `src/gateway.ts` (the metered front door, `sealedSizeOf`, the
  size price, units from the price, the budget in `available()` and before forwarding,
  `/v1/models` `unitBytes`), `src/credits.ts` (units, `creditPayment`), `src/budget.ts` (new,
  `ProviderBudget`, `estimateCallMicroUsd`), `src/env.ts` (`PROVIDER_DAILY_BUDGET_USD`),
  `src/main.ts`, `src/index.ts`; tests `sizePrice.test.ts` (new, 13), `gateway.test.ts` (3 updated:
  receipt payment, units taken by 1.2 MB and 8 MB calls), `helpers.ts` (budget, chunked or
  declared-length bodies).
- `packages/cli`: `src/bridge/gateway.ts` (price before sealing, the cap, `takeCredit` /
  `giveBack`, `payPerCall`, `keepReceipt` with the amount check, `outerError` with the gateway's
  reason, serialized `credits.json` writes), `src/bridge/up.ts` (`perCallCap` from the config),
  `src/payments.ts` (`exactAmountSource`, for the refusal message only); tests
  `bridgeGateway.test.ts` (front door, distinct mock payments, + 5), `bridge.test.ts` (+ 2).
- `docs/contracts/enclave-api.md`: receipts (`credit:<pack id>-<units>u`, new signed example),
  503 list, `/v1/models`, `/v1/credits`, the AI routes, new sections "Price by size" (table by
  size and model, what a payer cannot do, the bridge, the small callers, what is left) and
  "Provider budget"; the old "The price stays per call … Open" paragraph is replaced.

## How it works

- **Unit** = 1 016 384 sealed bytes (1 MB + 16 KiB, the kit's old `MAX_SEALED_BYTES`): every call
  that fitted before 4/12 is one unit. 0.5 MB → 1, 3.2 MB → 4, 12 MB → 12 (0.18 USDC Flash, 0.60
  GLM-5.3).
- **Gateway, size measured, never declared:** the front door wraps the body in a counting
  `TransformStream` and runs the kit's app inside an `AsyncLocalStorage` holding the count; the
  kit reads the whole body before `price()`, so the count is the real outer size (a chunked body
  or a false `content-length` pays its real size: tested). Since the review the meter wraps the
  machine's app `fetch` itself (`meterSealedBodies`), so the app reached directly is metered too;
  with no count at all, the price fails closed at 12 units (finding 3).
- **No replay for a larger call:** x402 v2 matches the payment's `accepted` requirements by deep
  equality, amount included (`@x402/core` 2.33.0 `paymentRequirementsMatchAccepted`), so a payment
  for 0.015 gets `402` "does not match" on a 0.06 call; nothing forwarded; it stays usable for its
  own call (tested).
- **Units:** `prepaid(request, price)` derives the units from the price the machine computed
  (`price.amount / unitPrice`), never from the caller; taken synchronously after the last await, so
  two calls cannot spend the same last units (tested: two 6-unit calls on a 10-unit pack, one
  refused with `credit pack has 4 units left, this call needs 6 …`).
- **Budget:** estimate = min(bytes, 1 048 576) input tokens (one per sealed byte, an upper bound
  since the review) + 8 192 output tokens at the model's RedPill prices, rounded up; held
  synchronously before `callUpstream`, settled to the real cost from the usage (the estimate when
  the usage cannot be read), settled to the estimate when RedPill may have billed a failed call,
  released only when nothing was sent or RedPill refused without billing. `available()` refuses
  (outer 503, no `Retry-After`) once the real cost spent ≥ budget, on the AI routes and on
  `/v1/credits`; when only holds fill the day, the inner 503 has `Retry-After: 10`.
- **Bridge:** the least price (the inner request without credit headers) is checked against the
  per-call cap before the wallet is even loaded; then the exact size with the token and a 132-character
  proof placeholder is priced before the proof is signed; units are taken from the smallest pack
  that has enough (a new pack is bought otherwise, the old one kept); 11 or 12 units go to one x402
  payment with `exactAmount` = the size price (a gateway asking another amount is refused before
  signing: tested); each receipt's amount must equal the size price (else a receipt problem).

## Tests run

- `packages/sdk`: 40 files, 339 passed, 6 skipped (live) — incl. `aiPricing` (4) and `docsExamples` (56).
- `enclave/gateway`: 4 files, 37 passed (`sizePrice.test.ts` 13 new).
- `packages/cli`: 20 files, 193 passed (`bridgeGateway.test.ts` 7, `bridge.test.ts` 26).
- Root `pnpm typecheck`: green. Root `pnpm -r --no-bail test`: every package green (claude-plugin 52,
  sdk 339, attacker 82, faucet 11, api 131, kit 58, video-cut 106, deploy 48, gateway 37,
  trapped-demo 130, demo-runner 20, cli 193, skill-base 81, measurement 37, fleet-host 147,
  verifier 79, web 44, well-known 6, data-seller 47, ops 62, _template 51).
- One flake seen once: `services/demo-runner` "the cap stops spending at 2 USDC in total, across
  restarts" timed out at 5 s during the first full parallel run; green alone and in the next full
  run (it does not use the bridge's gateway client).
- Small callers' bodies, measured with their own builders (COMPUTED, 4/12): the fleet host's AI
  decision 842 bytes, the data seller's summary 1 046 bytes, video-cut's plan at its largest
  (5 clips × 180 s, 30 scenes, 300-character request) 7 212 bytes: one unit each, 0.015 USDC.
  All three pin 15 000 and refuse any other amount before signing.

Libraries: none added. Used: `node:async_hooks` `AsyncLocalStorage` (Node 22), web streams
`TransformStream`, `@x402/core` 2.33.0 (read, for the matching rule).

## Decisions to check

1. **The unit is 1 MB + 16 KiB of sealed body** (not exactly 1 MB): every call that fitted the old
   limit costs one unit, a 12 MB body costs 12 (with an exact 1 MB unit, a 12 MB body plus its
   wrapping would cost 13).
2. **Receipt `payment` for a pack is `credit:<pack id>-<units>u`** (inside the sdk's `PaymentSchema`
   regex, no sdk change); `amount` = units × unit price, so the ledger line carries the amount.
   Nothing in the repo parsed `credit:<id>` (checked). `docs/contracts/receipts.md` still says
   `credit:<id>` (request 1).
3. **The token's `requests` field now counts units** (wire format unchanged: `POST /v1/credits`
   still answers `requests: 10`); `/v1/models` adds `unitBytes`; `perCall` is the price of one unit.
4. **The per-call cap applies to credit-paid calls too** (the brief: "the per-call cap applies to
   the size-price"): with the default 0.20, GLM-5.3 calls above 4 units need a raised cap even when a
   pack has the units. Flash never hits it (12 units = 0.18). Since the review: a pack is bought
   only when its price is within the cap; otherwise a call no held pack covers is paid alone at its
   size price (GLM-5.3 under the default cap: one x402 payment per call, 0.05 to 0.20 USDC).
5. **Calls of 11 or 12 units are paid per call in x402** (a pack holds 10): the sealed body is
   uploaded twice (once for the 402, once paid), because the kit prices after reading the body.
   Only Flash calls over ≈ 10 MB take this path. The leak counter counts the bytes once.
6. **The bridge takes a pack's units before sending** (and gives them back on an unpaid answer, a
   network failure, or an outer error); a crash mid-call loses them locally (the gateway still has
   them). It uses the smallest pack that fits.
7. **Budget defaults:** 20 $ a UTC day, estimate at 1 byte per token (since the review) capped at
   1 048 576 input tokens (Flash's context window is not in the spec: ESTIMATED as GLM-5.3's), +
   8 192 output tokens. `exhausted()` counts only the real cost spent (since the review).
8. **What is left (COMPUTED / ESTIMATED, in the doc):** for ordinary code, price by size bounds
   RedPill's cost to ≈ 5 to 7 times what was paid (≈ 0.075 $/MB with Flash, 0.35 $/MB with GLM-5.3,
   for 0.015 / 0.05 USDC per unit). **For an adversary it does not:** densely tokenized text (digits
   split one by one) is close to 1 token per byte, so one unit can still cost ≈ 0.30 $ with Flash
   (≈ 20 times what was paid), the same worst case as before this branch. What bounds the total is
   the daily provider budget together with RedPill's own spend limit. A higher price per unit (or
   per input token) would close it; that is the team's call.

## Requests to the lead

1. `docs/contracts/receipts.md` (not my folder): the `payment` row and example say `credit:<id>`;
   add `credit:<pack id>-<units>u` (units of the call's size).
2. `enclave/deploy/src/compose.ts` (`gatewayCompose`): add an optional `providerDailyBudgetUsd` →
   `PROVIDER_DAILY_BUDGET_USD` in the compose (a measured setting); without it the image's default
   of 20 $ applies.
3. Stale sentences to update (not my folders): `packages/cli/README.md` line 35 ("The price stays
   per call, whatever the size") and I11 row (the cap applies to the size price), `docs/guarantees.md`
   line 37 (same), `docs/ai/journal/2026-12-04-polish2.md` "Still open" 1 (now closed by this
   branch).
4. Team task (not code): set a spend limit in RedPill's dashboard; the gateway's budget is a
   safety net next to it, not a replacement.
5. Optional, kit (`enclave/kit`): pass the sealed body size to `SealedRoute.price()` and
   `prepaid()` (the kit has `opened.size`); the gateway would then not need the
   `AsyncLocalStorage` meter of its front door.

## To wire with the other lanes

- Nothing breaks for the fleet host, the data seller or the skill base: their bodies are one unit
  and they keep pinning 0.015 USDC.
- The site or the API, if they show the gateway's prices: read `/v1/models` `unitBytes` and say
  "0.015 USDC per started MB".
- A new gateway image is needed (prices are code): admission as usual.

## Blockers

None.

## Review (4/12, after the reviewer's pass on `903ae98`)

Main merged into the branch (`837f797`: PRs 37 to 40, no conflict, no lockfile change).

**Applied (all with a test that fails on the code before the fix, checked by mutation):**

1. *Blocker, the budget gave back the hold of calls RedPill may have billed.* `callUpstream` now
   says `billed` on every failure: an abort after sending (504), an unreadable or oversized `200`,
   a `5xx` count their estimate (`settle(estimate)`, and the cost meter too); only a connection
   that never opened (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `EHOSTUNREACH`, `ENETUNREACH`,
   certificate errors) or a `402` / `429` / other `4xx` releases it; an exception thrown past
   `callUpstream` counts the estimate. Tests: the provider never answers (kit timeout 200 ms), the
   caller pays nothing (pack still 10) and the budget counts the estimate; 5xx, not JSON, too large
   counted; 400 and 429 released.
2. *Major, 3 bytes per token was not an upper bound.* Now 1 byte per token (still capped at one
   window): holds in flight can no longer exceed the budget. The docs and this journal now say the
   adversarial worst case (≈ 20 times per unit with dense tokens) and that the budget with
   RedPill's spend limit bounds the total; "5 to 7 times" is kept only for ordinary code.
3. *Major, the "real size" test could not fail; the fallback could be pushed down.* The
   re-serializing fallback is gone: `sealedSizeOf` fails closed (12 units) when nothing counted the
   body. And the meter now wraps the machine's app `fetch` (`meterSealedBodies`), not only the front
   door: failing closed on the bare app broke `enclave/fleet-host`'s `gatewayAi.test.ts` (it calls
   `gateway.app.fetch` directly: 6 failures at 0.18 instead of 0.015), and that is another lane's
   folder; with the meter on the app, any way in is priced by its real size and that test is green
   untouched. New test: a hand-written plaintext with 800 000 spaces and 400 000 `\u0078` escapes
   (3.2 MB sealed, 1 unit once re-serialized) sealed with the sdk's `sealRequest` is priced 0.06
   through the front door and through the app directly; with no count, 12 units. The chunked,
   false-length and padded tests all fail if the meter is off (checked).
4. *Minor, GLM-5.3's pack is above the default cap.* A pack is bought only when its price is
   within the per-call cap; otherwise a call no held pack covers is paid alone at its size price.
   So the cap advice (the size price) is now right, and the doc's "GLM-5.3 up to 4 MB under the
   default cap" is true (paid one by one). Tests: two GLM calls (1 and 4 units) under 0.20, no
   `/v1/credits`; a 5-unit call refused with `--per-call 0.25`, then served with that cap.
5. *Minor, a pack with units in flight was dropped by a concurrent `put`.* The store counts units in
   flight per pack (in memory); `put` keeps a pack with units in flight; a served call ends with
   `used` (which drops the pack once empty and idle). Test: a 10-unit call holds the whole pack at
   the provider, a small call buys a second pack, both fail: both packs are back to 10.
6. *Minor, holds made the day look spent.* `exhausted()` counts only the real cost; a call that fits
   alone but not beside the holds gets an inner 503 with `Retry-After: 10` and "try again shortly";
   packs are still sold meanwhile (the kit's `available()` has no Retry-After, so this case is
   answered inside the seal, unpaid). Test in the concurrent-calls case.
7. *Minor, a 200 without usage settled 0.* `usageOf` returns null when the counts are missing,
   malformed or both 0; the hold then settles to the estimate (and a warning is logged). Test.
8. *Minor, 3 pack purchases per call.* At most `MAX_PACKS_PER_CALL` = 2 per call (the first, one
   more after a 402; waiting on another call's purchase does not count); a second 402 stops with
   "the gateway refused 2 credit packs for this call (reason); nothing more is paid"; size resizes
   are counted apart (at most 2, then a `size-mismatch` error). Test: a gateway refusing every pack
   costs 0.30 USDC at most, two signatures.

**Tests after the review** (merged branch): root `pnpm typecheck` exit 0; root `pnpm -r --no-bail
test` exit 0: gateway 41 (`sizePrice.test.ts` 17), cli 207 (`bridgeGateway.test.ts` 11), sdk 340
+ 6 skipped, fleet-host 147, data-seller 47, video-cut 106, every other package green. One flake
in the first full run: `ops` "is valid for the pinned Caddy" timed out at 5 s (Docker), green on
the rerun; it does not touch this lane.

**Rejected (in this lane):**

9. *The small callers' real builders.* Right that no committed test uses them, but the test cannot
   live here: `@am/fleet-host` and `@am/data-seller` depend on `@am/gateway` (a dev dependency the
   other way would be a cycle), and video-cut is another lane. The gateway keeps its bounded copies
   of their shapes; the real check is request 6 below.

**Requests to the lead (added):**

6. In each caller's own package, assert that the largest body its real builder can make is one
   unit: `aiSizeUnits(sealedBytesOf(Buffer.byteLength(JSON.stringify({ v: 1, method: "POST", path:
   "/v1/chat/completions", headers: { "x-credit-token": <a token>, "x-credit-proof": <132 chars> },
   body }))))` is 1, with `body` from `createGatewayAiDecider` (`enclave/fleet-host/src/host/gatewayAi.ts`),
   `summaryRequest` (`enclave/data-seller/src/summary.ts`) and `buildPlanPrompt`
   (`skills/video-cut/src/plan/prompt.ts`) at their largest inputs.
7. Optional, kit: let `available()` return a `retryAfterSeconds`, so the "holds fill the day" case
   can be an outer 503 with `Retry-After` before any payment is looked at (today it is an inner,
   unpaid 503).

**Still open:**

- The adversarial worst case per unit (≈ 20 times with dense tokens) is unchanged by the price by
  size; only the daily budget and RedPill's spend limit bound the total (team decision: a higher
  unit price, or a price per input token).
- With the 1 byte per token estimate, a 20 $ budget holds about 64 calls of 1 MB at once with
  Flash (≈ 0.31 $ each); ordinary small calls hold ≈ 0.01 to 0.03 $. If the judging traffic sends
  many large calls at once, they get "try again shortly" earlier than before (by design).
