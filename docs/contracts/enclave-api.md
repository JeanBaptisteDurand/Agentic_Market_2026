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
  1 MB (+ 16 KB of wrapping) by default (`MAX_SEALED_BYTES`: the gateway, the fleet host); a skill
  machine whose manifest takes large files declares more (`MachineConfig.maxSealedBytes`, from
  `permissions.maxInputBytes` in base64 plus the envelope, 64 MiB at most: video-cut ≈ 42 MB; see
  [`skill-machine.md`](skill-machine.md) § 3).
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

After a settled x402 payment (and the receipt and its revenue line), the kit calls the route's
`settled(request, { payer, amount, transaction, receipt })` hook once, if the route has one (a
skill's split); the hook never changes the answer.

- Outer errors (in the clear, JSON `{ "error": "…" }`), for the envelope only:
  - `400`: cannot open (sealed for another key, altered), malformed inner request, or **a replay**
    (`"this sealed request was already served"`: a message answered once is never served again);
  - `402`: payment required, the x402 v2 requirements in the `PAYMENT-REQUIRED` header and the
    body; the client pays with `PAYMENT-SIGNATURE` (or `X-PAYMENT`) **on the same outer request**
    and retries, with the same sealed bytes or new ones (a 402 does not count as served);
    `X-Credit-Refused` says why a credit token was not used;
  - `408`: the body arrived slower than the machine's least pace (`MachineConfig.sealedBodyPace`,
    default 10 s of grace then 256 KiB/s: a 45 MB body may take ≈ 3 min at most); the read is cut
    off and its `maxConcurrentSealed` slot freed, so a few trickling connections cannot hold them all;
  - `413`: over the machine's limit (`{ "error": "request too large (<n> bytes at most)" }`);
  - `503`: the machine refuses to serve: not admitted yet, the gateway's model provider not
    verified now (I2), payments unavailable, or busy (`MachineConfig.maxConcurrentSealed`: more
    sealed requests held at once than it allows, refused before the body is read, `Retry-After: 5`;
    a skill machine with a limit above 1 MB allows its worker's queue plus 3; a 1 MB one, no bound).
- No streaming through the seal in v1: the bridge asks for a complete answer and re-emits SSE.

### Receipts (I9)

Every served paid call carries the machine's receipt (EIP-712 `Receipt`, docs/contracts/receipts.md),
signed by the admitted key, and one ledger line (its hash only) on the machine's `ledger-<agent>`
topic. `requestHash` = sha256 of the exact inner plaintext bytes; `responseHash` = sha256 of
`JSON.stringify(inner.body)`; on the gateway `gpuCheckHash` = sha256 of the canonical JSON of the
model attestation (below, without its signature); `payment` = the x402 settlement transaction
id, or `credit:<pack id>` for a call served from a pack.

<!-- schema: SignedReceiptSchema -->
```json
{
  "receipt": {
    "version": 1,
    "role": "inference",
    "skillVersion": "",
    "payer": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
    "amount": "15000",
    "payment": "credit:3f0c1e2a9b8d7c6e5f4a3b2c1d0e9f8a",
    "requestHash": "0xed7f4ec22029c196219091282677a96fbf25592738dd460fb2460d3a3c590a43",
    "responseHash": "0xbb5c7bd53c64af187b660d8ae131d5ea5be76d33c2c6e69ca41261ddffe6bf50",
    "gpuCheckHash": "0x0000000000000000000000000000000000000000000000000000000000000000",
    "timestamp": 1796900000,
    "nonce": "0x0dafb07e98454f104f07b4814202d0c95c6574f4ef46810168e0cfb746cc083d"
  },
  "signer": "0x730bba28959fb38f3c52a6bd33802d7e6663a2dd",
  "signature": "0x12855c11999adb7310974732a96592f2ff8b8bacae8a6c68409b6588dbf0d8e77adc6700805723b95767426706b43007b7e64a2f86b853d2b329f45cec3510f51b"
}
```

### x402 on Hedera

`exact` scheme of `@x402/hedera` 2.33.0, network `hedera:testnet`, asset Circle USDC
`0.0.429274`, `payTo` = the machine's own account (the hollow account its key completed),
`extra.feePayer` = the facilitator's account, and the `bazaar` discovery extension in every 402.
Facilitators in order (env `FACILITATOR_URLS`): Blocky402, `https://x402.org/facilitator`,
`https://testnet.facilitator.launa.dev`; one that fails goes to the end. A settlement that fails
answers 402 and neither the result nor a receipt. A payment settles once (Hedera refuses a
duplicate transaction), so it cannot buy two packs.

## The gateway (role `inference`)

### `GET /v1/models`

```json
{ "object": "list", "has_more": false, "data": [
  { "id": "deepseek/deepseek-v4.1-flash-1017", "object": "model", "type": "model", "display_name": "DeepSeek V4.1 Flash", "owned_by": "redpill", "default": true,
    "pricing": { "currency": "USDC", "asset": "0.0.429274", "pack": { "requests": 10, "price": "0.15" }, "perCall": "0.015" } },
  { "id": "z-ai/glm-5.3", "object": "model", "type": "model", "display_name": "GLM-5.3", "owned_by": "redpill", "default": false,
    "pricing": { "currency": "USDC", "asset": "0.0.429274", "pack": { "requests": 10, "price": "0.50" }, "perCall": "0.05" } } ] }
```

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

Body `{ "model": "<id>" }` (empty: the default model), 4 KB at most. Price: 0.15 USDC (10
requests, DeepSeek V4.1 Flash) or 0.50 USDC (10 requests, GLM-5.3). The provider is checked
before the payment (I2: `503`, nothing charged). Answer, once the payment settled:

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
  issuedAt, expiresAt }` (7 days).
- It rides in the inner header `x-credit-token`. Bound to the payer: every receipt of the pack
  names the payer. Proof of possession: `x-credit-proof` = the payer's EIP-191 signature over
  `sealcell credit v1\n<pack id>\n<sha256 of JSON.stringify(inner body)>`; a proof by another key
  is refused, and with `CREDIT_PROOF=required` (the default) a token without proof too
  (`optional` accepts a bare token: only for a client that cannot sign).
- Refused tokens (forged, of another machine, expired, for another model, used up) fall back to
  x402 (`402` with `X-Credit-Refused`). A call that fails (inner status ≥ 400) gives its request
  back to the pack.

### Inner `POST /v1/chat/completions` (OpenAI format) and `POST /v1/messages` (Messages API format)

- `model`: one of `/v1/models` (absent: the default); anything else is an inner `400` before any
  payment. Paid by a credit token, else one x402 payment per call (0.015 or 0.05 USDC).
- Forwarded to RedPill (`REDPILL_BASE_URL`, measured in the compose; key `REDPILL_API_KEY`,
  encrypted env) only on the TLS channel pinned by the verified attestation, only while that
  verification is fresh (I2: else `503` and not one byte forwarded). `stream` forced to false,
  `max_tokens` capped at 8 192, one completion only (`n`, `best_of`, `logprobs`, `top_logprobs` removed), the client's `provider` field removed; for `/v1/messages` only
  `anthropic-version` and `anthropic-beta` are forwarded, printable ASCII only.
- RedPill's receipt (`x-receipt-id`) is verified before answering (`RECEIPT_AUDIT=sync`); a
  receipt missing or not verified gives `502`, nothing charged, and the provider is verified again
  before the next call.
- 20 paid calls in flight per payer (`429` beyond), 120 s per call (`504`).
- The model's cost (RedPill's token prices) is counted and declared once a day on the ledger as
  an `offchain-cost` line, as the VM's daily cost is.
