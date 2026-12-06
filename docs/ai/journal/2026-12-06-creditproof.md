# 2026-12-06, coding agent "creditproof" (the site chat's credit proof becomes single use)

- **Asked:** JB (6/12, 00:10), "as fast as possible": close the gap open since the review of 5/12
  (`services/demo-runner/README.md`, "Known gap"; `docs/guarantees.md`): the chat's credit proof named
  the pack and the body hash only, so a visitor could seal the same body again (a new `enc`) and
  spend the rest of the shared demo payer's pack straight at the gateway's public `/sealed/v1`.
  The fix is the README's own plan: a **proof v2** bound to the sealed message's `enc` and units,
  for the shared payer's packs only; the bridge (`packages/cli`) keeps v1, unchanged. Specs:
  `docs/contracts/enclave-api.md` ("`POST /v1/credits`"), `docs/contracts/services.md` ("The AI chat").
- **Branch:** `fix/credit-proof-once`, from `main` at `f9d0de0`, then rebased on `main` at
  `91decbb` (#137) so that it merges cleanly: one conflict, `docs/status.md` item 4 (#135 changed
  its `video-cut` sentence), resolved by keeping both. Not pushed. Nothing deployed, nothing signed
  with a real key, no transaction.

## What changed

### Gateway (`enclave/gateway/src/credits.ts`, `gateway.ts`)

- `POST /v1/credits` takes `{ "model": "…", "proof": "v2" }`: the pack's token records
  `proof: "v2"` (the token stays canonical JSON signed by the machine key; a pack bought without
  the option has no such field, byte for byte as before; any other `proof` value is a `400` before
  any payment). The x402 discovery's `inputSchema` names the option.
- A **v2 pack** is spent only by a proof v2: the payer's EIP-191 signature (same `0x` + 130 hex
  format as v1, in the same `x-credit-proof` header) over
  `<name> credit v2\n<pack id>\n<sha256 of JSON.stringify(body)>\n<enc>\n<units>` (`creditProofMessageV2`),
  `enc` = the sealed message's HPKE `enc` as the kit opened it (`0x` + 64 lowercase hex), `units` =
  the units this call takes (the size the gateway measured, as for the price). Refused before any
  work, nothing taken (`402`, `X-Credit-Refused`): no proof or a v1 proof → `credit proof v2 required`
  (whatever `CREDIT_PROOF` says); a v2 proof for another `enc`, other units, another body or by
  another key → `credit proof v2 does not match this sealed call` (on a failed v2 check the v1
  message is tried only to choose between the two texts).
