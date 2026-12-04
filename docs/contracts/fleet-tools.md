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
- **Names:** the fields are the ones the panel already sends and reads (`packages/claude-plugin`,
  merged on 3/12): `{ agent }`, `{ agent, zeroAllowances }`, `{ agent, id }`; results
  `{ hcs, vault, message }`; launches with `stepLinks`; the draft's `summary`, `maxPerOperation`…
- **Amounts** are decimal strings in token units (`"2.00"`), in inputs and outputs. `template`
  and `aiModel` are display names (`Smart DCA+`, `DeepSeek V4.1 Flash`).
- **Agent names:** `agent` is the short name of `agents.json` (`dca-1`). A new agent's name is
  never one the owner already uses: `fleet_plan` and `fleet_launch` take the names of `agents.json`
  **and** the names the indexer knows for the owner (`GET <apiBaseUrl>/api/fleet?owner=<0.0.x>`,
  B13: a second workstation or a fresh `init` has an empty `agents.json`, and the indexer shows only
  the newest of two agents with one name). The indexer's answer is read leniently (another owner's
  answer, a malformed row or a name that is not a valid agent name is ignored; 256 rows at most),
  only to avoid a clash, and waited for 4 s at most: down, slow or malformed, it never fails the plan.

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
- The same rule applies to a call from the model and to a button of the panel. The panel never
  sends an amount it chose, nor a confirmation: `fleet_topup` from the panel carries only
  `agent`, and the dialog asks for the amounts.
- `fleet_pause` and `fleet_stop` do not spend: no I15 dialog (the safe direction stays one call).
  `fleet_stop` takes `zeroAllowances` (the panel asks "Stop for good? Also set its allowances to 0?",
  box unticked).
