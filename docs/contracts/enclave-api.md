# The machines' HTTP API: every sealed machine, and the inference gateway

Served by every sealed machine built on the enclave kit (lane A, `enclave/kit`): the inference
gateway (role `inference`, `enclave/gateway`), the fleet host (`fleet-host`, lane C) and each
sealed skill (`skill:<id>`, lane E). Called by the bridge and the MCP server (lane D,
`packages/cli`), the admission script (`enclave/deploy`), the indexer and the site (lane B).
Spec S2; ARCHITECTURE F1, F2; invariants I2, I9, I13, I14, I16. The shared wire formats of
COMMON.md (sealed HTTP, `/attestation`, `/model-attestation`, the credit token) are restated here
with examples.

- **In the clear** only what holds no secret and no content: the proof, the health, the
  ERC-8004 file, and on the gateway the model list, the model attestation and the credit packs.
  Everything that carries a prompt, an answer or a credit token goes **sealed**.
- **Keys:** the machine's secp256k1 key and its X25519 HPKE key are drawn in memory at boot; no
  route, log, error or crash returns them. A restarted machine has new keys, so a new identity
  and a new admission.
- **The HPKE key to seal to is read on chain** (`EnclaveRegistry.admissionOf(address, role).hpkeKey`),
  never taken from the machine.
- **Amounts** in receipts and 402 answers: base units strings (`"15000"` = 0.015 USDC, Circle
  USDC `0.0.429274`, 6 decimals); in `/v1/models`: decimal strings (`"0.15"`).

| Route | Where | Paid | Who |
|---|---|---|---|
| `GET /health` | clear | no | every machine |
| `GET /attestation` | clear | no | every machine |
| `POST /attestation/renew` | clear | no | every machine (once a minute) |
| `GET /.well-known/agent-registration.json` | clear | no | every machine |
| `POST /sealed/v1` | the sealed envelope | per inner route | every machine |
| `GET /v1/models` | clear | no | gateway |
| `GET /model-attestation?model=<id>` | clear | no | gateway |
| `POST /v1/credits` | clear | x402 | gateway |
| inner `POST /v1/chat/completions` | sealed | credit or x402 | gateway |
| inner `POST /v1/messages` | sealed | credit or x402 | gateway |
| inner `POST /run` | sealed | x402 | a skill (lane E) |

## `GET /health`

```json
{ "ok": true, "role": "inference", "admitted": true, "funded": true, "ledger": true, "ledgerPending": 0 }
```

`admitted` is `EnclaveRegistry.isAdmitted(address, role)` read at most 15 minutes ago (fail
closed: an older reading counts as not admitted). Before the admission, every paid route answers
`503`.

## `GET /attestation`

The COMMON.md document, plus three fields readers may ignore: `account` (the machine's Hedera
account once the operator's 25 HBAR created it), `appCompose` (the verbatim app-compose whose
`sha256` is `composeHash`, for the I14 checks), `attestation` (dstack's whole versioned
attestation, for dstack-verifier).

```json
{
  "v": 1,
  "role": "inference",
  "address": "0x730bba28959fb38f3c52a6bd33802d7e6663a2dd",
  "hpkePublicKey": "0x2d7b1d88bbb0194ae9e6d70a7ad06a4a4159cfefb9c3efdf81aa25e8fba22b4b",
  "reportData": "0x023efabb4fd000b7908c003e9087c6b23aa6ec67fcb903dec4b5ce73d8af7ca5",
  "quote": "0x040002008100000000…",
  "eventLog": [{ "imr": 3, "event_type": 134217729, "digest": "0707…07", "event": "compose-hash", "event_payload": "6534…6265" }],
  "composeHash": "0xe4124db2f61535bda5da0dc0d7fa48d3cba03edd1dad5e5f425abf1965e587be",
  "dstack": "0.6.6",
  "erc8004": { "agentId": "212" },
  "ledgerTopic": "0.0.7019030",
  "version": "0.1.0",
  "account": "0.0.7019029",
  "appCompose": "{\"manifest_version\":2,…,\"public_logs\":false,\"public_sysinfo\":false,\"public_tcbinfo\":true,…}",
  "attestation": "0x83a776657273696f6e…"
}
```

- `reportData` = `sha256(address ‖ hpkePublicKey ‖ utf8(role))` = `EnclaveRegistry.reportDataFor`
  (contracts/README.md); the quote's REPORTDATA is these 32 bytes followed by 32 zero bytes.
- The machine checks its own quote carries that REPORTDATA before it serves anything.

## `POST /attestation/renew`

A quote admits once on `EnclaveRegistry` (either route), so a renewal needs a new one. This asks
dstack for a new quote over the same REPORTDATA (same keys, same role) and answers the new
`/attestation` document. At most once a minute: `429` with `Retry-After` otherwise; `503` if the
TEE gives no new quote. No body. The admission script calls it when the served quote was used.

## `GET /.well-known/agent-registration.json`

The ERC-8004 registration file (ARCHITECTURE 5.8). The machine registers its identity with its
own key once admitted, so the identity's `agentWallet` is the machine's address, its x402
`payTo` (I16). `registrations` is empty until then.

<!-- schema: Erc8004RegistrationSchema -->
```json
{
  "type": "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  "name": "sealcell gateway",
  "description": "Private inference, sealed.",
  "image": "",
  "services": [{ "name": "x402", "endpoint": "https://gateway.example/sealed/v1" }],
  "x402Support": true,
  "active": true,
  "registrations": [{ "agentRegistry": "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", "agentId": "212" }],
  "supportedTrust": ["tee-attestation", "reputation"]
}
```

