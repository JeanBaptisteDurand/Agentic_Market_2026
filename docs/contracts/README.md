# Data contracts between lanes

The formats that two lanes exchange, in prose, with an example for each. The code is the
reference: every format is a zod schema exported by `@am/sdk` (`packages/sdk`), with its
TypeScript type of the same name without `Schema` (`FleetResponseSchema` → `FleetResponse`).
Every JSON example in these pages is parsed by its schema in the sdk tests
(`packages/sdk/test/docsExamples.test.ts`), so the pages and the code cannot drift apart.

| Page | What | Between |
|---|---|---|
| [`deployments.md`](deployments.md) | `deployments/hedera-testnet.json`, `deployments/vault-<owner>.json` | A → everyone (C for vaults) |
| [`fleet-api.md`](fleet-api.md) | `GET /api/fleet`, `GET /api/agents/:id`, `GET /api/templates` | B → D (panel), B (agent page) |
| [`fleet-tools.md`](fleet-tools.md) | the `fleet_*` MCP tools: inputs, outputs, errors, the confirmation rule I15; `agents.json`; the bridge status JSON | C → D |
| [`hcs-messages.md`](hcs-messages.md) | the messages of the six HCS topics, the rules JSON and `rulesHash` | A, C, E → B, D |
| [`receipts.md`](receipts.md) | receipts and birth certificates: the exact bytes hashed and signed (EIP-712) | A, E (machines) → D (bridge), E (`ReceiptVotes`), C (`AgentVault`) |

## Conventions (all pages)

- **Amounts** are strings of base units, never JSON numbers: `"150000"` is 0.15 USDC.
  - Circle USDC (`0.0.429274`) and SaucerSwap test USDC (`0.0.5449`): 6 decimals.
  - HBAR: tinybars, 8 decimals (`"2500000000"` is 25 HBAR).
  - Exception: tool inputs typed by a person or a model use decimal strings (`"2.00"`).
  - Helpers: `parseUsdc`, `formatUsdc`, `parseHbar`, `formatHbar` (bigint, no float).
- **Times:** ISO 8601 UTC with `Z` in display APIs (`"2026-12-05T08:00:12Z"`); unix seconds
  (integers) inside anything that is hashed or signed (rules, receipts, certificates).
- **Hedera ids:** `0.0.x`, no checksum. **Transaction ids:** the dash form
  `0.0.x-seconds-nanos` (nanos on 9 digits). **Consensus timestamps:** `seconds.nanos`.
- **EVM addresses:** lowercase inside hashed or signed JSON; elsewhere any case, with a valid
  EIP-55 checksum when mixed case.
- **Links:** HashScan testnet only, never with `@`:
  `https://hashscan.io/testnet/transaction/<0.0.x-seconds-nanos or seconds.nanos>`,
  `/account/0.0.x`, `/topic/0.0.x`, `/contract/0.0.x`, `/token/0.0.x` (`hashscan*Url` helpers).
- **No key, ever,** in any of these formats: only public data.
- **Readers** of API responses and tool outputs ignore unknown fields (a newer writer can add
  one); hashed and signed structures refuse unknown fields.
- **Text written by an AI** (an agent's reason) is filtered before it is stored (200
  characters, no link, no code, no instruction words: `filterReason`) and shown for display only.
