# HCS messages

The messages of our HCS topics (spec S1 § 5). Schemas in `@am/sdk`: one per topic
(`MachinesTopicMessageSchema`, `SkillsTopicMessageSchema`, `VerifyReportMessageSchema`,
`LedgerLineMessageSchema`, `JournalMessageSchema`, `OrderMessageSchema`) and `HcsMessageSchema`
for all our typed messages.

| Topic | Created by | Writer (submit key) | Messages |
|---|---|---|---|
| `machines` | platform | platform or verifier | `machine-proof`, `machine-verdict` |
| `skills` (HCS-2 directory) | platform | platform | HCS-2 `register`, `update`, `delete`, with our `skill` record; `rewards-epoch` (the creators' pool, not HCS-2) |
| `verify` | platform | verifier | `verify-report` |
| `ledger-<agent>` (one per sealed agent) | the machine itself (its first transaction) | the machine key | `ledger-line` |
| `journal-<agent>` (one per night agent) | the host, with the agent key (its first transaction) | the agent key | `born` (always first), `decision`, `action`, `refusal`, `alert`, `order-ack`, `approval-request`, `error` |
| `orders-<agent>` | `fleet_launch`, owner wallet | the owner | `set-rules` (always first), `pause`, `resume`, `stop`, `test-vault`, `test-sentinel` |

## Writing and reading

- **Writing:** validate, then write the canonical JSON bytes (sorted keys, no spaces, UTF-8):
  `encodeHcsMessage(schema, message, { singleChunk })`. Our typed messages carry `v: 1`
  (format version) and `type`, which says what the message is (`pause`, `decision`,
  `ledger-line`…), with its fields beside it. The panel's mirror-node fallback reads the
  `orders` and `journal` messages by that top-level `type` (and `decision`, `reason`, `text`).
- **Size:** one HCS chunk holds 1024 bytes. A `ledger-line` must fit in one chunk
  (`singleChunk: true`; a line is about 300 bytes). Larger messages (a machine proof, a long
  `set-rules`) are split by the Hedera SDK into chunks (20 by default; raise `setMaxChunks`).
- **Reading:** the mirror node returns one message per chunk, in base64, with `chunk_info`.
  `mirror.readTopic(topicId, { afterTimestamp })` joins the chunks and returns whole messages
  oldest first, each with `sequenceNumber` (the **first** chunk's number: the number other
  messages refer to), `consensusTimestamp` (the last chunk's) and `bytes`. Decode with
  `decodeHcsMessage(schema, bytes)`, which never throws. Resume with
  `afterTimestamp: result.resumeAfter` and dedupe by `sequenceNumber` (a message cut by the end
  of a page is read again from its first chunk).
- **HCS is public and permanent:** never a first name, an e-mail address or an IP address.
- **Reasons** written by an AI are filtered by the writer before sending (`filterReason`: 200
  characters, no link, no code, no instruction words), and the schemas refuse an unfiltered
  one; readers filter again before showing them, for display only.

## `machines`

`machine-proof`: the raw Intel proof of a machine (several chunks). `machine-verdict`: the
result of its admission, pointing to the proof by sequence number.

| Field | Meaning |
|---|---|
| `role` | `inference`, `fleet-host`, `verifier`, `data-seller` or `skill:<id>` |
| `address` | the machine key's EVM address (lowercase): its account, its receipt signer |
| `hpkePublicKey` | its X25519 HPKE public key (32 bytes) |
| `composeHash` | sha256 of the app-compose the machine runs, which RTMR3 measured (on Phala, Phala's own app-compose around our docker compose file) |
| `quote` | the TDX quote, base64 |
| `eventLog` | optional: base64 of the dstack event log JSON (may go in a second message) |
| `osImage` | `dstack-0.6.6` (I14) |
| `vmSize` | the Phala size (`tdx.small`): RTMR0 depends on it |
| `publicUrl` | optional (since 4/12; older proofs lack it): the machine's public URL, its `PUBLIC_URL` (e.g. the data seller's, whose paid route is `GET <publicUrl>/v1/snapshot`). Written by the admission (`admit.ts`, `machineProofMessage`): the `--machine` URL when `publicMachineUrl` accepts it, left out otherwise; readers accept its absence. https, a public DNS host name (no special-use name such as `localhost`, `.local`, `.internal`), no user, query, fragment or `@`, no trailing slash, 200 characters at most (sdk `publicMachineUrl`, `PublicMachineUrlSchema`). Discovery only: the indexer reads it from the newest proof of the (key, role), shows it in `/api/machines` and **never fetches it** |
| `imageId`, `route` (`A` on chain, `C` our verifier), `verdict` (`admitted`, `refused`), `reason`, `expiresAt` (unix seconds), `admissionTxId` (null in every verdict so far: `admit.ts` writes null), `proofSequence` | the verdict |

<!-- schema: MachinesTopicMessageSchema -->
```json
{
  "v": 1,
  "type": "machine-verdict",
  "role": "inference",
  "address": "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  "imageId": "0x2222222222222222222222222222222222222222222222222222222222222222",
  "route": "A",
  "verdict": "admitted",
  "expiresAt": 1797066000,
  "admissionTxId": "0.0.7019001-1796374800-000000001",
  "proofSequence": 41
}
```

## `skills` (HCS-2)

The directory of skills, readable by other agents, in the HCS-2 format (HOL standard:
`p`, `op`, `t_id`, `uid`, `metadata`, `m` ≤ 500 characters). Topic memo: `hcs-2:0:86400`
(`SKILLS_TOPIC_MEMO`: indexed, every message counts). Our record goes in an extra field,
`skill`, which HCS-2 readers ignore.

- `register`: a new skill version. `update`: a status change; `uid` is the sequence number of
  the `register` message. `delete`: removes an entry (`uid`).
- `skill`: `id`, `version`, `manifestHash`, `packageHash`, `imageId` (null for a local skill),
  `price` (Circle USDC base units, as in `SkillRegistry`), `split` (basis points), `creator`
  (EVM address), `status` (`pending`, `verified`, `flagged`, `rejected`, `revoked`), `reportHash`,
  `txId` (the `publish` or `setStatus` transaction).
- `t_id` (required by HCS-2) is the topic the entry points to. **Proposed (to confirm by E):**
  the skill's `ledger-<skill>` topic once its machine exists (re-pointed with `update` when a
  new machine replaces it); before that, the `verify` topic.

<!-- schema: SkillsTopicMessageSchema -->
```json
{
  "p": "hcs-2",
  "op": "update",
  "uid": "12",
  "t_id": "0.0.7019022",
  "m": "video-cut 1.0.0 verified",
  "skill": {
    "id": "video-cut",
    "version": "1.0.0",
    "manifestHash": "0x3333333333333333333333333333333333333333333333333333333333333333",
    "packageHash": "0x4444444444444444444444444444444444444444444444444444444444444444",
    "imageId": "0x5555555555555555555555555555555555555555555555555555555555555555",
    "price": "50000",
    "split": { "creator": 8500, "operator": 1000, "platform": 500 },
    "creator": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
    "status": "verified",
    "reportHash": "0x6666666666666666666666666666666666666666666666666666666666666666",
    "txId": "0.0.7019001-1796380000-000000004"
  }
}
```

## `verify`

One message per verification report (spec S5 § 8): `skill`, `version`, `status` (`verified`,
`flagged`, `rejected`), `reportHash` (sha256 of the JSON report, also given to `setStatus`),
`reportUrl`, `measuredImageId` (the image the verifier built from source, I13), `measuredPackageHash`,
`findings` (`network`, `reads-outside-in`, `obfuscated-code`, `secrets`), `setStatusTxId`.

<!-- schema: VerifyReportMessageSchema -->
```json
{
  "v": 1,
  "type": "verify-report",
  "skill": "trapped-demo",
  "version": "1.0.0",
  "status": "flagged",
  "reportHash": "0x7777777777777777777777777777777777777777777777777777777777777777",
  "reportUrl": "https://example.org/reports/trapped-demo-1.0.0.json",
  "measuredImageId": "0x8888888888888888888888888888888888888888888888888888888888888888",
  "measuredPackageHash": "0x9999999999999999999999999999999999999999999999999999999999999999",
  "findings": ["network", "reads-outside-in"],
  "setStatusTxId": "0.0.7019001-1796380100-000000000"
}
```

## `rewards-epoch` (on the `skills` topic, added 5/12)

One message per epoch of the creators' pool ([`docs/tokenomics.md`](../tokenomics.md)): epoch 1
was written under rule v1 (skills only); since December 5 the script writes rule v2 (skills **and**
agent templates, below). Written by the platform account with `node ops/scripts/rewards-epoch.ts --send`, right after the
payout transfer (or alone when nothing is paid). It is not an HCS-2 operation (no `p`, no `op`):
HCS-2 readers and the indexer's skill directory skip it. Schema: `RewardsEpochMessageSchema` in
`ops/src/rewards/message.ts` (to move to `@am/sdk` if another lane reads it); canonical JSON, in
several HCS chunks when long. A reader counts only the messages the platform account paid for.

| Field | Meaning |
|---|---|
| `epoch` | 1 + the highest epoch already on the topic |
| `from`, `to` | the window, consensus timestamps, `[from, to)`: `from` is the previous epoch's `to` (for epoch 1, the topic's first message); a revenue line counts in the epoch whose window holds its consensus timestamp |
| `rule` | `v1` (this table and the example below); `v2` adds the fields listed after the example |
| `token`, `platform` | Circle USDC `0.0.429274`; the platform account that pays |
| `pool` | `balance` (the platform's Circle USDC when planned), `reserve`, `shareBps`, `cap`, `amount` = min(cap, (balance − reserve)⁺ × shareBps / 10 000), `paid`, `remainder` = amount − paid (stays with the platform). Base units (6 decimals), strings |
| `skills` | every skill ever published on `SkillRegistry`, by id: its latest `version` and `status`, `creator` (`creatorOf`) and its `creatorAccount`, `votes` and `averageRatingX100` (`ReceiptVotes`), `paidCalls` (settled `revenue` lines of its machines in the window, the creator's own payments left out), `weight` = votes × averageRatingX100 × paidCalls when eligible, else 0, `share` = amount × weight / total weight (rounded down), `recipient` (null when not paid), `excluded` (null when paid) |
| `excluded` | `flagged`, `not-verified`, `no-paid-call`, `no-vote` (no weight); `ours` (the creator is one of our accounts), `no-creator-account`, `usdc-not-receivable` (weighted, its share stays in the pool) |
| `payouts` | one line per paid account (its skills summed), ascending: exactly the credits of the transfer |
| `transferTxId` | the HTS transfer (memo `sealcell rewards-epoch <epoch> from <from>`), null exactly when `payouts` is empty |

The schema checks that `paid` is the sum of the payouts and `paid + remainder = amount`, and that
`from` is before `to`.

The example below is a rule v1 message; it stays valid (`RewardsEpochMessageSchema` still parses
it, and epoch 1 on the topic is one). A reader tells the two rules apart by `rule`.

<!-- ops schema: RewardsEpochMessageSchema -->
```json
{
  "v": 1,
  "type": "rewards-epoch",
  "epoch": 2,
  "rule": "v1",
  "from": "1796427302.948771104",
  "to": "1796486400.000000000",
  "token": "0.0.429274",
  "platform": "0.0.11735479",
  "pool": {
    "balance": "4000000",
    "reserve": "0",
    "shareBps": 5000,
    "cap": "5000000",
    "amount": "2000000",
    "paid": "1687500",
    "remainder": "312500"
  },
  "skills": [
    {
      "id": "pdf-summary",
      "version": "1.0.0",
      "status": "verified",
      "creator": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
      "creatorAccount": "0.0.7019300",
      "votes": "2",
      "averageRatingX100": "450",
      "paidCalls": 3,
      "weight": "2700",
      "share": "1687500",
      "recipient": "0.0.7019300",
      "excluded": null
    },
    {
      "id": "trapped-demo",
      "version": "1.0.0",
      "status": "flagged",
      "creator": "0x1082686c956d559c41aadb03cc0032240dbe560f",
      "creatorAccount": "0.0.11735545",
      "votes": "1",
      "averageRatingX100": "100",
      "paidCalls": 2,
      "weight": "0",
      "share": "0",
      "recipient": null,
      "excluded": "flagged"
    },
    {
      "id": "video-cut",
      "version": "1.0.0",
      "status": "verified",
      "creator": "0x1082686c956d559c41aadb03cc0032240dbe560f",
      "creatorAccount": "0.0.11735545",
      "votes": "1",
      "averageRatingX100": "500",
      "paidCalls": 1,
      "weight": "500",
      "share": "312500",
      "recipient": null,
      "excluded": "ours"
    }
  ],
  "payouts": [
    {
      "account": "0.0.7019300",
      "amount": "1687500"
    }
  ],
  "transferTxId": "0.0.11735479-1796486401-000000000"
}
```

### Under rule v2 (from December 5)

`"rule": "v2"`, schema `RewardsEpochV2MessageSchema` (same file). Every rule v1 field stays, with
these changes and additions (the full rule, how to recompute it and a checked example are in
[`docs/tokenomics.md`](../tokenomics.md) § 2 and § 4):

| Field | Meaning |
|---|---|
| `pool.templateShareBps` | the templates' part of the pool, in basis points (`REWARDS_TEMPLATE_SHARE`, default 0.3 = `3000`) |
| `pool.templatesAmount` | amount × templateShareBps / 10 000, rounded down |
| `pool.skillsAmount` | amount − templatesAmount; each skill's `share` is now skillsAmount × weight / total weight of the skills |
| `templates` | every agent template some vault registered an agent of, and every listed one: `id` (null when nothing names its hash), `templateHash` (keccak256 of the id), `creatorAccount` (from the list), `validatedBy` (the fleet host key found admitted when planned, null when not validated), `agents`, `paidDecisions` (its agents' AI decisions paid to the gateway in the window, the creator's own agents left out), `weight` = paidDecisions when validated, else 0, `share` = templatesAmount × weight / total weight of the templates, `recipient`, `excluded` |
| `templates[].excluded` | `not-validated`, `no-paid-decision` (no weight); `ours`, `no-creator-account`, `usdc-not-receivable` (weighted, its share stays in the pool) |
| `templateCreators` | keccak256 of the exact bytes of the list of template creators the epoch read (`deployments/template-creators.hedera-testnet.json` by default, `--templates`) |

A part nobody earns stays with the platform: it never goes to the other group. The schema also
checks that each part pays at most its amount, and that `payouts` are exactly the paid lines (a
creator with skills and templates gets one credit, their sum).


## `ledger-<agent>`

One line per revenue and per cost of a sealed agent (ARCHITECTURE § 5.5), and one per change of
one of its paid services (a new price, a stop, a resume: `service-change`, no money moves). Each
receipt is one line, by its hash (I9); there is no `receipts` topic. Only the agent key can write
here, so a line carries no second signature.

| Field | Meaning |
|---|---|
| `kind` | `revenue`, `usdc-cost`, `hbar-fee`, `offchain-cost` (the money kinds, `LEDGER_MONEY_KINDS`), `service-change` (no money) |
| `amount` | base units of `asset` |
| `asset` | `USDC` (Circle `0.0.429274`, 6 decimals), `HBAR` (tinybars), `USD` (declared off-chain cost, micro-dollars) |
| `counterparty` | the payer of a revenue, the payee of a USDC cost (`0.0.x`); null for fees and off-chain costs |
| `vendor` | for an off-chain cost: `phala`, `redpill` |
| `txId` | the Hedera transaction; `"offchain"` for an off-chain cost; null for an aggregate of fees over `period`. For a call served from a credit pack: the transaction that bought the pack |
| `receiptHash` | the receipt's EIP-712 hash (receipts.md), or null |
| `at` | unix seconds (the receipt's timestamp for a receipt line) |
| `period` | optional `{ from, to }` (unix seconds) for aggregates and daily off-chain costs |
| `event`, `service`, `previousAmount`, `reason` | `service-change` only (below); `reason` also on a `usdc-cost` line, as a fixed code |
| `kept` | `usdc-cost` with `reason: "plan-reserve"` only (below): base units the machine kept, never summed |

The schema checks coherence: a revenue or a USDC cost is in USDC, names its transaction and its
counterparty; an `hbar-fee` is in HBAR; an `offchain-cost` is in USD, with `txId: "offchain"` and
a vendor. Helpers: `ledgerLineFromReceipt`, `offchainCostLine`, `hbarFeeLine`, `serviceChangeLine`.

<!-- schema: LedgerLineMessageSchema -->
```json
{
  "v": 1,
  "type": "ledger-line",
  "line": {
    "kind": "revenue",
    "amount": "50000",
    "asset": "USDC",
    "counterparty": "0.0.7019300",
    "txId": "0.0.6514537-1796900000-123456789",
    "receiptHash": "0xe5fe4076fb77bbaff17a12824dd54f64a73659e3801d457506fa2f1c6313bf67",
    "at": 1796900000
  }
}
```

<!-- schema: LedgerLineMessageSchema -->
```json
{
  "v": 1,
  "type": "ledger-line",
  "line": {
    "kind": "offchain-cost",
    "amount": "1460000",
    "asset": "USD",
    "counterparty": null,
    "vendor": "phala",
    "txId": "offchain",
    "receiptHash": null,
    "at": 1796947199,
    "period": { "from": 1796860800, "to": 1796947199 }
  }
}
```

### `usdc-cost` with a reason code (added 4/12, backward compatible)

A `usdc-cost` line may carry a `reason`, one of a closed list of codes (`USDC_COST_REASONS`), never
free text. Today one code:

- `plan-reserve`: a skill machine's split line (skill-machine.md, B15). The machine held less USDC
  than one AI plan, so it could not buy it, and it kept that plan's price out of this call's split
  to buy the next one. `amount` is what the split paid out; `kept` (required with this code, above
  zero, refused anywhere else) is what the machine kept. `kept` moves no money: a reader never adds
  it to a sum of costs or revenue, and shows it as text.

Old lines parse as before; a reader built before this change counts such a line as invalid until it
updates its sdk.

<!-- schema: LedgerLineMessageSchema -->
```json
{
  "v": 1,
  "type": "ledger-line",
  "line": {
    "kind": "usdc-cost",
    "amount": "35000",
    "asset": "USDC",
    "counterparty": "0.0.7019300",
    "txId": "0.0.7019029-1796900500-000000001",
    "receiptHash": null,
    "at": 1796900500,
    "reason": "plan-reserve",
    "kept": "15000"
  }
}
```

### `service-change` (added 4/12, backward compatible)

A paid service of the machine changed: its price went up or down, it stopped selling, or it sells
again (the data seller's adaptive price, [`data-seller.md`](data-seller.md)). **No money moves**:

- `amount` is the price of one call **after** the change, in Circle USDC base units (`asset:
  "USDC"`); for `stopped` and `resumed` the price it keeps (`amount` = `previousAmount`);
- `previousAmount` is the price before; `price-raised` needs `amount > previousAmount`,
  `price-lowered` `amount < previousAmount`;
- `event`: `price-raised`, `price-lowered`, `stopped`, `resumed`;
- `service`: the paid route, as a path (`/v1/snapshot`);
- `reason`: a short code, never prose: `balance-under-floor` (its USDC balance is under one AI
  summary: price raised), `balance-under-stop` (at its highest price, its balance is under its stop
  level: stopped), `balance-at-floor` (back at the floor: price lowered, or resumed), `operator`
  (set by its operator);
- `txId`, `counterparty` and `receiptHash` are null; no `vendor`, no `period`.

A reader that sums revenue or costs reads the money kinds only (`LEDGER_MONEY_KINDS`): a
`service-change` amount is a price, never a sum. Old lines parse as before (the four new fields
are optional, and refused on the money kinds); a reader built before this kind counts such a line
as invalid until it updates its sdk.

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
    "at": 1796900300,
    "event": "price-raised",
    "service": "/v1/snapshot",
    "previousAmount": "20000",
    "reason": "balance-under-floor"
  }
}
```

<!-- schema: LedgerLineMessageSchema -->
```json
{
  "v": 1,
  "type": "ledger-line",
  "line": {
    "kind": "service-change",
    "amount": "50000",
    "asset": "USDC",
    "counterparty": null,
    "txId": null,
    "receiptHash": null,
    "at": 1796903900,
    "event": "stopped",
    "service": "/v1/snapshot",
    "previousAmount": "50000",
    "reason": "balance-under-stop"
  }
}
```

## `journal-<agent>`

Each decision and action of a night agent (spec S6), one message each, typed by `type`. Every
journal message may carry `text`: a one-line summary written by the host's code from structured
data (80 characters at most, filtered), which the panel shows when the indexer is down.

| `type` | Fields | Meaning |
|---|---|---|
| `born` | `name`, `template` (id), `aiModel` (model id or null), `turnSeconds`, `certificate` (signed birth certificate, receipts.md), `erc8004AgentId`, `ordersTopic` (optional, `0.0.x`: the agent's `orders-<agent>`; the fleet host writes it in every `born`, older messages lack it), `reference` (optional, since 4/12: a threshold order's `{ price, triggerPrice }` in USD, decimal strings like `"0.05036552"`, `BornReferenceSchema`) | always first; it completes the agent's account. A threshold order's `born` gives its reference price at launch when both oracles agreed then, typed in `reference` and in its text ("Born; reference … USD, buys at … USD or under."), followed by a `decision` `watch` with `refPrice` and `triggerPrice`; without one at launch, the first good check's `watch` decision sets it |
| `decision` | `turn`, `decision` (a short verb: `buy`, `skip`, `wait`, `watch`, `stop`; the threshold order's first `watch` carries `refPrice`, `triggerPrice` and `thresholdBps` in `data`), `amount`, `tokenId`, `venue` (`saucerswap-v1`, `saucerswap-v2`), `reason` (filtered), `aiModel` (shown as "AI decision (…)"), `aiReceiptHash` (the gateway receipt), `data` (numbers as short tokens: prices, quotes, gaps; no prose) | a turn's decision |
| `action` | `op` (`swap`, `pay`, `top-up`, `pause`, `unpause`, `kill`, `request-large`), `txId`, `amountIn`, `tokenIn`, `amountOut`, `tokenOut`, `venue`, `target` (the Sentinel's paused agent) | a transaction made |
| `refusal` | `op`, `txId` (the reverted transaction, or null), `refusedBy` (`vault`, `allowance`, `host`), `reason`, `test`, `amount`, `tokenId` | a refused spend; the demo's is `test: true` |
| `alert` | `cause` (`oracle-gap`, `stale-price`, `fast-spend`, `low-hbar`), `target`, `reason`, `test` | the Sentinel saw something |
| `order-ack` | `orderType`, `orderSequence` | the host read an order and obeyed |
| `approval-request` | `id` (the vault's request id), `amount`, `tokenId`, `expiresAt` | P2, the green light (I18): a swap above the soft limit was sent as `requestLargeSwap`; the owner can approve it until `expiresAt` = request time + 1 h (`REQUEST_TTL`), only while it is the latest swap request; the host then makes exactly that swap (same path and minimum output) within 30 minutes |
| `error` | `turn`, `reason` | a failed turn (the agent shows in Error) |

Amounts are base units (strings); times come from the consensus timestamp, not from the message.

<!-- schema: JournalMessageSchema -->
```json
{
  "v": 1,
  "type": "decision",
  "turn": 7,
  "decision": "buy",
  "amount": "500000",
  "tokenId": "0.0.5449",
  "venue": "saucerswap-v2",
  "reason": "Price 3.1% below its 7-day average, oracles agree within 0.4%; V2 gives 7% more HBAR than V1.",
  "aiModel": "deepseek/deepseek-v4.1-flash-1017",
  "aiReceiptHash": "0xe5fe4076fb77bbaff17a12824dd54f64a73659e3801d457506fa2f1c6313bf67",
  "data": { "chainlinkPrice": "0.05021", "supraPrice": "0.05009", "avg7d": "0.05183", "quoteV1": "9.31", "quoteV2": "9.97" }
}
```

<!-- schema: JournalMessageSchema -->
```json
{
  "v": 1,
  "type": "refusal",
  "text": "Refused by vault: 200 > daily cap",
  "op": "swap",
  "txId": "0.0.7019501-1796458800-000000000",
  "refusedBy": "vault",
  "reason": "refused by vault: over daily cap",
  "test": true,
  "amount": "200000000",
  "tokenId": "0.0.5449"
}
```

## `orders-<agent>`

Written by the owner only; read by the host within seconds. One message per order, typed by
`type`: `set-rules` (always first), `pause`, `resume`, `stop` (`zeroAllowances`), `test-vault`
(`tokenId`, `amount` in base units), `test-sentinel` (`test: true`, a fake `reading` marked TEST,
`target`).

<!-- schema: OrderMessageSchema -->
```json
{ "v": 1, "type": "test-vault", "tokenId": "0.0.5449", "amount": "200000000" }
```

<!-- schema: OrderMessageSchema -->
```json
{ "v": 1, "type": "stop", "zeroAllowances": true }
```

### `set-rules`, the rules JSON and `rulesHash`

The rules of a vault (ARCHITECTURE § 5.4 and § 5.9), in the shape
`contracts/script/CreateVault.s.sol` reads (the fields of `AgentVault.Config`, plus `version` and
`template`). Only the rules are hashed, never the vault's state (paused, killed).

| Field | Type | Meaning |
|---|---|---|
| `version` | `1` | |
| `template` | template id | `smart-dca-plus` (informative; the contract does not read it) |
| `tokens` | array, 1 to 8 | `{ token, dailyCap, maxPerOp, softLimit? }`: the token's EVM address, its cap per rolling 24 h, its maximum per operation, and (P2, I18) the soft limit above which a spend needs the owner's approval |
| `topUpToken` | address | the `topUp` token (Circle USDC); it must be one of `tokens` |
| `topUpDailyCap` | integer | the `topUp` sub-cap per 24 h (400000 = 0.40 USDC) |
| `recipients` | addresses, 16 at most | allowed `pay` recipients (the AI gateway); **never a router**: a SaucerSwap router here makes `createVault` revert (`AgentVault: a router is never a pay recipient`) |
| `routerV2`, `routerV1` | address | SaucerSwap V2 `0x…159398` and V1 `0x…4b40`; the zero address = none |
| `endsAt` | unix seconds | end of the rules |
| `guardian` | address | the Sentinel, which can only pause (I17); the zero address = none |
| `swapRoutes` | array, 0 to 8 | the **only** swaps the agent may make (`AgentVault.SwapRoute`): `{ venue, path, minRate }`, see below; empty = no swap |

A swap route: `venue` is `"V2"` (SwapRouter V2, `exactInput`) or `"V1"` (RouterV3 of V1); `path`
is the exact packed path, lowercase hex (V2: token, 3-byte fee, token, …, built by
`swapPathV2(tokens, fees)`; V1: 20-byte tokens, built by `swapPathV1(tokens)`), so it fixes every
pool and the output token; `minRate` is the least output per unit of input × 1e18, in the
tokens' base units (0 = only a non-zero minimum output). `minRate` is a uint256: a JSON integer
while it is a safe integer, else a decimal string (`"4200000000000000000000"`; Foundry's
`parseJsonUint` reads both, and the schema accepts each value in one form only). Every swap must
name an allowed route and give a non-zero `amountOutMin` at or above `amountIn × minRate / 1e18`.
Smart DCA+ allows SaucerSwap USDC `0.0.5449` → WHBAR `0.0.15058` on the V2 pool at 0.3 %
(`0x000bb8`) and on the V1 pair, `minRate` set at launch to half of each pool's own rate (the price floor, PR #69; the test vector below keeps 0, and the test pools price HBAR about 47× the
oracles, test S9: a floor must come from the pools themselves). The vault's key of a route is
`routeKey(venue, path)` = keccak256(abi.encode(uint8 venue, bytes path)), `swapRouteKey` in the
sdk.

Amounts are **JSON integers** in base units here (Foundry's `parseJsonUint` reads them), not
strings. Build the rules with `buildVaultRules` (it takes `0.0.x` ids or addresses, writes
lowercase addresses, sorts the recipients, writes absent routers and guardian as the zero
address, sorts the swap routes (V2 first, then by path) and always writes `minRate`). The schema
also refuses a router among the recipients, a route listed twice, a path of the wrong shape and a
route whose first token is not one of `tokens`.

**`rulesHash` = `policyOf()` = keccak256 of the exact UTF-8 bytes of the rules JSON text** given
to the vault at creation and published as `rulesJson` in the `set-rules` message
(contracts/README.md, "Vault rules hash"). We always write that text as the **canonical JSON** of
the rules (`canonicalRulesJson`: RFC 8785 restricted to our values: keys sorted by UTF-16 code
units at every depth, no whitespace, strings escaped as `JSON.stringify` does, integers only), so
the hash can also be recomputed from the parsed rules (`rulesHash(rules)`). A reader verifies
with `rulesHashOfText(rulesJson)` and compares with `policyOf()`; the `set-rules` schema refuses
a `rulesHash` that is not keccak256 of its `rulesJson`. Give `CreateVault.s.sol` a file holding
these same bytes (no trailing newline), or its hash differs.

**Test vector** (the demo rules of spec S6 § 2: 0.50 per trade, 2.00 a day, 0.40 of top-up a
day, the two SaucerSwap USDC → WHBAR routes, no pay recipient, until 2026-12-11 00:00 UTC). The
exact bytes hashed:

```text
{"endsAt":1796947200,"guardian":"0x0000000000000000000000000000000000000000","recipients":[],"routerV1":"0x0000000000000000000000000000000000004b40","routerV2":"0x0000000000000000000000000000000000159398","swapRoutes":[{"minRate":0,"path":"0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2","venue":"V2"},{"minRate":0,"path":"0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2","venue":"V1"}],"template":"smart-dca-plus","tokens":[{"dailyCap":2000000,"maxPerOp":500000,"token":"0x0000000000000000000000000000000000001549"},{"dailyCap":400000,"maxPerOp":400000,"token":"0x0000000000000000000000000000000000068cda"}],"topUpDailyCap":400000,"topUpToken":"0x0000000000000000000000000000000000068cda","version":1}
```

`rulesHash` = `0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882`
(checked by `packages/sdk/test/rules.test.ts`).

<!-- schema: OrderMessageSchema -->
```json
{
  "v": 1,
  "type": "set-rules",
  "rulesJson": "{\"endsAt\":1796947200,\"guardian\":\"0x0000000000000000000000000000000000000000\",\"recipients\":[],\"routerV1\":\"0x0000000000000000000000000000000000004b40\",\"routerV2\":\"0x0000000000000000000000000000000000159398\",\"swapRoutes\":[{\"minRate\":0,\"path\":\"0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2\",\"venue\":\"V2\"},{\"minRate\":0,\"path\":\"0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2\",\"venue\":\"V1\"}],\"template\":\"smart-dca-plus\",\"tokens\":[{\"dailyCap\":2000000,\"maxPerOp\":500000,\"token\":\"0x0000000000000000000000000000000000001549\"},{\"dailyCap\":400000,\"maxPerOp\":400000,\"token\":\"0x0000000000000000000000000000000000068cda\"}],\"topUpDailyCap\":400000,\"topUpToken\":\"0x0000000000000000000000000000000000068cda\",\"version\":1}",
  "rulesHash": "0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882"
}
```