## `POST /sealed/v1`

- Request: `Content-Type: application/octet-stream`, body = `sealRequest(admittedHpkeKey,
  plaintext, { info: DEFAULT_HPKE_INFO, aad: utf8("POST /sealed/v1") }).message` of `@am/sdk`
  (`enc ‖ ciphertext`, RFC 9458 style), read as a stream under **the machine's limit**:
  1 MB (+ 16 KB of wrapping) by default (`MAX_SEALED_BYTES`: the fleet host); the gateway takes a
  coding agent's history, 12 MB of AI body plus 64 KiB (`AI_SEALED_MAX_BYTES` of `@am/sdk`, below
  "Request size"); a skill machine whose manifest takes large files declares more
  (`MachineConfig.maxSealedBytes`, from `permissions.maxInputBytes` in base64 plus the envelope,
  64 MiB at most: video-cut ≈ 42 MB; see [`skill-machine.md`](skill-machine.md) § 3).
- Inner request (the plaintext, UTF-8 JSON); header names lowercase:

```json
{ "v": 1, "method": "POST", "path": "/v1/chat/completions",
  "headers": { "x-credit-token": "<token>", "x-credit-proof": "0x…" },
  "body": { "model": "deepseek/deepseek-v4.1-flash-1017", "messages": [{ "role": "user", "content": "Hello" }] } }
```

- Answer `200`, body = `sealResponse(...)` bytes; the inner response (UTF-8 JSON):

```json
{ "v": 1, "status": 200, "headers": {}, "body": { "object": "chat.completion", "choices": [] }, "receipt": { "receipt": {}, "signer": "0x…", "signature": "0x…" } }
```

An inner status of 400 or more is not charged and has `"receipt": null`. A call whose caller has
gone before the answer (its client gave up during a long call) is not charged either: the kit
releases the payment instead of settling it.

The work of such a call was done all the same (the gateway paid its model provider for it). So the
kit bounds it per payer (red team U1 to U3, [`../security-review.md`](../security-review.md)):

- **unpaid work**: a payer that left `unpaidPerPayerDaily` served calls unpaid in a UTC day (5 by
  default: it hung up before the answer, or its x402 payment was refused at settlement after the
  work) gets an inner `429` before any work (`Retry-After` until 00:00 UTC, nothing charged,
  nothing forwarded); a facilitator that cannot be reached does not count against the payer;
