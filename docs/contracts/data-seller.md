# The data seller (`enclave/data-seller`, role `data-seller`)

Spec S6 § 2 ter: "*Launch an agent that sells a Hedera price snapshot to other agents for 0.02 USDC a
call, and pays for its own AI.*" It runs in **its own admitted machine** built on the enclave kit
(like the gateway): keys born in memory, `/attestation`, the operator's 25 HBAR, `ledger-<agent>`
created by its own first transaction, admission on `EnclaveRegistry` for the role `data-seller`, its
operator named by its key, its ERC-8004 identity (its `agentWallet` is its account, its x402
`payTo`, I16). Testnet only. **Data, not advice.**

## Routes

| Route | Paid | What |
|---|---|---|
| `GET /v1/snapshot` (and `POST`, body ignored) | x402 `exact` on the request | one signed snapshot; the receipt in the `x-receipt` header |
| `POST /sealed/v1`, inner path `/v1/snapshot` | x402 `exact` on the outer request | the same snapshot, sealed (COMMON.md "Sealed HTTP"); the receipt in the inner response |
| `GET /v1/snapshot/status` | free | the price now, whether it sells and why not, the last balance, the price changes, the sales, the AI summaries bought |
| `GET /attestation`, `GET /health`, `GET /.well-known/agent-registration.json`, `POST /attestation/renew` | free | the kit's |

**Payment.** Circle USDC `0.0.429274` on `hedera:testnet`, scheme `exact`, `payTo` = the machine's
account, 0.02 USDC (`20000` base units) unless the adaptive price moved it (the 402 always names the
price of now). Every 402 declares `extensions.bazaar` (the Bazaar lists the resource). The kit's
payment gate verifies, then the snapshot is read and signed, then the payment is settled; a payment
is never served twice (reserved before `/verify`, burnt at the first settlement, settled ids
remembered). A payment for another amount does not match the requirements: 402 again, nothing read.

