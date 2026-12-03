# The fleet API: `/api/fleet`, `/api/agents/:id`, `/api/templates`

Served by the indexer (lane B, `services/api`), read by the panel in Claude Code (lane D,
`packages/claude-plugin`) and by the agent page of the site (lane B). Spec S4 § 2.1, spec S7
§ 8. Field names are the ones proposed in spec S4 § 2.1. Schemas: `FleetResponseSchema`,
`AgentDetailSchema`, `TemplatesResponseSchema` (`@am/sdk`).

- Public data only: no key, nothing from `~/.config/<name>/`. No authentication.
- JSON, cached by the indexer, refreshed every 5 to 10 s. The panel reads `/api/fleet` every
  15 s while visible (60 s otherwise), `/api/agents/:id` while the detail is open.
- Unknown fields are ignored by readers; a missing or malformed field is an error.
- When the indexer is down, the panel builds the same `FleetResponse` itself from the mirror
  node and Hashio, with `source: "mirror node"`; `deriveAgentState` and `agentGroup` (sdk) give
  both sides the same states.

## `GET /api/fleet?owner=<0.0.x>`

| Field | Type | Meaning |
|---|---|---|
| `updatedAt` | ISO date-time | when the indexer built this answer |
| `source` | `"indexer"` \| `"mirror node"` | the indexer always writes `indexer`; the panel writes `mirror node` in its fallback |
| `owner` | `0.0.x` | the owner account of the query |
| `agents` | array of agent (below), 64 at most | empty for an owner without agents (the panel's "No agent" state) |

### One agent

| Field | Type | Meaning | Where the indexer reads it |
|---|---|---|---|
| `name` | short name (`dca-1`) | unique per owner; `fleet_list` calls it `id` | the `born` journal entry |
| `template` | template id (`smart-dca-plus`) | the agent template; display name: `templateLabel(id)` | `born` |
| `aiModel` | model id or null | the model that takes its AI decisions (`deepseek/deepseek-v4.1-flash-1017`); display name: `aiModelLabel(id)`; null without AI | `born` |
| `state` | `starting` \| `running` \| `paused` \| `stopped` \| `error` \| `offline` | spec S7 § 5 (`no-agent` is never a row's state); compute it with `deriveAgentState` | vault (`eth_call`), journal |
| `stateSince` | ISO date-time | since when | journal, vault events |
| `pausedBy` | `"owner"` \| `"guardian"` \| null | who paused it (`paused` only); `guardian` is the Sentinel | vault event, journal |
| `account` | `0.0.x` | the agent's Hedera account (born in the enclave) | `born` |
| `vault` | `{ address, contractId }` or null | its vault; null for an agent without one (the Sentinel) | certificate, mirror node |
| `journalTopic`, `ordersTopic` | `0.0.x` | its two HCS topics | mirror node |
| `erc8004AgentId` | decimal string or null | its ERC-8004 identity token id | `born`, identity registry |
| `host` | object or null | the fleet host: `account`, `admitted` (bool), `expiresAt` (ISO or null), `admissionUrl` (HashScan or null) | `EnclaveRegistry` |
| `budget.tokens[]` | array | per token: `tokenId`, `symbol` (`USDC (SaucerSwap)`, `USDC`), `decimals`, `spentToday`, `dailyCap`, `maxPerOp`, `allowanceLeft` (what remains of the HIP-336 allowance to the vault, or null) | vault, mirror node `/accounts/<owner>/allowances/tokens` |
| `budget.aiSpentToday` | base units or null | Circle USDC spent today on AI decisions | journal, transfers |
| `budget.topUpDailyCap` | base units or null | the `topUp` sub-cap per 24 h (0.40 USDC in the demo) | rules |
| `budget.hbarBalance` | tinybars | the agent's HBAR; under 5 HBAR the agent is in `error` | mirror node `/accounts/<id>` |
| `policyHash` | 32 bytes or null | the vault's `policyOf()`, if that read is delivered | vault |
| `isStopped` | bool or null | the vault's `isStopped()`, if delivered | vault |
| `lastAction` | object or null | `text` (60 characters at most, written by the indexer from structured journal data, never an AI's words), `at`, `url` (HashScan or null) | journal |
| `nextTurn` | ISO date-time or null | when the next turn is due | journal, rules |
| `alerts[]` | array, 16 at most | `code`, `message` (English, our words), `since` (ISO or null) | computed |

Alert codes: `low-hbar` (under 5 HBAR), `ai-budget-exhausted`, `host-expiring` (admission ends
within 24 h), `no-news` (no journal entry for 2 turns), `turn-failed`, `unexpected-refusal`,
`paused-by-guardian`. Default English texts: `ALERT_MESSAGES`. The list group of an agent
(`to-check`, `running`, `paused`, `stopped`, in that display order) is `agentGroup(state, codes)`:
`error`, `offline` and an `unexpected-refusal` go to "To check".

<!-- schema: FleetResponseSchema -->
```json
{
  "updatedAt": "2026-12-05T08:21:30Z",
  "source": "indexer",
  "owner": "0.0.7019100",
  "agents": [
    {
      "name": "dca-1",
      "template": "smart-dca-plus",
      "aiModel": "deepseek/deepseek-v4.1-flash-1017",
      "state": "running",
      "stateSince": "2026-12-04T23:10:00Z",
      "pausedBy": null,
      "account": "0.0.7019501",
      "vault": { "address": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4", "contractId": "0.0.7019502" },
      "journalTopic": "0.0.7019503",
      "ordersTopic": "0.0.7019504",
      "erc8004AgentId": "212",
      "host": {
        "account": "0.0.7019400",
        "admitted": true,
        "expiresAt": "2026-12-12T09:00:00Z",
        "admissionUrl": "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001"
      },
      "budget": {
        "tokens": [
          {
            "tokenId": "0.0.5449",
            "symbol": "USDC (SaucerSwap)",
            "decimals": 6,
            "spentToday": "500000",
            "dailyCap": "2000000",
            "maxPerOp": "500000",
            "allowanceLeft": "13500000"
          },
          {
            "tokenId": "0.0.429274",
            "symbol": "USDC",
            "decimals": 6,
            "spentToday": "90000",
            "dailyCap": "400000",
            "maxPerOp": "400000",
            "allowanceLeft": "2710000"
          }
        ],
        "aiSpentToday": "90000",
        "topUpDailyCap": "400000",
        "hbarBalance": "2412000000"
      },
      "policyHash": "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a",
      "isStopped": false,
      "lastAction": {
        "text": "Bought 9.97 HBAR for 0.50 USDC on V2",
        "at": "2026-12-05T08:00:12Z",
        "url": "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000"
      },
      "nextTurn": "2026-12-05T09:00:00Z",
      "alerts": []
    }
  ]
}
```

## `GET /api/agents/:id`

`:id` is the agent's account (`0.0.x`): it is unique across owners, while a short name is
only unique per owner. The answer is the agent row above, plus:

| Field | Type | Meaning |
|---|---|---|
| `updatedAt`, `source`, `owner` | as in `/api/fleet` | |
| `rules` | object or null | `json`: the rules JSON published in `set-rules` (hcs-messages.md); `hash`: its keccak256; `onChainHash`: the vault's `policyOf()` or null; `matches`: `hash === onChainHash`, or null; `url`: the `set-rules` message on HashScan |
| `journal` | array, 20 at most, newest first | one line per entry: `sequence` (HCS sequence number), `at`, `kind` (`born`, `decision`, `action`, `refusal`, `alert`, `order-ack`, `approval-request`, `error`), `text` (our summary, 120 characters at most), `reason` (the filtered reason, 200 at most, or null), `aiModel` (shown as "AI decision (…)" next to an AI decision, or null), `url`, `test` |
| `refusals` | array, 50 at most | `at`, `refusedBy` (`vault`, `allowance`, `host`), `reason`, `url`, `test` (the demo's refusal is `true`) |
| `approvals` | array (P2; empty otherwise) | the green light: `requestId`, `amount`, `tokenId`, `expiresAt`, `status` (`pending`, `approved`, `executed`, `expired`) |
| `links` | object | `vault`, `identity`, `hostAdmission` (each a link or null), `ordersTopic`, `journalTopic` |

The panel shows `reason` to the person only, and runs `filterReason` on it again before
showing it; `fleet_logs` returns the same filtered lines to the model.

<!-- schema: AgentDetailSchema -->
```json
{
  "name": "dca-1",
  "template": "smart-dca-plus",
  "aiModel": "deepseek/deepseek-v4.1-flash-1017",
  "state": "running",
  "stateSince": "2026-12-04T23:10:00Z",
  "pausedBy": null,
  "account": "0.0.7019501",
  "vault": { "address": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4", "contractId": "0.0.7019502" },
  "journalTopic": "0.0.7019503",
  "ordersTopic": "0.0.7019504",
  "erc8004AgentId": "212",
  "host": {
    "account": "0.0.7019400",
    "admitted": true,
    "expiresAt": "2026-12-12T09:00:00Z",
    "admissionUrl": "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001"
  },
  "budget": {
    "tokens": [
      {
        "tokenId": "0.0.5449",
        "symbol": "USDC (SaucerSwap)",
        "decimals": 6,
        "spentToday": "500000",
        "dailyCap": "2000000",
        "maxPerOp": "500000",
        "allowanceLeft": "13500000"
      }
    ],
    "aiSpentToday": "90000",
    "topUpDailyCap": "400000",
    "hbarBalance": "2412000000"
  },
  "policyHash": "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a",
  "isStopped": false,
  "lastAction": {
    "text": "Bought 9.97 HBAR for 0.50 USDC on V2",
    "at": "2026-12-05T08:00:12Z",
    "url": "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000"
  },
  "nextTurn": "2026-12-05T09:00:00Z",
  "alerts": [],
  "updatedAt": "2026-12-05T08:21:30Z",
  "source": "indexer",
  "owner": "0.0.7019100",
  "rules": {
    "json": {
      "version": 1,
      "tokens": {
        "0.0.429274": { "dailyCap": "400000", "maxPerOp": "400000" },
        "0.0.5449": { "dailyCap": "2000000", "maxPerOp": "500000" }
      },
      "topUpDailyCap": "400000",
      "recipients": ["0x0000000000000000000000000000000000004b40", "0x0000000000000000000000000000000000159398"],
      "guardian": null,
      "endsAt": 1796947200
    },
    "hash": "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a",
    "onChainHash": "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a",
    "matches": true,
    "url": "https://hashscan.io/testnet/transaction/0.0.7019100-1796425800-000000003"
  },
  "journal": [
    {
      "sequence": 18,
      "at": "2026-12-05T08:00:12Z",
      "kind": "action",
      "text": "Bought 9.97 HBAR for 0.50 USDC on V2",
      "reason": null,
      "aiModel": null,
      "url": "https://hashscan.io/testnet/transaction/0.0.7019501-1796457605-000000000",
      "test": false
    },
    {
      "sequence": 17,
      "at": "2026-12-05T08:00:05Z",
      "kind": "decision",
      "text": "Buy 0.50 USDC of HBAR on V2",
      "reason": "Price 3.1% below its 7-day average, oracles agree within 0.4%; V2 gives 7% more HBAR than V1.",
      "aiModel": "deepseek/deepseek-v4.1-flash-1017",
      "url": "https://hashscan.io/testnet/topic/0.0.7019503",
      "test": false
    }
  ],
  "refusals": [
    {
      "at": "2026-12-05T08:20:00Z",
      "refusedBy": "vault",
      "reason": "refused by vault: over daily cap",
      "url": "https://hashscan.io/testnet/transaction/0.0.7019501-1796458800-000000000",
      "test": true
    }
  ],
  "approvals": [],
  "links": {
    "vault": "https://hashscan.io/testnet/contract/0.0.7019502",
    "identity": "https://hashscan.io/testnet/contract/0.0.6400000",
    "hostAdmission": "https://hashscan.io/testnet/transaction/0.0.7019001-1796374800-000000001",
    "ordersTopic": "https://hashscan.io/testnet/topic/0.0.7019504",
    "journalTopic": "https://hashscan.io/testnet/topic/0.0.7019503"
  }
}
```

## `GET /api/templates`

The agent templates that really ran end to end (never a P3 one): the "Agent templates" page
and the panel's empty state.

| Field | Type | Meaning |
|---|---|---|
| `updatedAt` | ISO date-time | |
| `templates[].id` | template id | `smart-dca-plus` |
| `templates[].name` | string, 40 at most | display name, `Smart DCA+` |
| `templates[].examplePrompt` | string, 200 at most | the sentence to type; "Use this example" fills it into Claude Code's input |
| `templates[].paysFor` | string | what the agent pays for |
| `templates[].protections` | array of strings | what protects the owner |
| `templates[].pricePerAction` | base units (Circle USDC) or null | price of one action (an AI decision: `"15000"`); null if it buys nothing |
| `templates[].aiModel` | model id or null | |
| `templates[].liveAgentUrl` | https URL or null | the page of an agent of this template that runs now |

<!-- schema: TemplatesResponseSchema -->
```json
{
  "updatedAt": "2026-12-05T08:21:30Z",
  "templates": [
    {
      "id": "smart-dca-plus",
      "name": "Smart DCA+",
      "examplePrompt": "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day",
      "paysFor": "its AI decisions, 0.015 USDC each, via x402",
      "protections": ["vault caps per token", "HIP-336 allowances", "stop at any time from Claude Code"],
      "pricePerAction": "15000",
      "aiModel": "deepseek/deepseek-v4.1-flash-1017",
      "liveAgentUrl": "https://example.org/agents/0.0.7019501"
    }
  ]
}
```