- **one x402 payment of a payer at a time** (`maxX402InFlightPerPayer`, 1): the facilitator's
  `/verify` checks the payer's balance against one payment and holds nothing, so payments signed
  at once over one balance would all be served and one paid. The second gets an inner `429`
  (`Retry-After: 5`, nothing charged); calls in parallel go on a credit pack, whose units are held
  per call. Paid routes in the clear (`POST /v1/credits`, the data seller's snapshot) answer the
  same two refusals as an outer `429`.
- **replays**: an x402 payment is known by the Hedera transaction id of its signed transfer, not by
  its JSON: the same transfer re-wrapped (another field next to `transaction`, its base64 written
  otherwise) is refused as already used, before any work (red team R1). The id is taken in its
  canonical form (`normalizeTransactionId`: `0.0.x-seconds-nanos`) for the replay memory and the
  memory of settled transactions alike, whether it comes from the payment, the facilitator's answer
  or the mirror node look-up: every written form of one id is one payment. A payment whose
  transaction id carries a `nonce` other than 0 or the `scheduled` flag gets a `402` before
  `/verify` ("the payment's transaction id carries a nonce or the scheduled flag: sign a plain
  transfer"): a user's transfer never carries either, and such a twin of a settled payment would
  otherwise reach the look-up (review of the look-up, 4/12).
- **billed errors** (since 4/12, red team goal 5, remains 2): an answer of 400 or more whose work
  the machine was still billed for (`InnerResult.billed`: the gateway's provider answered a `5xx`
  or an unreadable answer, or the call timed out after its request was sent) is not charged, but
  counts against its payer, and each charged call of that payer takes one off (`BilledErrors`):
  at `billedErrorsPerPayerDaily` (10 by default), the payer's calls get an inner `429` before any
  work for `billedErrorCoolDownMs` (5 minutes, `Retry-After` says how long), then one call is
  allowed again (one more billed error pauses it again). A refusal the provider does not bill
  (`429`, `402`, another `4xx`, a request that never left) does not count. So a request shaped to
  fail after the provider's work is not free work (one free error per cool-down at most), and an
  honest payer whose provider failed for a while, our own machines included, is served again a
  few minutes after it recovers (since the review of 4/12; before: until 00:00 UTC).

**A charged answer lost on the way** (since 4/12, red team goal 5, remains 3): the machine keeps
each sealed answer it charged (it has a receipt) a few minutes (`AnswerCache`: 5 minutes, 64 MiB in
all, oldest first; an answer larger than that is not kept), keyed by the sha256 of **the whole
sealed request**. When exactly those bytes come back (the client lost the answer while the payment
settled, and retries once with the bytes it sent), the machine answers the same sealed bytes and the
same outer headers (`PAYMENT-RESPONSE` included), and **nothing is run, settled or consumed again**,
whatever payment the retry carries. A kept answer is served again **twice at most** (the client's
one resend, and one more if that download breaks too), then forgotten: one payment never buys an
unbounded number of downloads. Other bytes never get it (the same request sealed again is a
new call), and only the sender can open it. **One** retry that arrives while the first call is
still being served waits for it, without holding a `maxConcurrentSealed` slot, then gets its answer
if it was charged; a further copy meanwhile gets an outer `409` at once (`Retry-After: 5`), so copies
of one call's bytes cannot hold the machine's slots. A waiting retry is the caller: when the first
connection dropped during the work (the client's network error), the call still settles, and the
retry gets the answer, with no hang-up counted; a waiting retry that hangs up too stops waiting at
once, so a call whose every copy has gone is not settled. If the first call ends with no sealed answer at all
(its caller had gone before the retry came, a refusal in the clear), the retry is served as a new
call. An answer that was not charged (an error, a free route) is not kept: its bytes get the `400`
replay as before (the client seals a new request). `skill_run` and the bridge send the same bytes once
more (with no payment header) after a network error before the answer, and after a `200` whose body
broke off during its download; a `402` then is never paid.

After a charged call (a settled x402 payment, or a prepaid credit consumed; and the receipt and
its revenue line), the kit calls the route's `settled(request, { payer, amount, transaction,
receipt, via })` hook once, if the route has one (a skill's split); `via` is `x402` or `credit`
(`transaction` is then the x402 settlement that bought the credit); the hook never changes the answer. A call whose work answered under 400 but that
was not charged (the caller had gone, or the settlement failed) calls the route's
`unsettled(request, "caller-gone" | "settlement-failed" | "too-late")` hook once instead, if it has one
(a skill gives back its plan reserve); it never changes the answer either. At its deadline a route's
signal aborts and the route has `ROUTE_ABORT_GRACE_MS` (2 s) to answer for itself; after that the
kit answers `504` and drops the route's late answer: an answer under 400 that arrives after the
deadline is never settled, gets no receipt and writes no revenue line; it counts as a billed error
of the payer (the work was done) and calls the hook with `"too-late"`.

- Outer errors (in the clear, JSON `{ "error": "…" }`), for the envelope only:
  - `400`: cannot open (sealed for another key, altered), malformed inner request, or **a replay**
    (`"this sealed request was already served"`: a message answered once is never served again;
    a charged answer is given again to the very same bytes for a few minutes, above);
  - `409`: the same sealed bytes are being served now and one copy already waits for that answer
    (`"this sealed request is being served: retry shortly"`, `Retry-After: 5`). The bridge counts a
    credit pack's units as spent after a `409` on its resend (the waiting copy makes the first call
    settle), and as still left after a busy resend; the next `402` that says how many units a pack
    has left sets the local count to the gateway's. If the waiting copy itself hangs up, the call is
    not charged and the local pack stays one call's units under the gateway's count until the pack
    expires (docs/security-review-2.md, goal 2);
  - `402`: payment required, the x402 v2 requirements in the `PAYMENT-REQUIRED` header and the
    body; the client pays with `PAYMENT-SIGNATURE` (or `X-PAYMENT`) **on the same outer request**
    and retries, with the same sealed bytes or new ones (a 402 does not count as served);
    `X-Credit-Refused` says why a credit token was not used;
  - `408`: the body arrived slower than the machine's least pace (`MachineConfig.sealedBodyPace`,
    default 10 s of grace then 256 KiB/s: a 45 MB body may take ≈ 3 min at most); the read is cut
    off and its `maxConcurrentSealed` slot freed, so a few trickling connections cannot hold them all;
  - `413`: over the machine's limit (`{ "error": "request too large (<n> bytes at most)" }`);
  - `503`: the machine refuses to serve: not admitted yet, the gateway's model provider not
    verified now (I2), the gateway's daily provider budget spent (below, "Provider budget"),
    payments unavailable, or busy (`MachineConfig.maxConcurrentSealed`: more
    sealed requests held at once than it allows, refused before the body is read, `Retry-After: 5`;
    a skill machine with a limit above 1 MB allows its worker's queue plus 3; a 1 MB one, no bound;
    the gateway has no bound on calls of 1 MB or less and holds 8 larger ones at once, in its own
    pool, see "Request size"). A client tells "busy" from I2 by the `Retry-After` header and the
    body (`"this machine is busy: try again shortly"`).
- No streaming through the seal in v1: the bridge asks for a complete answer and re-emits SSE.

### Receipts (I9)

Every served paid call carries the machine's receipt (EIP-712 `Receipt`, docs/contracts/receipts.md),
signed by the admitted key, and one ledger line (its hash only) on the machine's `ledger-<agent>`
topic. `requestHash` = sha256 of the exact inner plaintext bytes; `responseHash` = sha256 of
`JSON.stringify(inner.body)`; on the gateway `gpuCheckHash` = sha256 of the canonical JSON of the
model attestation (below, without its signature); `payment` = the x402 settlement transaction
id, or `credit:<pack id>-<units>u` for a call served from a pack (the units its size took, below
"Price by size"; `amount` = those units × the unit price, so the ledger line carries it too).

<!-- schema: SignedReceiptSchema -->
```json
{
  "receipt": {
    "version": 1,
    "role": "inference",
    "skillVersion": "",
    "payer": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
    "amount": "60000",
    "payment": "credit:3f0c1e2a9b8d7c6e5f4a3b2c1d0e9f8a-4u",
    "requestHash": "0xed7f4ec22029c196219091282677a96fbf25592738dd460fb2460d3a3c590a43",
    "responseHash": "0xbb5c7bd53c64af187b660d8ae131d5ea5be76d33c2c6e69ca41261ddffe6bf50",
    "gpuCheckHash": "0x0000000000000000000000000000000000000000000000000000000000000000",
    "timestamp": 1796900000,
    "nonce": "0x0dafb07e98454f104f07b4814202d0c95c6574f4ef46810168e0cfb746cc083d"
  },
  "signer": "0x726fad4e5cc3b51b2b842102333936e990841f9b",
  "signature": "0x3784b8316176d95b21a71d58918147e0d27d0ab3ec0a59428e83defb38f57dfd099e3d23fc989b9f11a7da4efee8e828077297af9a9c72cfd10e0f25df15ab091c"
}
```

### x402 on Hedera

`exact` scheme of `@x402/hedera` 2.33.0, network `hedera:testnet`, asset Circle USDC
`0.0.429274`, `payTo` = the machine's own account (the hollow account its key completed),
`extra.feePayer` = the facilitator's account, and the `bazaar` discovery extension in every 402.
Facilitators in order (env `FACILITATOR_URLS`): Blocky402, `https://x402.org/facilitator`,
`https://testnet.facilitator.launa.dev`; one that fails goes to the end. A settlement that fails
answers 402 and neither the result nor a receipt. A payment settles once (Hedera refuses a
duplicate transaction), so it cannot buy two packs. When the facilitator's answer is lost or unclear
(a network error or time-out, `transaction_failed`, `settlement_pending`, `unexpected_settle_error`),
the machine first looks up the payer's own transaction id on the mirror node, within the settlement's
30 s (`mirrorSettlementLookup`, `SETTLEMENT_LOOKUP_MS` 12 s after the failure, at least one look-up): if
it succeeded and paid the price from the payer to the machine, the call is answered and charged as
settled (receipt, revenue line); if it is not there, the 402 says nothing was charged; if the mirror
node does not answer, the 402 names the transaction instead, and the payer is not counted as having
left a call unpaid (docs/chaos.md § 3, C1). The verdict is the last ask's: a `404`, then no answer
until the deadline, is "not confirmed" (the 402 names the transaction), not "nothing was charged".
Only the payer's plain transfer counts: the mirror record must have `nonce` 0 and `scheduled` false,
and the account debited the price must be the payer's (a payer named by its EVM address is resolved
to its `0.0.x` account: the machine's `PayerIdentity`, else the mirror node; unresolved, nothing is
credited). Only a transfer that reached consensus after this settle
attempt started (5 s of clock allowance, `CONSENSUS_CLOCK_ALLOWANCE_MS`) counts: a payment already
settled and presented again (after the 15-minute replay memory, or to a restarted machine) finds its
original transfer on the mirror node, and is refused ("already settled earlier"), never charged or
served again. Such an `earlier` refusal counts the payer as having left a call unpaid only when this
machine saw that transaction settle; otherwise it may be the machine's clock running ahead of
Hedera's, and the log line `x402.settle.replay` carries both clocks (`consensusAt`,
`attemptStartedAt`). A payment whose validity window ended before the attempt is not looked up at all, and a
paid route in the clear (`POST /v1/credits`) refuses an expired payment before any work, as a sealed
call does.

