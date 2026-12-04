# Data contracts between lanes

The formats that two lanes exchange, in prose, with an example for each. The code is the
reference: every format is a zod schema exported by `@am/sdk` (`packages/sdk`), with its
TypeScript type of the same name without `Schema` (`FleetResponseSchema` → `FleetResponse`).
Every JSON example in these pages is parsed by its schema in the sdk tests
(`packages/sdk/test/docsExamples.test.ts`), so the pages and the code cannot drift apart.

| Page | What | Between |
|---|---|---|
| [`deployments.md`](deployments.md) | `deployments/hedera-testnet.json`, `deployments/vault-<owner>.json` | A → everyone (C for vaults) |
| [`fleet-api.md`](fleet-api.md) | `GET /api/fleet`, `GET /api/agents/<name>`, `GET /api/templates` | B → D (panel), B (agent page) |
| [`fleet-tools.md`](fleet-tools.md) | the `fleet_*` MCP tools: inputs, outputs, errors, the confirmation rule I15; `agents.json`; the bridge status JSON | C → D |
| [`hcs-messages.md`](hcs-messages.md) | the messages of the six HCS topics, the rules JSON and `rulesHash` | A, C, E → B, D |
| [`fleet-host-api.md`](fleet-host-api.md) | the fleet host's HTTP API: launch, activation, status, errors, the agent loop | C (fleet host) → C (`fleet_*` tools) |
| [`enclave-api.md`](enclave-api.md) | every machine's routes (`/attestation`, `/attestation/renew`, the sealed endpoint, x402) and the gateway's (`/v1/models`, `/model-attestation`, `/v1/credits`, the sealed AI routes) | A (machines) → D (bridge, MCP), the admission script, B |
| [`skill-machine.md`](skill-machine.md) | a sealed skill machine: the gate and the worker without network, the worker channel, inner `POST /run`, purchases for the worker (video-cut's plan), the split and its ledger lines, `GET /skill` | E (skill machines) → D (`skill_run`), B (indexer, site) |
| [`services.md`](services.md) | the demo runner (`/run`, `/left/run`), the faucet (`POST /`, `/served`), the I12 accounts, the verifier's report, `packageHash`, `imageId` and machine template, the discovery files | E → B (site, indexer), D (CLI), A (platform) |
| [`data-seller.md`](data-seller.md) | the data seller machine: `GET`/`POST /v1/snapshot` in x402, the signed snapshot, its receipt and ledger lines, the adaptive price and its `service-change` lines | E (data seller) → buyers, B (indexer, site) |
| [`measurement.md`](measurement.md) | the published measurement `results.json` (`MeasurementSchema`, version 1) | the measurement → B (site) |
| [`receipts.md`](receipts.md) | receipts and birth certificates: the exact bytes hashed and signed (EIP-712) | A, E (machines) → D (bridge), E (`ReceiptVotes`), C (`AgentVault`) |

## Conventions (all pages)

- **Amounts**, never floats; their form depends on the format:
  - on HCS, in receipts and ledger lines: strings of **base units** (`"150000"` is 0.15 USDC);
  - in the rules JSON (read by Foundry): JSON **integers** in base units (`400000`); the one
    uint256 there, a swap route's `minRate`, is a decimal string once it is above 2^53 − 1;
  - in display APIs (`/api/*`, `fleet_*` inputs and outputs, the bridge status): exact
    **decimal strings in token units** (`"0.15"`), as the panel reads them;
  - Circle USDC (`0.0.429274`) and SaucerSwap test USDC (`0.0.5449`): 6 decimals; HBAR:
    8 decimals (tinybars). Helpers: `parseUsdc`, `formatUsdc`, `parseHbar`, `formatHbar` (bigint).
- **Times:** ISO 8601 UTC with `Z` in display APIs (`"2026-12-05T08:00:12Z"`); unix seconds
  (integers) inside anything that is hashed or signed (rules, receipts, certificates).
- **Names:** in display APIs, `template` and `aiModel` are display names (`Smart DCA+`,
  `DeepSeek V4.1 Flash`); on HCS and in hashed structures, ids (`smart-dca-plus`,
  `deepseek/deepseek-v4.1-flash-1017`). Convert with `templateLabel`, `aiModelLabel`.
- **Who is the reference:** the contracts on `main` for what is signed or hashed (EIP-712 types,
  the rules JSON, `policyOf`); the panel on `main` for what it reads (API sub-fields, tool
  arguments and results). These pages follow both.
- **Hedera ids:** `0.0.x`, no checksum. **Transaction ids:** the dash form
  `0.0.x-seconds-nanos` (nanos on 9 digits). **Consensus timestamps:** `seconds.nanos`.
- **EVM addresses:** lowercase in receipts, certificates and the rules we write; elsewhere any
  case, with a valid EIP-55 checksum when mixed case.
- **Links:** HashScan testnet only, never with `@`:
  `https://hashscan.io/testnet/transaction/<0.0.x-seconds-nanos or seconds.nanos>`,
  `/account/0.0.x`, `/topic/0.0.x`, `/contract/0.0.x`, `/token/0.0.x` (`hashscan*Url` helpers).
- **No key, ever,** in any of these formats: only public data.
- **Readers** of API responses and tool outputs ignore unknown fields (a newer writer can add
  one); hashed and signed structures refuse unknown fields.
- **Text written by an AI** (an agent's reason) is filtered before it is stored (200
  characters, no link, no code, no instruction words: `filterReason`) and shown for display only.
- **The names of a skill** (its id, its tool, its inputs and outputs) reach the local agent in
  the generated `SKILL.md`, so `SkillManifestSchema` runs `checkSkillName` on each (I4): plain
  ASCII after NFKC, 5 words at most, and, split at hyphens, underscores, capitals and digits,
  no instruction word of the summary filter and no secret or order word (`paste`, `seed`,
  `password`, `obey`, `must`…); glued together (a skill id has no capitals), none of those words
  or phrases of 4 letters or more (`pasteseed`, `youare`), and no name starting with `run`. A few
  ordinary words that hold one are let through whole (`transcript`, `description`, `shoulder`).
  A manifest with such a name is refused by every reader: the verifier marks it `rejected`,
  `skill_add` installs nothing. The only exception is an input named exactly `instruction` (the
  word `skill_run` uses). Refusal messages never quote the name.
- **The media types of a skill** are printed in `SKILL.md` too: each one is from the sdk's fixed
  table `SKILL_FILE_MEDIA_TYPES` (the extensions `skill_run` can upload) or a whole family
  (`video/*`, `audio/*`, `image/*`, `text/*`, `application/*`); anything else is refused.
