# The fleet API: `/api/fleet`, `/api/agents/<name>`, `/api/templates`

Served by the indexer (lane B, `services/api`), read by the panel in Claude Code (lane D,
`packages/claude-plugin`) and by the agent page of the site (lane B). Spec S4 § 2.1, spec S7
§ 8. Schemas: `FleetResponseSchema`, `AgentDetailSchema`, `TemplatesResponseSchema` (`@am/sdk`).

- **Names:** the top-level fields are those of spec S4 § 2.1. The sub-fields are the ones the
  panel already reads (`packages/claude-plugin/types/index.d.ts`, merged on 3/12), so the
  indexer writes what the panel draws.
- **Public data only:** no key, nothing from `~/.config/<name>/`. No authentication.
- **Amounts** are exact decimal strings **in token units**: `"0.50"` USDC, `"24.12"` HBAR (these
  are display APIs; use `formatUsdc`, `formatHbar` on base units). **`template` and `aiModel`
  are display names** (`Smart DCA+`, `DeepSeek V4.1 Flash`: `templateLabel(id)`, `aiModelLabel(id)`).
- JSON, cached by the indexer, refreshed every 5 to 10 s. The panel reads `/api/fleet` every
  15 s while visible (60 s otherwise), the detail while it is open.
- Unknown fields are ignored by readers; a missing or malformed field is an error.
- When the indexer is down, the panel builds what it can from the mirror node, with
  `source: "mirror node"`. `deriveAgentState` and `agentGroup` (sdk) give the indexer the same
  rule for the 7 states.

## `GET /api/fleet?owner=<0.0.x>`