## Prepaid skill credit (a skill machine, since 4/12)

One x402 transfer on Hedera is valid ≈ 112 to 117 s from its signature (`@x402/hedera` 2.33.0
signs with the SDK's defaults), and the kit stops a call paid per call 15 s before its end: such a
call has ≈ 97 s of work, less its second upload. video-cut's worst case is 232 s. So a skill
machine also sells **one call, prepaid**, settled at once because its purchase does no work; the
sealed call that spends it then has the skill's whole request limit (`enclave/skill-base/src/credit.ts`).

- `POST /v1/credits` (in the clear, x402), body `{}` or `{ "skill": "<id>", "version": "<v>" }` (1 KB
  at most; another skill: `400`, no `402`). The price is **the price registered on chain now, for
  one call** (I11's per-call cap is unchanged). `200`:
  `{ "token": "<base64url of canonical JSON>.<signature>", "requests": 1, "skill": "…", "version": "…", "payer": "0x…", "expiresAt": ISO-8601 }`.
  The token's JSON: `{ v: 1, kind: "skill-credit", id, machine, payer, payerAccount, skill, version, price, purchaseTx, issuedAt, expiresAt }`,
  signed EIP-191 by the machine key. Valid one day; a machine holds 10 000 unspent credits at most,
  20 per payer (`503` before any payment beyond; a spent credit takes no room). A caller gone before
  the settlement is not charged (the kit's `paidClear`).
- The sealed `/run` carries the inner headers `x-credit-token` and `x-credit-proof` (the payer's
  EIP-191 signature over `<name> credit v1\n<credit id>\n<sha256 of JSON.stringify(body)>`, the
  gateway's format). A token without the proof, with another key's proof, of another machine,
  skill or version, unknown, expired or spent gets the x402 `402` with `X-Credit-Refused` (the
  reason), before any work.
- **One call per credit**: held while the call runs (a second call with it at the same time is
  refused), consumed only by a charged answer (status under 400, caller still there), given back
  otherwise: a failed run leaves it for the next run.
- The same receipt, revenue line and split as an x402 call: the receipt's `payment` and the
  revenue line's `txId` are the purchase's settlement (one purchase pays exactly one call), and the
  gate's split runs once per purchase (`settled` hook, `via: "credit"`). I12's sums are unchanged.
- `skill_run` buys one before the upload whenever the wallet can sign the proof, keeps an unspent
  one (`<config>/skills/<id>/credits.json`, 0600) for the next run of the same version on the same
  machine, and pays per call, as before, a machine that sells none (`404`). The demo runner pays
  `trapped-demo` per call (its run takes about a second).

## The gateway (role `inference`)

### `GET /v1/models`

```json
{ "object": "list", "has_more": false, "data": [
  { "id": "deepseek/deepseek-v4.1-flash-1017", "object": "model", "type": "model", "display_name": "DeepSeek V4.1 Flash", "owned_by": "redpill", "default": true,
    "pricing": { "currency": "USDC", "asset": "0.0.429274", "pack": { "requests": 10, "price": "0.15" }, "perCall": "0.015", "unitBytes": 1016384 } },
  { "id": "z-ai/glm-5.3", "object": "model", "type": "model", "display_name": "GLM-5.3", "owned_by": "redpill", "default": false,
    "pricing": { "currency": "USDC", "asset": "0.0.429274", "pack": { "requests": 10, "price": "0.50" }, "perCall": "0.05", "unitBytes": 1016384 } } ] }
```

`perCall` is the price of one **size unit** (a call whose sealed body is `unitBytes` = 1 MB + 16
KiB or less); a larger call costs `perCall` per started unit (below, "Price by size"). A pack holds
`requests` units.

### `GET /model-attestation?model=<id>`

The gateway's last verification of RedPill (ACI attestation, `GET /v1/aci/attestation?nonce=<64
hex>`, verified with `@phala/aci-verifier` 0.11.1, cached until `expiresAt`), signed by the
admitted key: EIP-191 over the sdk canonical JSON of every other field. Without `model`, the
default model.

```json
{
  "v": 1,
  "provider": "redpill",
  "model": "deepseek/deepseek-v4.1-flash-1017",
  "verifiedAt": "2026-12-05T08:00:00Z",
  "expiresAt": "2026-12-05T08:10:00Z",
  "reportHash": "0x92fd736d0ab72b18a95b4344b671dea40a408ba8217d0f440e040276ec25db32",
  "verifier": "@phala/aci-verifier@0.11.1",
  "ok": true,
  "signature": "0x420ddf6c230daea78913542346760566a6794d0cc7d7d5ec88c8baf0690a759d6e050eaffdaa3e276c6cda8669f43e55b69a7d7445d3f9fe859b84ad95c0e63f1b"
}
```

When the provider is not verified now: `503` with a signed `{ "v": 1, "provider": "redpill",
"model", "ok": false, "reason", "verifier", "signature" }`. `400` for a model it does not sell.

### `POST /v1/credits` (x402)

Body `{ "model": "<id>" }` (empty: the default model), or `{ "model": "<id>", "proof": "v2" }` for a
pack whose calls each need a single-use proof v2 (below; any other `proof` value is a `400` before
any payment), 4 KB at most. Price: 0.15 USDC (10
size units, DeepSeek V4.1 Flash) or 0.50 USDC (10 units, GLM-5.3); a call takes one unit per
started MB of its sealed body (below, "Price by size"). The provider is checked before the
payment (I2: `503`, nothing charged), and so is the day's provider budget (`503` once it is
spent: no pack is sold that could not be served). Answer, once the payment settled:

```json
{
  "token": "eyJleHBpcmVzQXQiOjE3OTc1MDQ4MDAsImlkIjoi…In0.0xbb1ec1bafcd833ecd8ad2797d0da97876a3c99f488d8f988bc49d11240d2ba227a1111ddba33ddb90ab2caa34f1ed77a49b24862d9963d09cc47139997725f9a1b",
  "requests": 10,
  "model": "deepseek/deepseek-v4.1-flash-1017",
  "payer": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
  "expiresAt": "2026-12-17T10:53:20Z"
}
```

- `token` = `base64url(canonical JSON of the pack).<EIP-191 signature by the machine key>`; the
  pack is `{ v, id, machine, payer, payerAccount, model, requests, perRequest, purchaseTx,
  issuedAt, expiresAt }` (7 days), plus `proof: "v2"` for a pack bought with that option (a v1
  pack's token has no such field: byte for byte as before); `requests` counts size units and
  `perRequest` is the price of one unit.
- It rides in the inner header `x-credit-token`. Bound to the payer: every receipt of the pack
  names the payer. Proof of possession, **v1** (a pack bought without the option: the bridge,
  whose payer only spends its own pack): `x-credit-proof` = the payer's EIP-191 signature over
  `sealcell credit v1\n<pack id>\n<sha256 of JSON.stringify(inner body)>`; a proof by another key
  is refused, and with `CREDIT_PROOF=required` (the default) a token without proof too
  (`optional` accepts a bare token: only for a client that cannot sign).
- **Proof v2, single use** (a pack bought with `{ "proof": "v2" }`, since 6/12: a payer that signs
  for others, the site's chat and its shared demo payer). `x-credit-proof` = the payer's EIP-191
  signature (`0x` + 130 hex, as v1) over
  `sealcell credit v2\n<pack id>\n<sha256 of JSON.stringify(inner body)>\n<enc>\n<units>`, where
  `<enc>` is the sealed message's HPKE `enc` (its first 32 bytes, `0x` + 64 lowercase hex) and
  `<units>` the size units **this call takes** (decimal: the size the gateway measures on the
  sealed bytes it reads, one per started 1 MB + 16 KiB). The gateway checks it against the message
  it opened; the kit's replay guard serves one message per `enc` (the same bytes again get the
  kept answer, no second charge; other bytes under that `enc` are refused as a replay), so a v2
  proof spends once. Single use does not rest on that guard alone (it holds 2 000 000 messages,
  oldest dropped first, free answers included): a v2 pack remembers the `enc`s it spent or is
  serving (taken when a call starts, kept when it is charged, given back with the units when it
  fails), at most its units, gone with the pack, and refuses a known one before any work (`402`,
  `X-Credit-Refused: credit proof v2 already spent on this sealed message`). The client opens the
  HPKE context first (`createRequestSealer` of `@am/sdk`), has the proof signed over its `enc`,
  then seals the request with that same context; a client
  whose estimate of the size is above the true size may pad its plaintext with spaces after the
  JSON up to the units signed (the site's chat does, near a unit's boundary). Refused, before any
  work and nothing taken (`402`, x402 requirements, `X-Credit-Refused`): a v1 proof or none on a v2
  pack (`credit proof v2 required`, whatever `CREDIT_PROOF` says), and a v2 proof that does not name
  this call: another message's `enc`, other units, another body or another key (`credit proof v2
  does not match this sealed call`). A v1 pack reads only v1 proofs, as before.
- Refused tokens (forged, of another machine, expired, for another model, used up) fall back to
  x402 (`402` with `X-Credit-Refused`). **A call larger than what is left in its pack** is refused
  the same way (`X-Credit-Refused: credit pack has 6 units left, this call needs 7 (one per started
  MB): buy a new pack`; nothing taken, the pack keeps its units): the client buys a new pack, or
  pays this call in x402 at its price. A call that fails (inner status ≥ 400) gives its units back
  to the pack. The units are taken before any await of the call: two calls at once never spend the
  same last units.

### Inner `POST /v1/chat/completions` (OpenAI format) and `POST /v1/messages` (Messages API format)

- `model`: one of `/v1/models` (absent: the default); anything else is an inner `400` before any
  payment. Paid by a credit token (the units of its size), else one x402 payment of **the price of
  its size** (0.015 or 0.05 USDC per started MB; below, "Price by size").
- Forwarded to RedPill (`REDPILL_BASE_URL`, measured in the compose; key `REDPILL_API_KEY`,
  encrypted env) only on the TLS channel pinned by the verified attestation, only while that
  verification is fresh (I2: else `503` and not one byte forwarded). `stream` forced to false,
  `max_tokens` capped at 8 192, one completion only (`n`, `best_of`, `logprobs`, `top_logprobs` removed), the client's `provider` field removed; for `/v1/messages` only
  `anthropic-version` and `anthropic-beta` are forwarded, printable ASCII only.
- RedPill's receipt (`x-receipt-id`) is verified before answering (`RECEIPT_AUDIT=sync`); a
  receipt missing or not verified gives `502`, nothing charged, and the provider is verified again
  before the next call.
- 20 paid calls in flight per payer (`429` beyond), of which 3 at most over 1 MB (`429` with
  `Retry-After: 5`, not charged), and one x402 payment at a time (above: calls in parallel go on a
  credit pack); 8 calls over 1 MB held by the gateway at once, all payers
  together (outer `503` with `Retry-After: 5` beyond, before the body is read); **90 s per call**
  (`504`; `GATEWAY_REQUEST_TIMEOUT_MS` = the kit's `X402_PAID_CALL_LIMIT_MS`, since 4/12; the kit's
  default is 120 s), counted from the body's receipt (the payment's verification is inside it;
  every machine). 90 s is an x402 payment's shortest window (112 s from its signature) less the
  settlement margin (15 s) and the paid request's upload (7 s): an honest buyer that sends its paid
  request at once always ends in time to settle, and its payment never expires during its own call
  (red team goal 5, remains 6). A time-out after the request was sent is a billed error (above).
  A call paid by one x402 transfer (not a credit) is stopped sooner, 15 s before that transfer
  stops being valid on Hedera (≈ 112 to 117 s after its signature): inner `504`, not charged; a
  payment already that close to its end gets an x402 `402` (requirements in the clear) before any work (every machine, the kit's
  `SETTLEMENT_MARGIN_MS`; docs/contracts/skill-machine.md § 2.1).
- The body is 12 MB at most (below, "Request size"), **priced by its size** (below, "Price by size").
- Before forwarding, the call's provider cost is estimated from its size and held against the
  day's provider budget (below, "Provider budget"): past it, an inner `503` with the reason, not
  charged, nothing forwarded.
- The model's cost (RedPill's token prices) is counted and declared once a day on the ledger as
  an `offchain-cost` line, as the VM's daily cost is.

### Request size (long coding sessions, since 4/12)

A coding agent (Claude Code, OpenCode) resends its whole history on every turn: on a large
repository, a long session passes 1 MB within a few dozen turns. The AI routes therefore take
**12 MB of JSON body** (`AI_REQUEST_MAX_BYTES` of `@am/sdk`, 12 000 000 bytes), on both sides:

- **the bridge** reads `POST /v1/chat/completions`, `/v1/messages` and `/v1/messages/count_tokens`
  as a stream under 12 MB (every other route of the bridge: 1 MB) and answers `413` above it, before
  it reads the chain, opens the wallet, buys a credit or seals anything; it checks the body it will
  seal (12 MB) and the Anthropic headers it forwards (4 KB each) the same way;
- **the gateway machine** reads the sealed body as a stream under `AI_SEALED_MAX_BYTES` = 12 MB +
  64 KiB (the inner wrapping: method, path, the credit token of 8 KiB at most, its proof, two
  headers of 4 KiB at most, and the HPKE envelope), through the kit's per-machine setting
  (`GATEWAY_MACHINE_LIMITS` in `enclave/gateway/src/gateway.ts`, set by `main.ts`); above it, outer
  `413` before the envelope is opened, so before any credit or x402 payment is looked at.

**Why 12 MB** (COMPUTED on 4/12 unless marked):

| Part | Size |
|---|---|
| JSON escaping of source code (this repository's 687 `.ts`, `.tsx`, `.md`, `.sol` files, 5.29 MB) | + 3.1 % |
| the line numbers the agent's file reads add (`     12→`, 6 digits and an arrow per line, 53.9 bytes per line on average) | + 16.8 % more (1.20 × the raw text in all) |
| one full context window of 1 M tokens (GLM-5.3, VERIFIED in spec S2), at 3.5 to 4 bytes per token for code (ESTIMATED, usual tokenizers) | ≈ 4.2 to 4.8 MB on the wire |
| a few screenshots kept in the history (base64, ≈ 1.3 to 2.7 MB each once the agent resizes them, ESTIMATED) | ≈ 4 to 7 MB |
| total, rounded up | **12 MB** |

It stays under the request limit Anthropic documents for its Messages API (32 MB), and
the gateway's memory holds it: a held 12 MB call takes about 90 to 105 MB of the gateway's process
while it waits for the model (MEASURED, [`docs/load.md`](../load.md) § 2 and § 6, the gateway in its
own process: 8 such calls held at once = 0.86 to 1.00 GB of RSS, 12 = 1.2 to 1.5 GB), hence the pool of 8
below.

**Large calls wait in their own pool** (`GATEWAY_LARGE_CALLS` in `enclave/gateway/src/gateway.ts`,
the front door `main.ts` serves before the kit's app). A sealed body declared over 1 MB + 16 KiB
(`MAX_SEALED_BYTES`, the limit every call had before 4/12), or sent without a declared size
(chunked), takes one of **8** slots for its whole call (read, opened, served); the 9th gets an
outer `503` with `Retry-After: 5` before its body is read. 8 such calls stayed at 0.86 to 1.00 GB
of a tdx.small's 2 GB, which leaves room for the kit's other work and dstack (12 reached 1.5 GB).
A body declared at 1 MB or less never waits there: as before 4/12, those calls are bounded per
payer only. A body declared past 12 MB gets its `413` at once, pool full or not.
One payer has **3** large calls served at once at most (an inner `429`, not charged, beyond), so a
single payer holds less than half of the pool (3 of 8) while the model answers.
The body's least pace stays the kit's default (10 s of grace, then 256 KiB/s): a 12 MB body may
take 56 s to arrive. **What is left:** anyone may hold the 8 large slots without paying, by
sending large bodies at that least pace (about 1 to 3 MiB/s in all, COMPUTED) and garbage at the end (`400` at
the open): long coding sessions then wait (`503`, retry), the usual calls do not.

### Price by size (since 4/12)

Before 4/12 the price was per call whatever its size, so a buyer could make the gateway spend at
RedPill about 20 to 28 times what it paid, with full 1 M-token calls (0.30 $ with Flash, 1.40 $
with GLM-5.3, for 0.015 or 0.05 USDC earned; COMPUTED). The team chose to **price by size**
(`aiPricing.ts` of `@am/sdk`, shared by the gateway and the bridge):

- **one size unit** = 1 MB + 16 KiB of **sealed body** (`AI_SIZE_UNIT_BYTES` = 1 016 384 bytes: the
  limit every call had before 4/12, so every call that fitted then costs one unit, as then);
- **the price of a call** = the model's unit price × its started units, at least one;
- **a credit pack** holds 10 units; a call takes as many as its size;
- **the size is the bytes the gateway reads**: its machine's app counts the body stream as the kit
  reads it, whatever the way in (the front door or the app itself) (never a `content-length` header, which a chunked body does not even have), and
  `price()` computes the amount from that count; the `402` asks for that exact amount, with the
  bazaar extension as before. A plaintext padded with whitespace or `\u` escapes pays what it
  sends, not the size of its JSON once parsed. With no count (a way in the meter would not
  wrap), the price **fails closed** at the largest call's (12 units).

| Sealed body | Units | DeepSeek V4.1 Flash | GLM-5.3 |
|---|---|---|---|
| ≤ 1 MB (+ 16 KiB): every usual call | 1 | 0.015 USDC | 0.05 USDC |
| 3.2 MB | 4 | 0.06 USDC | 0.20 USDC |
| 6.5 MB | 7 | 0.105 USDC | 0.35 USDC |
| 10 MB | 10 | 0.15 USDC (a whole pack) | 0.50 USDC |
| 12 MB (the largest, `AI_SEALED_MAX_BYTES`) | 12 | 0.18 USDC | 0.60 USDC |

**What a payer cannot do:** lower the price (the size is measured on the actual body, after the
envelope is read); pay a larger call with the payment of a smaller one (an x402 payment carries its
amount: the gateway's requirements for the larger call do not match it, `402` "the payment does not
match these requirements", nothing forwarded, and the payment stays usable for its own call); take
more units than its pack holds (refused before anything is forwarded).

**The bridge** computes the same price before sealing (the inner request's JSON plus the 48 bytes
of the HPKE envelope: the bytes the gateway will count), and keeps the I11 caps on it: **a call
whose price by size is above the per-call cap (0.20 USDC by default) is refused before anything is
signed** (no credit proof, no pack, no payment), with the way to raise the cap
(`<name> wallet caps --per-call 0.60`, then restart the bridge; or `SEALCELL_CAP_PER_CALL=0.60`
in the bridge's environment). A call of up to 10 units takes them from a
pack (a new pack is bought when none has enough left; the older one is kept for smaller calls;
**a pack is bought only when its price is within the per-call cap**, as I11 applies to the pack
purchase too); a call of 11 or 12 units, or a call no held pack covers when a pack costs more than
the cap, is paid alone in one x402 payment of exactly its price (any other amount is refused before
signing). So with the default cap every Flash call passes (packs of 0.15 USDC; 12 units = 0.18
USDC), and GLM-5.3 calls up to 4 units (≈ 4 MB, 0.20 USDC) pass **paid one by one**, its 0.50 pack
being above 0.20: a GLM-5.3 user who wants packs raises the cap to 0.50 or more. One call buys
**two packs at most** (the first, and one more after the gateway refused a pack with a `402`),
then stops with a clear error. Units taken for a call stay counted on their pack until the call
ends (a failed call gives them back even if another call bought a pack meanwhile). Each receipt's
amount is checked against the price of the size sent.

**The small callers** pay one unit, as before: the fleet host's AI decision (a system prompt, the
rule and its facts: about 1 KB), the data seller's summary (about 1 KB) and the skill base's plan
for video-cut (5 clips at most, 30 scenes and 181 loudness values each, a 300-character request:
under 10 KB). All three pin 0.015 USDC and refuse any other amount before signing, so a body that
grew past one unit would be refused, never overpaid.

**What is left (COMPUTED):** for **ordinary code** one unit is about 250 000 tokens (3.5 to 4 bytes
per token, ESTIMATED), so a call costs RedPill about 0.075 $ per MB with Flash (0.35 $ with GLM-5.3)
for 0.015 (0.05) USDC earned per MB: about 5 to 7 times what was paid. **An adversary does not send
ordinary code:** text that tokenizes densely (digits split one by one, rare characters) comes close
to one token per byte, so one unit (0.015 USDC) can still cost about 0.30 $ with Flash (1 M tokens;
≈ 1.40 $ for 0.05 USDC with GLM-5.3): **about 20 times what was paid per unit, the same worst case
as before the price by size** (ESTIMATED). The price by size only helps with ordinary use. What
bounds the total is the daily provider budget (below) **together with the spend limit set in
RedPill's dashboard**; a higher price per unit is the team's choice.

### Provider budget

A **daily budget of provider cost**, in dollars per UTC day (`PROVIDER_DAILY_BUDGET_USD`, 20 by
default, ≈ 2 000 usual Flash calls), is a safety net next to the spend limit set in RedPill's own
dashboard (a team task: that limit is the real stop; this one keeps the gateway's answer clear):

- before a call is forwarded, its cost is **estimated from its size as an upper bound**: one input
  token per sealed byte (a byte-level tokenizer never makes more), at most one context window of
  1 048 576 tokens, plus the 8 192 output tokens the gateway allows (a 1 MB call: ≈ 0.31 $ with
  Flash; a 12 MB call: ≈ 0.32 $ with Flash, ≈ 1.50 $ with GLM-5.3); for ordinary code the hold is
  about 4 times the real cost, so calls in flight can never take more than the budget;
- the estimate is **held** in one synchronous step (check and hold together), so calls at the same
  time cannot all pass a budget that has room for one only; when RedPill answers, the hold becomes
  the real cost from its token counts (**the estimate when the answer has no readable usage**);
- **a failed call RedPill may have billed counts its estimate**, although the caller pays nothing:
  a timeout after the request was sent (`504`), a `200` too large or not JSON, a `5xx`. Only a call
  that never left (connection refused, no route, no name) or a refusal RedPill does not bill (`402`,
  `429`, another `4xx`) gives its hold back. So calls made to fail cannot drain RedPill outside the
  budget;
- a call whose estimate would pass the budget even alone gets an **inner `503`** with the reason
  (not charged: no receipt, its credit units given back, its x402 payment released); when only the
  holds of calls in flight fill the day, the inner `503` carries **`Retry-After: 10`** and "try
  again shortly" (room comes back as they settle), and packs are still sold;
- once the day's real cost reaches the budget, every paid route answers an **outer `503`** (no
  `Retry-After`) with the reason, before any payment is looked at, and `POST /v1/credits` sells no
  pack, until 00:00 UTC. The bridge shows the reason to its client (`the gateway refuses to serve:
  this gateway's daily model budget (20.00 $ of provider cost) is spent: …`).

**`POST /v1/messages/count_tokens`** (the coding assistant sizes its context with it) is never sent
to any machine: the bridge answers it with a local **estimate**, `{ "input_tokens": n }`, on the
high side on purpose (the UTF-8 bytes of the JSON of `system`, `messages`, `tools`, `tool_choice`,
`thinking`, divided by 3; 1 600 tokens per image; a base64 file counts its decoded bytes divided by
3). Nothing is verified, paid, sealed or counted as sent.