- **Single use:** the kit's replay guard keys a sealed message by its `enc` and serves one message
  per `enc` (the same bytes again: the kept answer, no second charge; other bytes under that `enc`:
  `400 this sealed request was already served`). Checked and tested on the gateway (with a fixed
  ephemeral key, as the kit's M097 test, to build a second message under the same `enc`).
- **v1 packs (the bridge, every installed CLI):** the code path is the old one, untouched.

### Kit (`enclave/kit/src/sealed.ts`, `machine.ts`), additive

- `OpenedSealedRequest.enc` (the message's first 32 bytes in hex: the replay guard's key);
  `SealedRoute.prepaid(request, price, envelope)` now gets `envelope: SealedEnvelope = { enc }`.
  Routes that ignore the third argument (the skill machines' credits) are unchanged.

### SDK (`packages/sdk/src/hpke.ts`), additive

- `createRequestSealer(recipientPublicKey, { info, aad })` → `{ enc, seal(plaintext) }`: the HPKE
  sender context first (its `enc` known before the plaintext), one `seal` (a second throws).
  `sealRequest` is now that in one step: same bytes, same behaviour (every package's tests green).

### Demo runner (`services/demo-runner/src/ai.ts`)

- Buys its packs with `{ model, proof: "v2" }`; a pack whose token does not say `proof: "v2"` (a
  gateway image from before this change) is never used: `503` with `Retry-After: 300`
  (`AI_GATEWAY_V1_ONLY`), and nothing more is bought from that gateway address (one pack lost at
  most, instead of one per 10 questions until the day's cap).
- `POST /ai/credit` takes `enc` (`0x` + 64 lowercase hex, checked exactly; without it, `400`: the
  site and the runner are deployed together) and returns a proof v2 over
  `sealcell credit v2\n<pack id>\n<bodySha256>\n<enc>\n<units>`, `units` = `aiSizeUnits(sealedBytes)`
  as before (counted against the visitor's and the hour's caps as before).

### Front (`front/src/ai/sealed.ts`, `chat.ts`)

- `prepareSeal(hpkeKey)` opens the question's HPKE context (sdk `createRequestSealer`), the chat
  sends its `enc` with `POST /demo-runner/ai/credit`, then seals the inner request (token and proof
  v2) **with that same context** (`sealer.seal(inner, credit.units)`). One context per paid answer
  (each tool round has its own credit and `enc`).
- The proof names the units the call takes, and the credit's units come from an estimate a little
  above the true size (the token is unknown before the credit: 2 KiB of headroom). When that
  estimate crosses a 1 MB + 16 KiB boundary and the question itself does not, `padToUnits` adds
  spaces after the JSON up to the credit's units (JSON allows them; the gateway reads the same
  request; the receipt's `requestHash` covers the padded bytes, which the chat keeps as `plaintext`).
  After sealing, the chat checks `aiSizeUnits(message) === credit.units` (else `refused`, nothing sent).

### Docs

`docs/contracts/enclave-api.md` (the option, the token field, the proof v2, the two refusals),
`docs/contracts/services.md` (`/ai/credit` with `enc`, the proof v2), `services/demo-runner/README.md`
(the gap closed, `enc`, packs v2 only, the older-image refusal), `docs/guarantees.md` (the chat's bullet),
`docs/status.md` item 4 (last sentence; `#138` to be replaced by the PR number),
`enclave/gateway/README.md` (one line).

## Files written

`packages/sdk/src/hpke.ts`, `packages/sdk/test/hpke.test.ts` (1 test);
`enclave/kit/src/sealed.ts`, `enclave/kit/src/machine.ts`, `enclave/kit/test/prepaidEnvelope.test.ts` (new, 1 test);
`enclave/gateway/src/credits.ts`, `enclave/gateway/src/gateway.ts`, `enclave/gateway/test/helpers.ts`
(`post(message)`), `enclave/gateway/test/creditProofV2.test.ts` (new, 9 tests), `enclave/gateway/README.md`;
`services/demo-runner/src/ai.ts`, `services/demo-runner/test/ai.test.ts` (a v2 front for the CLI's
fake gateway, which speaks v1 only and is not this lane's; 4 new tests, the others given `enc`),
`services/demo-runner/README.md`;
`front/src/ai/sealed.ts`, `front/src/ai/chat.ts`, `front/test/fakeGateway.ts` (v2 check, replay guard,
`hpke` exposed; `front/check/check-front.ts` unchanged and compatible), `front/test/chat.test.ts` (3 new tests);
`docs/contracts/enclave-api.md`, `docs/contracts/services.md`, `docs/guarantees.md`, `docs/status.md`, this journal.

## Tests (offline, no key)

- Gateway, `creditProofV2.test.ts`: a pack sold with the option (token field) and without (no
  field, canonical bytes unchanged), bad options `400` before payment; **a v2 proof served once**
  (resend of the same bytes = the kept answer, no second unit; other bytes under the same `enc` =
  `400` replay); **the same proof with another `enc` refused** (`402`, nothing taken nor
  forwarded); **wrong units refused** (2, 0, 10 on a 1-unit call; 1 on a 2-unit call), a 2-unit
  call with its right proof takes 2; a padded request served, its receipt over the padded bytes;
  **a v1 proof or none on a v2 pack refused** (`credit proof v2 required`), another key or another
  body refused; no `enc` → nothing spent; **a v1 pack with a v1 proof served as today** (and a v2
  proof on it refused as another payer's, as before).
- Demo runner: `/ai/credit` with and without `enc` (7 malformed forms → `400`, nothing bought);
  **the v2 proof's exact bytes**, equal to the gateway's own `creditProofMessageV2` (imported at test
  time); packs bought with `proof: "v2"` only; a v1-only gateway refused, one pack bought, then none;
  end to end, the proof checked against the relayed message's own `enc` and size.
- Front: the chat's credit request carries `enc` = the first 32 bytes of the bytes it then sends,
  and the fake gateway's v2 check passes; one `enc` per paid answer over 2 tool rounds; padding to
  the credit's units (sealed size 1 016 385 bytes for 2 units), a context seals once.
- Results: `pnpm typecheck` (root, 23 packages) 0 errors. `@am/sdk` 435 passed, 6 skipped (52
  files); `@am/enclave-kit` 179 passed (25 files); `@am/gateway` 79 passed (11 files);
  `@am/demo-runner` 62 passed (4 files); `@am/front` 315 passed (26 files, after the rebase on
  #137; 300 in 24 files before it). After the rebase, the root typecheck, the front, the gateway
  and the demo runner were run again: same results. Unchanged and green:
  **the bridge, `packages/cli` 459 passed (46 files)**, `enclave/skill-base` 135 passed, 5 skipped
  (19 files; it implements the kit's `prepaid`).
- No library added. `@hpke/core` 1.10.1 (the sdk's, already there) for the fixed-`enc` test.

## Decisions to check

1. **The units in the proof are exact, not a ceiling:** the gateway rebuilds the message with the
   units it measured, so the client must sign exactly the units the call takes. The site does not
   know its token before its credit, so it pads with spaces near a unit's boundary (only when its
   2 KiB estimate crossed one: a 1 to 2 KiB window below 1 016 384 sealed bytes). The other way
   (a ceiling, the units in the clear in a header, the call charged its measured units) needs one
   more header and no padding; same security. Exact was chosen because it is the message the brief
   names and the gateway needs nothing from the caller but the signature.
2. **The v2 proof rides in the same header, in the same format as v1** (a 65-byte signature); the
   pack's `proof` field says which message is checked. So the CLI's fake gateway (used by the
   runner's tests) and every client reading `x-credit-proof` as a signature keep working.
3. **A v1 pack does not accept a v2 proof** (its code path is exactly the old one); the runner
   only buys v2 packs, the bridge only v1. `proof: "v1"` in `POST /v1/credits` is a `400` (only
   `"v2"` or nothing).
4. **The runner refuses a v1 pack and remembers that gateway's address** (one pack lost if the
   runner is deployed before the gateway), rather than signing v2 proofs on a v1 pack the old
   gateway would refuse anyway, and buying a new pack every 10 questions.
5. **`docs/contracts/services.md` was updated** (not in the brief's list): it states the runner's
   `/ai/credit` contract, which changed.

## Requests to the lead

1. Replace `#138` with the PR number in `docs/guarantees.md` and `docs/status.md` (item 4).
2. Deploy as below (nothing done here).

## Deploy order and live checks (for the lead)

1. **The gateway first: its new image and its new admission** (runbook § 4 to § 6, as for #431):
   build `@am/gateway` from `main` after the merge, update the machine, `AllowImage` the new image,
   admit the new key for `inference`. Only the gateway needs the new kit; the other machines'
   running images behave the same (they ignore `prepaid`'s new argument). While the old runner
   still runs, the chat keeps working: the old runner buys v1 packs (no option) with v1 proofs,
   which the new gateway still serves.
   - Check: `GET <gateway>/health` → `admitted: true`; `isAdmitted(<new key>, "inference")`;
     `GET https://sealy-ia-harness.xyz/api/machines` lists the new gateway as the latest verified
     `inference` machine (the chat refuses a gateway the indexer does not list first).
   - The bridge (v1, unchanged): one call through an installed CLI (e.g. `sealy claude -- -p "hi"`
     or OpenCode) is answered, one 0.015 USDC line on the gateway's ledger topic.
2. **Then the demo runner and the front together** (the new front sends `enc`, which the old
   runner's strict schema refuses with `400`; the new runner refuses requests without `enc`).
   Set `DEMO_RUNNER_GATEWAY_URL` to the new gateway's URL if it changed; restart the runner (its
   packs live in memory); rebuild and publish the site.
   - `curl -s https://sealy-ia-harness.xyz/demo-runner/ai/health` → `configured: true`,
     `gateway.address` = the new key.
   - `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://sealy-ia-harness.xyz/demo-runner/ai/credit -H 'content-type: application/json' -d '{"bodySha256":"0xabababababababababababababababababababababababababababababababab","sealedBytes":20000}'`
     → `400` (`enc` required: the new runner).
   - One question in the site's Chat → an answer with its proof (receipt checked in the page); on
     the gateway's ledger topic, one 0.015 USDC line per sealed answer. The pack is v2: the token
     of any `/ai/credit` answer decodes to `"proof":"v2"`
     (`… | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(Buffer.from(JSON.parse(s).token.split(".")[0],"base64url").toString()))'`;
     such a call issues one unit of the visitor's quota, nothing is paid unless it is sealed and sent).
   - If `/ai/credit` answers `503` "the AI gateway runs an older image…", the runner reached a
     gateway without this change: deploy the gateway (step 1), then restart the runner.
