# The `fleet_*` tools of the local MCP

Written by lane C (`packages/cli/src/mcp/fleet*`), registered by lane D in the MCP index,
called by the model in the chat and by the panel's buttons (`$.mcp.call`). Spec S3 § 3,
spec S6 § 4, spec S7 § 6 and § 8.1. Schemas: `FLEET_TOOLS[name].input` and `.output`, and one
`Fleet<Name>InputSchema` / `Fleet<Name>OutputSchema` per tool (`@am/sdk`).

## Rules for every tool

- **Signing:** the `fleet_*` tools sign with the owner wallet (`~/.config/<name>/owner.json`),
  never with the `init` wallet (I11). The panel's mod reads no key and signs nothing (I15).
- **Output:** the MCP returns the output as `structuredContent` (and a short text version).
  Every output is either `{ "ok": true, ... }` or `{ "ok": false, "error": { "code", "message" } }`.
- **Amounts:** inputs typed by a person or a model are decimal strings (`"2.00"`); outputs are
  base units (conventions in README.md).
- **Agent names:** `agent` is the short name of `agents.json` (`dca-1`).

## The confirmation dialog (invariant I15)

**Four tools spend, and must open the MCP's confirmation dialog before signing anything:**
`fleet_launch`, `fleet_topup`, `fleet_test_vault`, `fleet_approve` (`FLEET_SPEND_TOOLS`,
`isFleetSpendTool(name)`).

- The dialog is an MCP elicitation with **at least one mandatory field**: type the total
  budget, or tick "I confirm", **unticked by default**. OpenCode 2 accepts a dialog without
  fields on its own (bug 63463), hence the mandatory field.
- The MCP checks the answer: missing field, wrong value, declined, cancelled or empty →
  **nothing is signed**, and the tool returns `confirmation-invalid` or `confirmation-declined`.
- A host that cannot show the dialog → the tool refuses with `confirmation-unsupported`.
- The same rule applies to a call from the model and to a button of the panel.
- `fleet_pause`, `fleet_resume` and `fleet_stop` do not spend: no I15 dialog. `fleet_stop` still
  asks one question ("Stop for good? Also set its allowances to 0?", box unticked by default).
- `skill_run` and the bridge never open this dialog: they stay under the I11 caps.
- What we say: "A human confirms in a dialog, and the vault and the network cap the spend anyway."

## The tools