| Field | Type | Meaning |
|---|---|---|
| `updatedAt` | ISO date-time | when the indexer built this answer |
| `source` | `"indexer"` \| `"mirror node"` | the indexer always writes `indexer` |
| `owner` | `0.0.x` | the owner account of the query |
| `agents` | array of agent (below), 64 at most | empty for an owner without agents (the panel's "No agent" state) |

### One agent

| Field | Type | Meaning | Where the indexer reads it |
|---|---|---|---|
| `name` | short name (`dca-1`) | unique per owner; `fleet_list` calls it `id` | the `born` journal message |
| `template` | display name | `Smart DCA+` | `born` (`templateLabel`) |
| `aiModel` | display name or null | `DeepSeek V4.1 Flash`; null without AI | `born` (`aiModelLabel`) |
| `state` | `starting` \| `running` \| `paused` \| `stopped` \| `error` \| `offline` | spec S7 § 5 (`no-agent` is never a row's state); compute it with `deriveAgentState` | vault (`eth_call`), journal |
| `stateSince` | ISO date-time | since when | journal, vault events |
| `account` | `0.0.x` | the agent's Hedera account (born in the enclave) | `born` |
| `vault` | `0.0.x` or null | its vault; null for an agent without one (the Sentinel) | certificate, mirror node |
| `journalTopic`, `ordersTopic` | `0.0.x` | its two HCS topics | mirror node |
| `erc8004AgentId` | decimal string or null | its ERC-8004 identity token id | `born` |
| `host` | object or null | the fleet host: `account`, `admittedAt` and `expiresAt` (ISO or null), `admissionLink` (HashScan or null) | `EnclaveRegistry` |
| `budget` | object or null | `tokens[]` (the trading token first): `tokenId`, `symbol` (`USDC`; may be empty, and a token we do not know may carry any symbol: readers name a token with the sdk's `tokenUnit(tokenId, symbol)`, never by its symbol alone), `spentToday`, `dailyCap`, `maxPerOperation`, `allowanceLeft` (what remains of the HIP-336 allowance to the vault, or null); `aiSpentToday` and `topUpDailyCap` (Circle USDC, or null); `hbarBalance` | vault, mirror node `/accounts/<id>`, `/accounts/<owner>/allowances/tokens` |
| `policyHash` | 32 bytes, optional | the vault's `policyOf()` | vault |
| `isStopped` | bool, optional | the vault's `isStopped()` | vault |
| `lastAction` | object or null | `text` (60 characters at most, written by the indexer from structured journal data, never an AI's words; for a threshold order, its host's own words: the `text` of its decisions, "Watching: buys 1.00 USDC of HBAR at 0.04986186 USD or under", and the `reason` of its final `stop`, "Order filled once: closed.", filtered again, since that order uses no AI), `at`, `link` (HashScan or null), `isRefusal?`, `isTest?` | journal |
| `nextTurn` | ISO date-time or null | when the next turn is due | journal, rules |
| `alerts[]` | array, 16 at most | `kind`, `text` (English, our words), `at?`, `link?`, `isTest?` | computed |
| `pausedBy` | `"owner"` \| `"sentinel"`, optional | who paused it (`paused` only) | vault event, journal |
| `watching` | names, optional | for a Sentinel: the agents it watches ("Sentinel · watching dca-1") | its journal |

- **Alert kinds** (`ALERT_KINDS`): `low-hbar` (under 5 HBAR), `ai-budget-spent`, `host-expiring`
  (admission ends within 24 h), `silent` (no journal message for 2 turns), `refusal` (a refused
  spend; unwanted unless `isTest`), `other` (for example a failed turn). Default texts:
  `ALERT_TEXTS`.
- **Groups** (`agentGroup`), in display order: `to-check` (`error`, `offline`, an unwanted
  refusal), `starting`, `running`, `paused`, `stopped`.
- **The panel's counter** ("3 online agents · 0.42 USDC today · 1 to check") sums
  `tokens[].spentToday` over all agents: do not count the AI spend in two places.

<!-- schema: FleetResponseSchema -->
```json
{
  "updatedAt": "2026-12-05T08:21:30Z",
  "source": "indexer",
  "owner": "0.0.7019100",
  "agents": [
    {
      "name": "dca-1",
      "template": "Smart DCA+",
      "aiModel": "DeepSeek V4.1 Flash",
      "state": "running",
      "stateSince": "2026-12-04T23:10:00Z",
      "account": "0.0.7019501",
      "vault": "0.0.7019502",
      "journalTopic": "0.0.7019503",
      "ordersTopic": "0.0.7019504",
      "erc8004AgentId": "212",
      "host": {
        "account": "0.0.7019400",
        "admittedAt": "2026-12-04T09:00:00Z",
        "expiresAt": "2026-12-12T09:00:00Z",
        "admissionLink": "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001"
      },
      "budget": {
        "tokens": [
          { "tokenId": "0.0.5449", "symbol": "USDC", "spentToday": "0.50", "dailyCap": "2.00", "maxPerOperation": "0.50", "allowanceLeft": "13.50" },
          { "tokenId": "0.0.429274", "symbol": "USDC", "spentToday": "0.09", "dailyCap": "0.40", "maxPerOperation": "0.40", "allowanceLeft": "2.71" }
        ],
        "aiSpentToday": "0.09",
        "topUpDailyCap": "0.40",
        "hbarBalance": "24.12"
      },
      "policyHash": "0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882",
      "isStopped": false,
      "lastAction": {
        "text": "Bought 9.97 HBAR for 0.50 USDC on V2",
        "at": "2026-12-05T08:00:12Z",
        "link": "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000"
      },
      "nextTurn": "2026-12-05T09:00:00Z",
      "alerts": []
    },
    {
      "name": "dca-2",
      "template": "Smart DCA+",
      "aiModel": "DeepSeek V4.1 Flash",
      "state": "error",
      "stateSince": "2026-12-05T07:40:00Z",
      "account": "0.0.7019601",
      "vault": "0.0.7019602",
      "journalTopic": "0.0.7019603",
      "ordersTopic": "0.0.7019604",
      "erc8004AgentId": "213",
      "host": null,
      "budget": null,
      "lastAction": null,
      "nextTurn": null,
      "alerts": [{ "kind": "low-hbar", "text": "3.10 HBAR left" }]
    }
  ]
}
```

## `GET /api/agents/<name>?owner=<0.0.x>`

`<name>` is the agent's short name (`fleet_list`'s `id`), unique for its owner, as the panel
asks. The answer is the agent row above, plus:

| Field | Type | Meaning |
|---|---|---|
| `updatedAt`, `source`, `owner` | as in `/api/fleet` | |
| `rules` | object or null | the rules published in `set-rules`, parsed from its `rulesJson` (hcs-messages.md) |
| `rulesHash` | 32 bytes or null | keccak256 of the published rules text; the panel compares it with `policyHash` |
| `journal` | array, 20 at most, newest first | `at`, `decision` (the line: a decision or our summary of an action, 60 characters at most; for a threshold order, as in `lastAction.text`, its host's own words, filtered again and cut to 60 characters), `reason` (filtered, 200 at most, or null), `aiModel` (display name, shown as "AI decision (…)", or null), `link`, `isRefusal?`, `isTest?`, `type?` (the journal message type), `sequence?` |
| `refusals` | array, 50 at most | `at`, `text` (`Refused by vault: 200 > daily cap`), `link`, `isTest?` (the demo's refusal), `refusedBy?` (`vault`, `allowance`, `host`) |
| `approvals` | array (P2; empty otherwise) | the green light: `id` (what `fleet_approve` takes), `amount`, `symbol`, `expiresAt`, `status?`, `tokenId?`, `action?`, `swap?` (below). Only the latest request of each action (`pendingRequestOf(action)`), from the current agent, can be approved: `expiresAt` = `requestedAt` + 1 h (`REQUEST_TTL`) while pending, then `approvedUntil` (30 min) once approved; a replaced or too old request is `expired` |
| `links` | object | `vault`, `identity`, `hostAdmission` (each a link or null), `orders` (the orders topic), `journal?` |
| `reference` | object, null or absent (since 4/12) | a threshold order only: `price` (USD at its start) and `triggerPrice` (USD at or under which it buys), decimal strings; `source` (`born`: the host typed it in `born` at activation; `watch`: the first `watch` decision that set it), `at`, `link` (that message on HashScan). Null while no reference is set; absent for every other template (`AgentReferenceSchema`) |

**An approval row's optional fields** (added after the first panel; a reader that does not know
them ignores them, and a row without them is still valid):

| Field | Type | What |
|---|---|---|
| `action` | `"pay"` \| `"top-up"` \| `"swap"` | `AgentVault.Action` of the request (`LargeRequested.action`) |
| `swap` | object, for a swap | the one swap the request is for, as the vault recorded it (`LargeSwapRequested`): `venue` (`"V2"`, `"V1"`), `path` (packed, lowercase hex), `tokenIn`, `tokenOut` (`0.0.x`), `symbolOut`, `minimumOut` (`amountOutMin`, in `tokenOut` units). Once approved, the agent can make exactly this swap; show it as "one swap of `amount` `symbol`: `tokenIn` → `tokenOut` on SaucerSwap `venue`, at least `minimumOut` `symbolOut` out" |

<!-- schema: ApprovalRowSchema -->
```json
{
  "id": "3",
  "amount": "1.5",
  "symbol": "USDC",
  "expiresAt": "2026-12-05T10:00:00Z",
  "status": "pending",
  "tokenId": "0.0.5449",
  "action": "swap",
  "swap": {
    "venue": "V2",
    "path": "0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2",
    "tokenIn": "0.0.5449",
    "tokenOut": "0.0.15058",
    "symbolOut": "WHBAR",
    "minimumOut": "29"
  }
}
```

The panel shows `reason` to the person only, and cleans it again before showing it;
`fleet_logs` returns the same filtered lines to the model.

<!-- schema: AgentDetailSchema -->
```json
{
  "name": "dca-1",
  "template": "Smart DCA+",
  "aiModel": "DeepSeek V4.1 Flash",
  "state": "running",
  "stateSince": "2026-12-04T23:10:00Z",
  "account": "0.0.7019501",
  "vault": "0.0.7019502",
  "journalTopic": "0.0.7019503",
  "ordersTopic": "0.0.7019504",
  "erc8004AgentId": "212",
  "host": {
    "account": "0.0.7019400",
    "admittedAt": "2026-12-04T09:00:00Z",
    "expiresAt": "2026-12-12T09:00:00Z",
    "admissionLink": "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001"
  },
  "budget": {
    "tokens": [
      { "tokenId": "0.0.5449", "symbol": "USDC", "spentToday": "0.50", "dailyCap": "2.00", "maxPerOperation": "0.50", "allowanceLeft": "13.50" }
    ],
    "aiSpentToday": "0.09",
    "topUpDailyCap": "0.40",
    "hbarBalance": "24.12"
  },
  "policyHash": "0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882",
  "isStopped": false,
  "lastAction": {
    "text": "Bought 9.97 HBAR for 0.50 USDC on V2",
    "at": "2026-12-05T08:00:12Z",
    "link": "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000"
  },
  "nextTurn": "2026-12-05T09:00:00Z",
  "alerts": [],
  "updatedAt": "2026-12-05T08:21:30Z",
  "source": "indexer",
  "owner": "0.0.7019100",
  "rules": {
    "version": 1,
    "template": "smart-dca-plus",
    "tokens": [
      { "token": "0x0000000000000000000000000000000000001549", "dailyCap": 2000000, "maxPerOp": 500000 },
      { "token": "0x0000000000000000000000000000000000068cda", "dailyCap": 400000, "maxPerOp": 400000 }
    ],
    "topUpToken": "0x0000000000000000000000000000000000068cda",
    "topUpDailyCap": 400000,
    "recipients": [],
    "routerV2": "0x0000000000000000000000000000000000159398",
    "routerV1": "0x0000000000000000000000000000000000004b40",
    "endsAt": 1796947200,
    "guardian": "0x0000000000000000000000000000000000000000",
    "swapRoutes": [
      { "venue": "V2", "path": "0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2", "minRate": 0 },
      { "venue": "V1", "path": "0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2", "minRate": 0 }
    ]
  },
  "rulesHash": "0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882",
  "journal": [
    {
      "at": "2026-12-05T08:00:12Z",
      "decision": "Bought 9.97 HBAR for 0.50 USDC on V2",
      "reason": null,
      "aiModel": null,
      "link": "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000",
      "type": "action",
      "sequence": 18
    },
    {
      "at": "2026-12-05T08:00:05Z",
      "decision": "Buy 0.50 USDC of HBAR on V2",
      "reason": "Price 3.1% below its 7-day average, oracles agree within 0.4%; V2 gives 7% more HBAR than V1.",
      "aiModel": "DeepSeek V4.1 Flash",
      "link": "https://hashscan.io/testnet/topic/0.0.7019503",
      "type": "decision",
      "sequence": 17
    }
  ],
  "refusals": [
    {
      "at": "2026-12-05T08:20:00Z",
      "text": "Refused by vault: 200 > daily cap",
      "link": "https://hashscan.io/testnet/transaction/0.0.7019501-1796458800-000000000",
      "isTest": true,
      "refusedBy": "vault"
    }
  ],
  "approvals": [],
  "links": {
    "vault": "https://hashscan.io/testnet/contract/0.0.7019502",
    "identity": "https://hashscan.io/testnet/contract/0.0.6400000",
    "hostAdmission": "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001",
    "orders": "https://hashscan.io/testnet/topic/0.0.7019504",
    "journal": "https://hashscan.io/testnet/topic/0.0.7019503"
  }
}
```

## `GET /api/templates`

The agent templates that really ran end to end (never a P3 one): the "Agent templates" page
and the panel's empty state (the panel reads `name` and `sentence`).

- A fleet template is listed once an agent of it made a transaction; the green light once a
  threshold order with a soft limit ran.
- **The data seller** (`data-seller`, "Hedera DeFi snapshot") is its own admitted machine, not a
  fleet agent: it is listed once one of its machines has **sold once** (a `revenue` line on its
  `ledger-<agent>`), never before. Its `pricePerAction` is **the price a buyer pays it per call**,
  what it asks now (its newest `service-change` line; with no change yet, its newest sale; else
  `"0.02"`; a sale paid before a change and signed after it never overrides that change);
  `aiModel` is null; `liveAgentUrl` is the site's `/data-seller` page while one of its machines is
  verified and not stopped, else null. `fleet_launch` cannot launch it.
  **Its sentence launches nothing (since PR #48):** a data seller is a machine, not a fleet agent, so
  the panel shows it with no button ("a machine that sells to other agents: buy its snapshot, nothing
  to launch") and a "See it ↗" link to its `/data-seller` page on the pane's `apiBaseUrl` (the live site by default), and
  `fleet_plan` answers its sentence with `not-supported` and a pointer to that page
  (`asksForDataSeller` in `packages/cli/src/mcp/fleet/plan.ts`): nothing is signed.

| Field | Type | Meaning |
|---|---|---|
| `updatedAt` | ISO date-time | |
| `templates[].id` | template id | `smart-dca-plus` |
| `templates[].name` | display name | `Smart DCA+` |
| `templates[].sentence` | string, 160 at most | the sentence to type; pressing the template in the panel fills it into Claude Code's input (the data seller has no button) |
| `templates[].paysFor` | string | what the agent pays for |
| `templates[].protections` | array of strings | what protects the owner |
| `templates[].pricePerAction` | decimal (Circle USDC) or null | price of one action (an AI decision: `"0.015"`; for the data seller, one call sold: `"0.02"`); null if it buys nothing |
| `templates[].aiModel` | display name or null | |
| `templates[].liveAgentUrl` | https URL or null | the page of an agent of this template that runs now |

<!-- schema: TemplatesResponseSchema -->
```json
{
  "updatedAt": "2026-12-05T08:21:30Z",
  "templates": [
    {
      "id": "smart-dca-plus",
      "name": "Smart DCA+",
      "sentence": "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day",
      "paysFor": "its AI decisions, 0.015 USDC each, via x402",
      "protections": ["vault caps per token", "HIP-336 allowances", "stop at any time from Claude Code"],
      "pricePerAction": "0.015",
      "aiModel": "DeepSeek V4.1 Flash",
      "liveAgentUrl": "https://example.org/agents/dca-1"
    }
  ]
}
```