- `fleet_resume` spends nothing itself, but it lets a paused agent spend again: since 4/12 (red
  team, goal 3) it opens the same dialog, with a box to tick ("I confirm: resume dca-1"), so that
  text from the network (a journal reason, a host's error) cannot get the assistant to undo the
  owner's or the Sentinel's pause. It answers the same `confirmation-*` codes.
- `skill_run` and the bridge never open this dialog: they stay under the I11 caps.
- What we say: "A human confirms in a dialog, and the vault and the network cap the spend anyway."

## The tools

| Tool | Spends (I15) | Panel | Priority | Input | Output (when `ok`) |
|---|---|---|---|---|---|
| `fleet_list` | no | yes | P0 | `{}` | `owner` (`0.0.x` or null, never a key), `agents` (the entries of `agents.json`), `launches` (`draftId`, `step` 1 to 7, `stepLabel`, `stepLinks`) |
| `fleet_plan` | no | no | P0 | `instruction` (the person's sentence, 500 at most) | `draft` (below). Signs nothing, recommends nothing |
| `fleet_launch` | **yes** | no | P0 | `draftId` | `agent` (its new `agents.json` entry), `stepLinks` (one link per step with a transaction), `message` |
| `fleet_status` | no | no | P0 | `agent` | `agent`: the same object as one agent of `/api/fleet` (fleet-api.md) |
| `fleet_logs` | no | yes | P0 | `agent`, `limit?` (1 to 50, default 20) | `agent`, `lines` (journal lines as in `/api/agents/…`, reasons filtered) |
| `fleet_pause` | no | yes | P0 | `agent` | `agent`, `state`, `hcs` (link of the order), `vault` (link of the vault call, or null), `message` |
| `fleet_resume` | no (dialog: a box to tick) | yes | P0 | `agent` | same as `fleet_pause` |
| `fleet_stop` | no | yes | P0 | `agent`, `zeroAllowances?` | same, plus `allowancesZeroed` and `allowanceLinks` |
| `fleet_topup` | **yes** | yes | P0 | `agent`, and optionally `saucerUsdc`, `circleUsdc`, `hbar` (the dialog asks for what is missing) | `agent`, `allowances` (`tokenId`, `previous`, `current`, `link`: the one allowance transaction that raised them all, on HashScan), `hbarSent`, `hbarLink` (the HBAR transfer, or null), `vault` (optional, since 4/12: the allowance transaction, or null when none was raised), `links` (optional, since 4/12: every transaction signed, once each, allowances then HBAR, 4 at most; the panel draws them through its safe-link rule), `message` ("Topped up dca-1: 2 changes signed · allowances ✓ · HBAR ✓", naming each transaction signed) |
| `fleet_test_vault` | **yes** | yes | P0 | `agent`, `amount?` (SaucerSwap USDC, default `"200"`) | `agent`, `hcs`, `vault` (the refused transaction), `outcome` (`refused`, `pending`, `unexpected-success`), `refusedBy` (`vault`, `allowance`, null), `reason`, `message`. An amount the vault's rules allow (≤ the per-operation maximum and what is left of the daily cap) is refused before the dialog, and the host never sends one either: the host sends the test swap with a minimum output no pool can pay (`2^256 − 1`), so even a test the vault lets through (a stale reading of the 24 h window) never becomes a real swap |
| `fleet_test_sentinel` | no | no | P1 | `agent` (the Sentinel) | `agent`, `hcs`, `outcome` (`paused`, `pending`, `no-pause`), `pausedVaults` (`agentAccount`, `link`), `message` |
| `fleet_approve` | **yes** | yes | P2 | `agent`, `id` (the request id of `approvals[]`) | `agent`, `id`, `vault` (link of `approve(id)`), `message`. Refused before any signature when the request is not the latest of its action, is older than 1 h (`REQUEST_TTL`) or comes from a former agent (the vault would revert). For a large swap, the dialog shows the exact terms the approval binds (tokens, venue, pool fees, minimum output), read from the request's `LargeSwapRequested` event and checked against `requestOf(id).terms`; it refuses when they cannot be read or do not match |

- **`hcs` and `vault`** are the order's two proofs, HashScan links ("HCS ✓ ↗ · vault ✓ ↗");
  `message` is one English line for the person.
- **`fleet_launch` steps** (spec S6 § 4, in this order, the vault before the agent's birth):
  1 confirmation, 2 vault created (then `associateTokens()`), 3 two allowances,
  4 `orders-<agent>` created and `set-rules` published, 5 agent born in the host, 6 HBAR sent,
  journal created, ERC-8004 identity, 7 `registerAgent` and `agents.json`. The panel shows
  "Starting 3/7: allowances set ↗".
- **Before the dialog, `fleet_launch` also** (red team goal 6; nothing signed, nothing opened when
  one fails):
  - checks that `owner.json` holds the key the mirror node shows for the owner account (a single
    ECDSA or ED25519 key): the fleet host takes only launches signed with it. A changed key gives
    `owner-wallet-missing` ("The key in owner.json is not the key Hedera shows for 0.0.x …"); a key
    list or a threshold key, `not-supported`. Without `owner.json`: `owner-wallet-missing`, "… the
    fleet host takes only launches signed with the owner key. Import or create the owner wallet
    first; nothing was signed." There is nothing else to do: the signing is automatic;
  - measures the **price floor** again: each route is quoted for the per-operation maximum (the
    order's amount), and its `minRate` is half of that rate (`ROUTE_FLOOR_BPS`, `routeFloor` in
    `plan.ts`). A route that does not quote is left out of the rules (the dialog says so); none:
    `network-error`, "… the vault's price floor cannot be set. Nothing was signed". The dialog says
    "Price floor, held by the vault: at least 0.2119 HBAR per USDC on V2 and 0.1973 HBAR per USDC on
    V1 (50 % of what each pool gives now for 0.50 USDC). The vault refuses any swap that would get
    less, whatever the fleet host sends; while the agent runs the floor can only be raised.", and
    `createVault` gets these floors.
- **Step 5 is signed** (`auth`, docs/contracts/fleet-host-api.md): the body, the host's admitted
  address and a 5-minute validity, with the owner key; each try on a `busy` host signs again.
- **`fleet_test_vault`:** writes the `test-vault` order; the host signs, with the agent key, a
  swap beyond the rules without its own check; the vault reverts (`CONTRACT_REVERT_EXECUTED`,
  "AgentVault: over daily cap"). `unexpected-success` is an alarm.

### Inputs

<!-- schema: FleetPlanInputSchema -->
```json
{ "instruction": "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" }
```

<!-- schema: FleetStopInputSchema -->
```json
{ "agent": "dca-1", "zeroAllowances": true }
```

<!-- schema: FleetTopupInputSchema -->
```json
{ "agent": "dca-1" }
```

<!-- schema: FleetApproveInputSchema -->
```json
{ "agent": "dca-1", "id": "3" }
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
      "template": "Smart DCA+",
      "templateId": "smart-dca-plus",
      "aiModel": "DeepSeek V4.1 Flash",
      "account": "0.0.7019501",
      "vault": "0.0.7019502",
      "vaultAddress": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
      "journalTopic": "0.0.7019503",
      "ordersTopic": "0.0.7019504",
      "rulesHash": "0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882",
      "bornAt": "2026-12-04T23:10:00Z"
    }
  ],
  "launches": [
    {
      "draftId": "draft-9b2e41",
      "step": 3,
      "stepLabel": "allowances set",
      "stepLinks": ["https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000001"]
    }
  ]
}
```

### `fleet_plan`: the draft

`draft`: `draftId`, `summary` (the card's line), `template`, `aiModel`, `maxPerOperation`,
`dailyCap`, `days`, `budgetUsdc` (SaucerSwap USDC), `budgetAiUsdc` (Circle USDC for the AI),
`budgetHbar`, `rules` (the rules as they would be published), `expiresAt`. `fleet_launch` sets
`endsAt` again from the launch time, and measures the routes' price floor again, so the confirmed
rules and hash may differ from the draft's: the dialog shows the final values.

**The price floor** (Smart DCA+ and the threshold order; red team goal 6): `fleet_plan` quotes each
route for the per-operation maximum (the pools' own rate, never an oracle: the test pools price HBAR
about 47 times above the oracles) and drafts half of it as the route's `minRate` (an 18-decimal rate
in base units, a decimal string above 2^53). The summary ends with the lower of the two floors,
" · floor ≥ 0.1973 HBAR/USDC" (the AI's count is dropped first when the line would pass 160
characters), or " · price floor set at launch" when the pools cannot be quoted now (`minRate` 0 in
the draft).

**What `fleet_plan` recognizes** (spec S6 § 2 to § 2 quinquies; the draft's fields are the same):

| Sentence (example) | Template | Rules | Host params |
|---|---|---|---|
| "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" | `smart-dca-plus` | SaucerSwap USDC (trading) and Circle USDC (its AI top-up), both routes | `{}` |
| … "without AI" (or "no AI", "rules only") | `smart-dca-plus`, `aiModel` null | SaucerSwap USDC only, `topUpToken` = it, `topUpDailyCap` 0; `budgetAiUsdc` "0.00" | `{}` |
| "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday" (also "… once when HBAR drops 5% below today's price", "for 3 days") | `threshold-order`, `aiModel` null, `turnSeconds` 1800 | SaucerSwap USDC only, `dailyCap` = `maxPerOp` = the order's amount, `topUpDailyCap` 0, no recipient, both routes; `endsAt` = the end of the named day, 24:00 UTC ("until Sunday"), or now + N days (default 7) | `{ "thresholdBps": 100 }` |
| "Watch my agents …" | `sentinel` | zero-spend rules | `{}` |

- **The threshold order:** `budgetUsdc` is the order's amount (it swaps once), `days` the whole days
  until its end; a fixed end ("until Sunday") is kept at launch, a duration counts from the launch;
  a draft whose end is less than 10 minutes away is refused at launch (`draft-expired`). Selling,
  a stop-loss, a fixed price ("below 0.045") and a threshold outside 0.1 % to 50 % are refused.
- **The green light** ("Above 1 USDC, ask me first", "ask me before any trade over 0.40 USDC"):
  `softLimit` of the trading token in the rules (the vault's `softLimitOf`), for Smart DCA+ and the
  threshold order. At or above the per-operation maximum (the order's amount) it would never
  trigger: `invalid-input`, "… would never trigger: a trade is at most 0.50 USDC …". The launch
  dialog then says "Above 1.00 USDC it asks you first …".
- **The launch** gives an allowance only for the tokens the agent may spend (no Circle USDC
  allowance without AI), and sends the draft's params to the host (`POST /agents`, `params`).
- **The AI's cadence and budget** (rehearsal 2): an agent whose sentence names no cadence turns
  every hour (one AI decision at most per turn). The draft's `summary` gives the AI's total with
  its count, "+ 2.80 USDC AI (24/day × 0.015)" (the short "+ 2.80 USDC AI" when the line would pass
  160 characters). A total AI budget over **20 USDC** is refused (`invalid-input`): "An AI decision
  every 1 min for 3 days could cost 71.28 USDC (1440 a day at 0.015 USDC, plus 10 %), over the 20
  USDC an agent's AI may cost. Say "every hour" (about 1.20 USDC) or "without AI"." The advice
  always passes: when every hour is over the cap too (a dearer model, many days), it says the most
  days that fit, "Say "every hour" for 15 days at most (about 19.80 USDC), or "without AI"."
  `fleet_launch` refuses an older or hand-edited draft over it too, before the dialog, whatever its
  `aiModelId`, and a draft with no AI model but a Circle USDC budget. The I15 dialog says "Its AI decisions:
  DeepSeek V4.1 Flash, one at most per turn every 1 h (24 a day), 2.80 USDC at most in all.", and
  over **5 USDC** adds "Warning: a large AI budget (over 5 USDC), and the vault gets an allowance of
  all of it. …" (then "every hour" for a faster cadence, "fewer days" when already hourly).

<!-- schema: FleetPlanOutputSchema -->
```json
{
  "ok": true,
  "draft": {
    "draftId": "draft-7f3a9c",
    "summary": "Draft: Smart DCA+ · 0.50/trade · 2.00/day · 7 days · total budget 14 USDC + 2.80 USDC AI (24/day × 0.015) + 25 HBAR · floor ≥ 0.1973 HBAR/USDC",
    "template": "Smart DCA+",
    "aiModel": "DeepSeek V4.1 Flash",
    "maxPerOperation": "0.50",
    "dailyCap": "2.00",
    "days": 7,
    "budgetUsdc": "14",
    "budgetAiUsdc": "2.80",
    "budgetHbar": "25",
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
        { "venue": "V2", "path": "0x0000000000000000000000000000000000001549000bb80000000000000000000000000000000000003ad2", "minRate": "21190403000000000000" },
        { "venue": "V1", "path": "0x00000000000000000000000000000000000015490000000000000000000000000000000000003ad2", "minRate": "19734684000000000000" }
      ]
    },
    "expiresAt": "2026-12-05T09:00:00Z"
  }
}
```

### An order: `fleet_pause`, `fleet_resume`, `fleet_stop`

<!-- schema: FleetStopOutputSchema -->
```json
{
  "ok": true,
  "agent": "dca-1",
  "state": "stopped",
  "hcs": "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000000",
  "vault": "https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000001",
  "message": "Stopped · HCS ✓ · vault ✓ · allowances set to 0",
  "allowancesZeroed": true,
  "allowanceLinks": ["https://hashscan.io/testnet/transaction/0.0.7019100-1796458890-000000002"]
}
```

### `fleet_test_vault`

<!-- schema: FleetTestVaultOutputSchema -->
```json
{
  "ok": true,
  "agent": "dca-1",
  "hcs": "https://hashscan.io/testnet/transaction/0.0.7019100-1796458800-000000000",
  "vault": "https://hashscan.io/testnet/transaction/0.0.7019501-1796458800-000000000",
  "outcome": "refused",
  "refusedBy": "vault",
  "reason": "refused by vault: over daily cap",
  "message": "Refused by vault: 200 > daily cap"
}
```

## Errors

| Code | When |
|---|---|
| `invalid-input` | the input does not match the tool's schema; also a draft whose AI budget is over 20 USDC (`fleet_plan`, and `fleet_launch` for an older draft) |
| `unknown-agent`, `unknown-draft`, `draft-expired` | as named |
| `no-recommendation` | `fleet_plan` was asked what to buy: "We do not recommend anything; we transcribe your rule." |
| `confirmation-unsupported` | I15: the host cannot show the dialog |
| `confirmation-declined` | I15: the person declined or cancelled |
| `confirmation-invalid` | I15: the mandatory field is missing, empty or wrong |
| `owner-wallet-missing` | no `owner.json` (the `init` wallet is never used instead); for `fleet_launch`, also an `owner.json` whose key is not the one the mirror node shows for the owner account (the fleet host takes only launches signed with it) |
| `insufficient-funds` | not enough HBAR or USDC on the owner account |
| `agent-stopped` | the agent is stopped (killed or past its end date) |
| `not-supported` | the piece is not delivered (selling, a stop-loss, a fixed-price order, an asset other than HBAR); also the data seller's sentence ("Launch an agent that sells a Hedera price snapshot …"): it is a machine of its own, not a fleet host agent, and the message points to its page (`<site>/data-seller`, the MCP's API base, or "our site's /data-seller page") |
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
| `agents[]` | array | `id` (short name, unique), `template` (display name), `templateId?` (`smart-dca-plus`), `aiModel` (display name or null), `account`, `vault` (`0.0.x` or null), `vaultAddress?`, `journalTopic`, `ordersTopic`, `rulesHash` (or null), `bornAt` |

<!-- schema: AgentsJsonSchema -->
```json
{
  "version": 1,
  "owner": "0.0.7019100",
  "agents": [
    {
      "id": "dca-1",
      "template": "Smart DCA+",
      "templateId": "smart-dca-plus",
      "aiModel": "DeepSeek V4.1 Flash",
      "account": "0.0.7019501",
      "vault": "0.0.7019502",
      "vaultAddress": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
      "journalTopic": "0.0.7019503",
      "ordersTopic": "0.0.7019504",
      "rulesHash": "0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882",
      "bornAt": "2026-12-04T23:10:00Z"
    }
  ]
}
```

## The bridge's local status JSON

`GET http://127.0.0.1:<port>/local/status` (`BRIDGE_STATUS_PATH`), served by the bridge (lane D),
for the panel's band (spec S3 § 4, spec S7 § 8). No request content. **Needs the bridge's local
token** (since PR #73): `authorization: Bearer <token>` or `x-api-key: <token>`, read from the 0600
`bridge-token` file in the config folder; without it, 401 (with a nonce in `x-bridge-nonce`, the
401 carries only the bridge's `x-bridge-proof`, never the status). No panel code reads this route on
`main` yet; whoever builds the band must read the token file. Schema: `BridgeStatusSchema`.

| Field | Type | Meaning |
|---|---|---|
| `version`, `updatedAt` | `1`, ISO date-time | |
| `leaks.sentInClearToUnverifiedBytes` | integer | "Sent in clear to unverified machines": must stay 0 |
| `leaks.sentEncryptedToVerifiedBytes` | integer | bytes sent with HPKE to admitted machines |
| `leaks.requests` | integer | requests since the bridge started |
| `spend.day` | `YYYY-MM-DD` | the UTC day of the counter |
| `spend.spentToday`, `spend.dailyCap`, `spend.perCallCap` | decimal, Circle USDC | the `init` wallet's spending and its I11 caps, in token units |
| `machines.verified` | integer | machines verified on Hedera this session |
| `machines.gateway` | object | `account` (or null), `admitted`, `expiresAt` (or null) |

<!-- schema: BridgeStatusSchema -->
```json
{
  "version": 1,
  "updatedAt": "2026-12-05T08:21:30Z",
  "leaks": { "sentInClearToUnverifiedBytes": 0, "sentEncryptedToVerifiedBytes": 1843200, "requests": 24 },
  "spend": { "day": "2026-12-05", "spentToday": "0.15", "dailyCap": "1", "perCallCap": "0.20" },
  "machines": { "verified": 2, "gateway": { "account": "0.0.7019010", "admitted": true, "expiresAt": "2026-12-12T09:00:00Z" } }
}
```