| Tool | Spends (I15) | Panel | Priority | Input | Output (when `ok`) |
|---|---|---|---|---|---|
| `fleet_list` | no | yes | P0 | `{}` | `owner` (`0.0.x` or null, never a key), `agents` (the entries of `agents.json`), `launches` (in progress) |
| `fleet_plan` | no | no | P0 | `instruction` (the person's sentence, 500 at most) | `draft` (below). Signs nothing, recommends nothing |
| `fleet_launch` | **yes** | no | P0 | `draftId` | `agent` (its new `agents.json` entry), `steps` (the 7 steps with their links) |
| `fleet_status` | no | no | P0 | `agent` | `agent`: the same object as one agent of `/api/fleet` (fleet-api.md) |
| `fleet_logs` | no | yes | P0 | `agent`, `limit?` (1 to 50, default 20) | `agent`, `lines` (journal lines as in `/api/agents/:id`, reasons filtered) |
| `fleet_pause` | no | yes | P0 | `agent` | `agent`, `state`, `order` (HCS ref), `vaultTx` (tx ref or null) |
| `fleet_resume` | no | yes | P0 | `agent` | same as `fleet_pause` |
| `fleet_stop` | no | yes | P0 | `agent` | same, plus `allowancesZeroed` (bool) and `allowanceTxs` |
| `fleet_topup` | **yes** | yes | P0 | `agent`, at least one of `saucerUsdc`, `circleUsdc`, `hbar` (decimal strings, above 0) | `agent`, `allowances` (`tokenId`, `previous`, `current`, `tx`), `hbarSent`, `hbarTx` |
| `fleet_test_vault` | **yes** | yes | P0 | `agent`, `amount?` (SaucerSwap USDC, default `"200"`) | `agent`, `order`, `outcome` (`refused`, `pending`, `unexpected-success`), `refusedBy` (`vault`, `allowance`, null), `tx`, `reason` |
| `fleet_test_sentinel` | no | no | P1 | `agent` (the Sentinel) | `agent`, `order`, `outcome` (`paused`, `pending`, `no-pause`), `pausedVaults` (`agentAccount`, `tx`) |
| `fleet_approve` | **yes** | yes | P2 | `agent`, `requestId` | `agent`, `requestId`, `tx` |

- **HCS ref** (`order`): `{ topicId, sequence, txId, url }`, the order written on `orders-<agent>`
  ("HCS ✓ ↗" in the panel). **Tx ref:** `{ txId, url }` ("vault ✓ ↗").
- **`fleet_launch` steps** (spec S6 § 4, in this order, the vault before the agent's birth):
  1 confirmation (no link), 2 vault created, 3 two allowances, 4 `orders-<agent>` created and
  `set-rules` published, 5 agent born in the host, 6 HBAR sent, journal created, ERC-8004
  identity, 7 `registerAgent` and `agents.json`. The panel shows "Starting 3/7: allowances set ↗".
- **`fleet_test_vault`:** writes the `test-vault` order; the host signs, with the agent key, a
  swap beyond the rules without its own check; the vault reverts (`CONTRACT_REVERT_EXECUTED`).
  `unexpected-success` is an alarm.

### Inputs

<!-- schema: FleetPlanInputSchema -->
```json
{ "instruction": "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" }
```

<!-- schema: FleetTopupInputSchema -->
```json
{ "agent": "dca-1", "saucerUsdc": "2", "hbar": "5" }
```

Unknown parameters are refused (strict inputs).

### `fleet_list`

<!-- schema: FleetListOutputSchema -->
```json
{
  "ok": true,
  "owner": "0.0.7019100",
  "agents": [
    {
      "id": "dca-1",
      "template": "smart-dca-plus",
      "aiModel": "deepseek/deepseek-v4.1-flash-1017",
      "account": "0.0.7019501",
      "vault": { "address": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4", "contractId": "0.0.7019502" },
      "journalTopic": "0.0.7019503",
      "ordersTopic": "0.0.7019504",
      "rulesHash": "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a",
      "bornAt": "2026-12-04T23:10:00Z"
    }
  ],
  "launches": [
    {
      "draftId": "draft-9b2e41",
      "step": 3,
      "stepLabel": "allowances set",
      "steps": [
        { "step": 1, "label": "confirmed", "url": null },
        { "step": 2, "label": "vault created", "url": "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000001" }
      ]
    }
  ]
}
```

### `fleet_plan`: the draft

`draft`: `draftId`, `template`, `aiModel`, `rules` (the rules JSON as it would be published),
`rulesHash`, `durationDays`, `totalBudget` (`saucerUsdc`, `circleUsdc`, `hbar`, base units),
`card` (the text the panel shows), `expiresAt`. `fleet_launch` sets `endsAt` again from the
launch time, so the confirmed rules and hash may differ from the draft's: the dialog shows the
final values.

<!-- schema: FleetPlanOutputSchema -->
```json
{
  "ok": true,
  "draft": {
    "draftId": "draft-7f3a9c",
    "template": "smart-dca-plus",
    "aiModel": "deepseek/deepseek-v4.1-flash-1017",
    "rules": {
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
    "rulesHash": "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a",
    "durationDays": 7,
    "totalBudget": { "saucerUsdc": "14000000", "circleUsdc": "2800000", "hbar": "2500000000" },
    "card": "Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14 USDC + 2.80 USDC AI + 25 HBAR",
    "expiresAt": "2026-12-05T09:00:00Z"
  }
}
```

### `fleet_stop`

<!-- schema: FleetStopOutputSchema -->
```json
{
  "ok": true,
  "agent": "dca-1",
  "state": "stopped",
  "order": {
    "topicId": "0.0.7019504",
    "sequence": 5,
    "txId": "0.0.7019100-1796458890-000000000",
    "url": "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000000"
  },
  "vaultTx": {
    "txId": "0.0.7019100-1796458890-000000001",
    "url": "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000001"
  },
  "allowancesZeroed": true,
  "allowanceTxs": [
    {
      "txId": "0.0.7019100-1796458890-000000002",
      "url": "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000002"
    }
  ]
}
```

### `fleet_test_vault`

<!-- schema: FleetTestVaultOutputSchema -->
```json
{
  "ok": true,
  "agent": "dca-1",
  "order": {
    "topicId": "0.0.7019504",
    "sequence": 6,
    "txId": "0.0.7019100-1796458800-000000000",
    "url": "https://hashscan.io/testnet/transaction/0.0.7019100-1796458800-000000000"
  },
  "outcome": "refused",
  "refusedBy": "vault",
  "tx": {
    "txId": "0.0.7019501-1796458800-000000000",
    "url": "https://hashscan.io/testnet/transaction/0.0.7019501-1796458800-000000000"
  },
  "reason": "refused by vault: over daily cap"
}
```

## Errors

| Code | When |
|---|---|
| `invalid-input` | the input does not match the tool's schema |
| `unknown-agent`, `unknown-draft`, `draft-expired` | as named |
| `no-recommendation` | `fleet_plan` was asked what to buy: "We do not recommend anything; we transcribe your rule." |
| `confirmation-unsupported` | I15: the host cannot show the dialog |
| `confirmation-declined` | I15: the person declined or cancelled |
| `confirmation-invalid` | I15: the mandatory field is missing, empty or wrong |
| `owner-wallet-missing` | no `owner.json` (the `init` wallet is never used instead) |
| `insufficient-funds` | not enough HBAR or USDC on the owner account |
| `agent-stopped` | the agent is stopped (killed or past its end date) |
| `not-supported` | the piece is not delivered (the Sentinel, the green light) |
| `network-error`, `host-unreachable`, `timeout` | as named |
| `chain-error` | a Hedera transaction failed; the message says which, with its link |

The message is English, for the person and the model, and never contains a key or a keyed URL.

<!-- schema: FleetLaunchOutputSchema -->
```json
{ "ok": false, "error": { "code": "confirmation-invalid", "message": "The total budget typed does not match 14 USDC + 2.80 USDC AI + 25 HBAR. Nothing was signed." } }
```

## `~/.config/<name>/agents.json`

The owner's local registry. Written by `fleet_launch`, read by the MCP only (never by the
panel's mod). Public data only. Schema: `AgentsJsonSchema`.

| Field | Type | Meaning |
|---|---|---|
| `version` | `1` | |
| `owner` | `0.0.x` or null | the owner's public account, never its key |
| `agents[]` | array | `id` (short name, unique), `template`, `aiModel`, `account`, `vault` (`{ address, contractId }` or null), `journalTopic`, `ordersTopic`, `rulesHash` (or null), `bornAt` |

<!-- schema: AgentsJsonSchema -->
```json
{
  "version": 1,
  "owner": "0.0.7019100",
  "agents": [
    {
      "id": "dca-1",
      "template": "smart-dca-plus",
      "aiModel": "deepseek/deepseek-v4.1-flash-1017",
      "account": "0.0.7019501",
      "vault": { "address": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4", "contractId": "0.0.7019502" },
      "journalTopic": "0.0.7019503",
      "ordersTopic": "0.0.7019504",
      "rulesHash": "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a",
      "bornAt": "2026-12-04T23:10:00Z"
    }
  ]
}
```

## The bridge's local status JSON

`GET http://127.0.0.1:<port>/local/status` (`BRIDGE_STATUS_PATH`), served by the bridge (lane D),
read by the panel's band every 15 s (spec S3 § 4, spec S7 § 8). No key, no request content.
Schema: `BridgeStatusSchema`.

| Field | Type | Meaning |
|---|---|---|
| `version`, `updatedAt` | `1`, ISO date-time | |
| `leaks.sentInClearToUnverifiedBytes` | integer | "Sent in clear to unverified machines": must stay 0 |
| `leaks.sentEncryptedToVerifiedBytes` | integer | bytes sent with HPKE to admitted machines |
| `leaks.requests` | integer | requests since the bridge started |
| `spend.day` | `YYYY-MM-DD` | the UTC day of the counter |
| `spend.spentToday`, `spend.dailyCap`, `spend.perCallCap` | base units | the `init` wallet's spending and its I11 caps |
| `machines.verified` | integer | machines verified on Hedera this session |
| `machines.gateway` | object | `account` (or null), `admitted`, `expiresAt` (or null) |

<!-- schema: BridgeStatusSchema -->
```json
{
  "version": 1,
  "updatedAt": "2026-12-05T08:21:30Z",
  "leaks": { "sentInClearToUnverifiedBytes": 0, "sentEncryptedToVerifiedBytes": 1843200, "requests": 24 },
  "spend": { "day": "2026-12-05", "spentToday": "150000", "dailyCap": "1000000", "perCallCap": "200000" },
  "machines": { "verified": 2, "gateway": { "account": "0.0.7019010", "admitted": true, "expiresAt": "2026-12-12T09:00:00Z" } }
}
```