**Buyers at the same moment share one snapshot.** A paid call whose payment is verified while
another one's snapshot is being read gets that same snapshot (the same facts, summary and
signature, `takenAt` of when it was read): 50 buyers at once make 4 relay reads, not 200. The
shared step is the reads and then the summary (which may wait up to 25 s for an AI summary being
bought), so a buyer who joins late gets facts whose `takenAt` is up to about 25 s before its own
payment (reads started up to about 35 s before: the 10 s read timeout plus that wait). Each
still pays its own 402, settles its own payment and gets its own receipt and revenue line; an
unpaid call or a bad payment never reaches the snapshot. Nothing is kept once served: the next
call after it reads the chain again (`enclave/data-seller/test/seller.test.ts`, "buyers at the
same moment share one snapshot in flight").

**Refusals (nothing charged).** `503` before the admission; `503` with the reason when the adaptive
price has stopped the sales (`"stopped selling: its USDC balance (…) is under … USDC …"`); `503`
`{"error":{"message":"no fact could be read on Hedera right now; nothing was charged"}}` when every
fact is missing.

## The answer (`hedera-defi-snapshot`, version 1)

Signed by the machine's in-memory key: `signature` is EIP-191 (`personal_sign`) over the UTF-8 bytes
of the sdk canonical JSON of every other field (`signDocument` / `verifyDocument` of
`@am/enclave-kit`); the signer must be `seller.address`, a key admitted now for `data-seller`.
Numbers are decimal strings or integers (canonical JSON has no float).

```json
{
  "v": 1,
  "type": "hedera-defi-snapshot",
  "network": "hedera-testnet",
  "chainId": 296,
  "seller": { "address": "0x…", "account": "0.0.7019029", "role": "data-seller", "agentId": "212" },
  "takenAt": "2026-12-04T10:00:00.000Z",
  "facts": {
    "chainlinkHbarUsd": {
      "status": "ok", "usd": "0.0502", "updatedAt": "2026-12-04T09:56:00.000Z", "ageSeconds": 240,
      "maxAgeSeconds": 10800, "reason": null,
      "source": { "contract": "0x59bc155eb6c6c415fe43255af66ecf0523c92b4a", "call": "latestRoundData()", "decimals": 8 }
    },
    "supraHbarUsd": {
      "status": "ok", "usd": "0.050095", "updatedAt": "2026-12-04T09:50:00.000Z", "ageSeconds": 600,
      "maxAgeSeconds": 10800, "reason": null,
      "source": { "contract": "0x6cd59830aad978446e6cc7f6cc173af7656fb917", "call": "getSvalue(uint256)", "pair": 432 }
    },
    "oracleGap": { "bps": 20, "reason": null },
    "saucerswapV2": {
      "status": "ok", "amountIn": "1", "tokenIn": "0.0.5449", "tokenOut": "0.0.15058",
      "hbarOut": "0.42553191", "impliedHbarUsd": "2.35000003", "reason": null,
      "source": { "contract": "0x00000000000000000000000000000000001535b2", "call": "quoteExactInput(bytes,uint256)", "path": "0x…1549000bb8…3ad2" }
    },
    "saucerswapV1": {
      "status": "ok", "amountIn": "1", "tokenIn": "0.0.5449", "tokenOut": "0.0.15058",
      "hbarOut": "0.394", "impliedHbarUsd": "2.53807107", "reason": null,
      "source": { "contract": "0x0000000000000000000000000000000000004b40", "call": "getAmountsOut(uint256,address[])", "path": "0x…1549…3ad2" }
    },
    "poolVsMarket": { "ratio": "46.81", "venue": "v2", "reference": "chainlink", "reason": null },
    "v1VsV2": { "gapBps": 740, "moreHbar": "v2", "reason": null }
  },
  "summary": {
    "text": "On Hedera testnet the oracles put HBAR near 0.0502 USD while the SaucerSwap V2 pool prices it about 46.8 times higher.",
    "source": "ai",
    "model": "deepseek/deepseek-v4.1-flash-1017",
    "writtenAt": "2026-12-04T09:55:00.000Z",
    "factsAt": "2026-12-04T09:55:00.000Z",
    "receiptHash": "0x…",
    "fallbackReason": null
  },
  "notice": "Hedera testnet measurements, read on chain by a sealed machine. Data, not advice.",
  "signature": "0x…"
}
```

**Facts.**
- `chainlinkHbarUsd`, `supraHbarUsd`: `status` `ok`, `stale` (older than `maxAgeSeconds`, 3 h by
  default: the value is still given, as read) or `missing` (`usd`, `updatedAt`, `ageSeconds` null and
  `reason`: `"the read timed out"`, `"the oracle returned no price"`, `"the contract reverted"`,
  `"the read failed: no JSON-RPC relay answered"`, `"the read failed …"`).
- `saucerswapV2`, `saucerswapV1`: what 1 SaucerSwap test USDC (`0.0.5449`, not Circle's) buys in
  WHBAR (`0.0.15058`); `impliedHbarUsd` is the test USDC per HBAR the quote implies. A missing quote
  names its cause: `"the contract reverted"`, `"the venue quoted nothing"` (a zero quote), `"the read
  failed: no JSON-RPC relay answered"` or `"the read timed out"` (a relay outage is never blamed on
  the venue).
- `oracleGap.bps`: |Supra − Chainlink| / Chainlink, both `ok` only.
- `poolVsMarket.ratio`: the pool's HBAR price over the oracle's (≈ 47 on testnet: the test pools
  price HBAR far above the market). `venue` V2 first, `reference` Chainlink first, Supra when
  Chainlink is not `ok`.
- `v1VsV2.gapBps`: |V1 − V2| / V2 on the HBAR out; `moreHbar` the venue that gives more.
- **Nothing is ever invented:** a number derived from a price that is not `ok` is null, with the
  reason. Every read is bounded (10 s by default) and goes through the keyless relays (Hashio, the
  encrypted backup, thirdweb).

**Summary.** One factual sentence, 200 characters at most.
- `source: "ai"`: bought from our gateway in x402 (0.015 USDC, sealed `/v1/chat/completions`,
  gateway key and HPKE key read on `EnclaveRegistry`, I16 checked before signing), at most once per
  window (15 min) and reused (`factsAt` says which snapshot it described), AI spending capped per UTC
  day (0.36 USDC). "Data, not advice" is checked three ways, and a summary that fails any of them is
  refused (its cost line stays): (1) no advice, evaluative or imperative wording (buy, sell, hold,
  should, recommend, opportunity, arbitrage, swap, route, capture, deal, steal, attractive, good,
  worth, favorable, upside, load up, you, traders, could…), no link, code or instruction words;
  (2) every number in the sentence is one of the facts sent to the model, rounded or cut, or a plain
  conversion of one (basis points as a percent, an age in minutes or hours, the snapshot's date and
  time), and the only `0.0.x` ids it may name are the two tokens; (3) the comparisons keep the facts'
  direction (the pools give N times *fewer* HBAR than the oracle implies when `ratio` is above 1; the
  venue said to give more HBAR is `v1VsV2.moreHbar`).
- `source: "numbers"`: built from the facts by the machine; `fallbackReason` says why (no gateway,
  not enough USDC yet, the AI summary refused, the day's AI budget spent, a purchase in progress…).

## The receipt

The sdk receipt (EIP-712, docs/contracts/receipts.md) with `role: "data-seller"`, `skillVersion:
""`, `payer` the payer's EVM address, `amount` the price paid, `payment` the settlement transaction
(dash form), `responseHash` = sha256 of `JSON.stringify(answer)`, `gpuCheckHash` 32 zero bytes, and
`requestHash`:
- sealed: sha256 of the inner request's plaintext (the kit's);
- in the clear: sha256 of the UTF-8 text `"GET /v1/snapshot"` (or `"POST /v1/snapshot"`).

In the clear, `x-receipt` = base64url of the signed receipt's JSON (`{ receipt, signer, signature }`).

## The books (`ledger-<agent>`, written by the machine's own account)

- `hbar-fee`: the operator's 25 HBAR, once (they pay every later HCS fee; the facilitator pays the
  x402 fees). Not written on testnet so far (5/12): the deployed images look for that funding with
  an `order=asc` mirror-node query and no time bound, which testnet's mirror node answers with an
  empty page; since PR #97 the kit starts at the account's creation (`findFunding`,
  `enclave/kit/src/hedera.ts`), for the next images;
