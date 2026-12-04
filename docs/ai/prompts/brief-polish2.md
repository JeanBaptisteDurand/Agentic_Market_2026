# Brief of lane `polish2` (branch fix/long-sessions)

## Folders you own
`packages/cli/` (the bridge, and an export), `enclave/gateway/` (its sealed body limit), `packages/sdk/` (the two schema changes below, backward compatible, with their docs in `docs/contracts/`), `web/src/pages/Measurement.tsx` (only to import the moved schema), `demo/measurement/` (only to import the moved schema and the launcher environment), `enclave/data-seller/` (only to write the new ledger lines), and your journal `docs/ai/journal/2026-12-04-polish2.md`. Another agent is writing `README.md` and `docs/*.md` pages (not `docs/contracts/`): do not touch those.

## What to do
Read first: `docs/ai/journal/2026-12-04-measure.md` (its requests to the lead), `docs/ai/journal/2026-12-04-dataseller.md` (request 6), `docs/contracts/enclave-api.md`, `docs/contracts/receipts.md`, the bridge (`packages/cli/src/bridge/`) and the gateway (`enclave/gateway/src/`).

1. **Long coding sessions through the bridge** (the product's slice 7: OpenCode and the coding assistant on our private inference). A coding agent resends its whole history every turn, so requests grow past the bridge's 1 MB limit (`MAX_REQUEST_BYTES`) and the gateway's 1 MB sealed body limit within a long session on a large repository. Raise both for the AI routes to a measured, documented size (suggested 12 MB: say why), still read as a stream under the limit, with the gateway's `maxSealedBytes` set through the kit's per-machine setting; keep 1 MB for every other route; keep the credit and payment rules unchanged (a bigger request costs what the gateway's price says; if the price is per call, say so in the docs). Test: an 8 MB `/v1/messages` request goes through the bridge and the gateway; a 13 MB one gets 413 before anything is paid.
2. **`/v1/messages/count_tokens`** (today 404): the coding assistant calls it. Answer locally in the bridge with an estimate (documented as an estimate, never sent to any machine), in the Anthropic response shape, so the client does not fail.
3. **Export the launcher's environment** from `@am/cli` (for example `@am/cli/commands/claude` exporting `claudeEnv`) and make `demo/measurement` import it instead of mirroring the list of model slots (keep its parity test meaningful).
4. **Move `MeasurementSchema`** from `web/src/pages/Measurement.tsx` into `@am/sdk` (same shape, version 1), imported by the site and by `demo/measurement`.
5. **Ledger lines for price changes** (data seller request 6): add a backward-compatible kind to the sdk ledger-line schema for a price change or a stop/resume of a paid service (no money moves; it records the new price and the reason), and have the data seller write it on each change. Document it in `docs/contracts/hcs-messages.md` or `receipts.md` (where ledger lines are), with a schema-checked example.

Definition of done: root typecheck and tests green, journal written, few grouped commits (see COMMON.md), worktree clean.

## Security focus (for the review)
A larger limit only on the AI routes, read as a stream, and refused before any payment or sealing when exceeded; I1, I11 and I16 unchanged in the bridge; the count_tokens estimate never sends anything anywhere; schema changes stay backward compatible (old messages still parse).