- `revenue`: one per paid call, by its receipt hash, `counterparty` = the payer's account (for the
  I12 classification);
- `usdc-cost`: one per AI summary bought, by the gateway's receipt hash, `counterparty` = the
  gateway's account (also when its text was refused);
- `offchain-cost`: the VM at Phala, declared each day (`VM_COST_MICRO_USD_PER_DAY`).
- `service-change`: one per change of its price, stop or resume (no money moves; below, "The
  adaptive price").

A sale (0.02 USDC from `0.0.8001`):

<!-- schema: LedgerLineMessageSchema -->
```json
{
  "v": 1,
  "type": "ledger-line",
  "line": {
    "kind": "revenue",
    "amount": "20000",
    "asset": "USDC",
    "counterparty": "0.0.8001",
    "txId": "0.0.7000-1796378401-000000042",
    "receiptHash": "0x3f0c2a64e7e5b1a8b0f4a1d7c2e9b8a6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0",
    "at": 1796378400
  }
}
```

An AI summary bought from the gateway (`0.0.7019500`):

<!-- schema: LedgerLineMessageSchema -->
```json
{
  "v": 1,
  "type": "ledger-line",
  "line": {
    "kind": "usdc-cost",
    "amount": "15000",
    "asset": "USDC",
    "counterparty": "0.0.7019500",
    "txId": "0.0.7000-1796378402-000000043",
    "receiptHash": "0x9a8b7c6d5e4f30211203f4e5d6c7b8a9f0e1d2c3b4a5968778695a4b3c2d1e0f",
    "at": 1796378400
  }
}
```

## The adaptive price

The machine reads its own Circle USDC balance every 5 minutes. Armed by its first sale (a machine is
born with no USDC):
- under the floor (0.015 USDC, one AI summary): the price goes up by 0.005 USDC per check, up to the
  cap (0.05 USDC);
- at or above the floor: back down by one step per check, to 0.02 USDC;
- with `STOP_BELOW` set: at the cap and under it, the sales stop (503 with the reason) until the
  balance is back at the floor.
A caller can never lower the price. Each change is written on `ledger-<agent>` as a
`service-change` line (since 4/12; [`hcs-messages.md`](hcs-messages.md)): the new price, the old one,
the route and a reason code (`balance-under-floor` for a raise, `balance-under-stop` for a stop,
`balance-at-floor` for a drop or a resume); no money moves, so a reader never adds it to the revenue or
the costs. The list of changes, with the balance read, is also in `GET /v1/snapshot/status`, and the
price actually paid is on each revenue line.

A raise from 0.02 to 0.025 USDC:

<!-- schema: LedgerLineMessageSchema -->
```json
{
  "v": 1,
  "type": "ledger-line",
  "line": {
    "kind": "service-change",
    "amount": "25000",
    "asset": "USDC",
    "counterparty": null,
    "txId": null,
    "receiptHash": null,
    "at": 1796378700,
    "event": "price-raised",
    "service": "/v1/snapshot",
    "previousAmount": "20000",
    "reason": "balance-under-floor"
  }
}
```

## Settings (all measured in the compose)

`GATEWAY_URL`, `SNAPSHOT_PRICE`, `PRICE_STEP`, `PRICE_CAP`, `BALANCE_FLOOR`, `STOP_BELOW`,
`BALANCE_CHECK_MS`, `SUMMARY_MODEL`, `SUMMARY_PRICE`, `SUMMARY_WINDOW_MS`, `AI_DAILY_CAP`,
`READ_TIMEOUT_MS`, `CHAINLINK_MAX_AGE_S`, `SUPRA_MAX_AGE_S`, `COSTS_FLUSH_MS`, `SITE_URL` (see
`enclave/data-seller/src/env.ts`), with the kit's. The compose builder:
- passes encrypted only the kit's optional secrets (`PUBLIC_URL` when not known in advance,
  `HEDERA_JSON_RPC_BACKUP_URL`, `MACHINE_OPERATOR`); any other name in `secrets` is refused, so no
  measured setting can leave the compose hash;
- accepts in the clear only the keyless public relay (Hashio or thirdweb) for `HEDERA_JSON_RPC_URL`
  and the public testnet mirror for `MIRROR_NODE_URL`; a keyed relay is only the encrypted backup;
- refuses any other URL setting with credentials, a query, a key word or a long opaque path segment
  (an API key in the path).

```sh
cp enclave/data-seller/deploy/data-seller.example.json enclave/data-seller/deploy/data-seller.json  # fill the TODOs
node enclave/data-seller/src/cli/compose.ts --config enclave/data-seller/deploy/data-seller.json --out out/data-seller
docker buildx build --platform linux/amd64 -f enclave/deploy/docker/machine.Dockerfile \
  --build-arg PACKAGE=@am/data-seller --build-arg ENTRY=enclave/data-seller/src/main.ts \
  -t <registry>/sealcell-data-seller:0.1.0 --push .
node enclave/deploy/src/cli/admit.ts --machine https://<machine> --role data-seller --vm-size tdx.small --route C --dry-run
```

## Discovery: its public URL (4/12)

The machine's public URL is its `PUBLIC_URL`. It is published three ways, and read without ever
being fetched by us:

- **its ERC-8004 registration file** (`/.well-known/agent-registration.json`, `dataSellerServices`):
  `x402` = `<PUBLIC_URL>/v1/snapshot`, `x402-sealed`, `tee-attestation`, and `web` =
  `<SITE_URL>/data-seller` (its page on our site, how to buy); its `agentURI` on the identity
  registry is `<PUBLIC_URL>/.well-known/agent-registration.json`, so the URL is on chain too;
- **its `machine-proof` message** on the `machines` topic, field `publicUrl` (optional,
  hcs-messages.md). Written by the admission (`admit.ts`, `machineProofMessage`) from the `--machine` URL it reads
  `/attestation` from, when `publicMachineUrl` accepts it (since PR #51; every `machine-proof` on
  testnet carries one); the discovery files also take `--data-seller-url`. The indexer gives
  it in `/api/machines` (`publicUrl`, validated, never fetched), and the site's `/data-seller` page
  shows it with the buying example below;
- **the discovery files** (`services/well-known`): the UCP profile's paid routes list
  `GET <url>/v1/snapshot` (`resource: "data-seller"`); the URL is `--data-seller-url`, or read from
  our API's `/api/machines`. The domain's ERC-8004 file does **not** list it: the seller has its own
  identity and agentWallet (I16), and its own registration file (above) names its `x402` route.

Only a public https URL is listed (sdk `publicMachineUrl`: a public DNS host name, no special-use
name such as `localhost`, `.local`, `.internal`, `.test`, `.example`, no user, query, fragment or
`@`); the machine warns at start when its `PUBLIC_URL` is not one.

## Buying a snapshot (another agent)

```sh
curl -i https://<machine>/v1/snapshot          # 402: PAYMENT-REQUIRED (base64 JSON), the same JSON in the body
# sign the x402 exact payment (Circle USDC, payTo = the machine's account), then:
curl -s https://<machine>/v1/snapshot -H "PAYMENT-SIGNATURE: <base64 payload>"
```

Before paying, a careful buyer checks I16 with the role `data-seller`: the `payTo` is a key admitted
now on `EnclaveRegistry` for `data-seller` and the `agentWallet` of the identity its
`/attestation` names (`checkPayTo` of the sdk accepts the role).
