# `@am/api`: the indexer (spec S4 § 2)

Reads the public Hedera testnet mirror node and serves what the site and the panel show, as JSON
cached in memory and rebuilt every 8 s (5 to 60 s, `API_REFRESH_MS`). It holds no key and calls no
JSON-RPC relay: every number comes from the mirror node, with its HashScan link (never with `@`).

```sh
pnpm --filter @am/api start      # http://127.0.0.1:8788
pnpm --filter @am/api test       # offline, on a fake mirror node shaped like recorded responses
```

## Routes

All `GET`, open CORS, `cache-control: public, max-age=5`. Every query parameter is checked; an
unknown or repeated one is a `400`. Errors are `{ error, message, missing?, retryAfterSeconds? }`
(`ApiErrorSchema`).

| Route | Answer (schema) |
|---|---|
| `/api/health` | the indexer's state, the deployment it read, the components, the issues (`HealthSchema`); always `200` |
| `/api/machines` | each machine admitted by `EnclaveRegistry`: role, status, admission link, expiry, compose hash, system image, its proof on HCS, its ERC-8004 verdict (`MachinesResponseSchema`) |
| `/api/skills` | the store: status (`flagged` included), price, split, receipts, votes, cost of a fake review, the creator and its earnings (`SkillsResponseSchema`) |
| `/api/skills/<id>` | one skill: fingerprints published and measured (I13), the manifest, the machine, the newest receipts (`SkillDetailSchema`) |
| `/api/skills/<id>/manifest[?version=]` | **the exact manifest bytes** whose keccak256 is the hash in `SkillRegistry` (I5), else `404`; header `x-manifest-hash` |
| `/api/ledger[?agent=&kind=&limit=]` | the books of the sealed agents (`ledger-<agent>` topics): each line, its payer's class, the three kinds of cost (`LedgerResponseSchema`) |
| `/api/revenue` | revenue split into external, funded by us and ours (I12), the faucet's grants, and whether the classification is complete (`RevenueResponseSchema`) |
| `/api/fleet?owner=<0.0.x>` | **exactly** `FleetResponseSchema` of `@am/sdk` (docs/contracts/fleet-api.md); an owner without agents gets `agents: []` |
| `/api/agents/<name>?owner=<0.0.x>` | **exactly** `AgentDetailSchema` |
| `/api/templates` | **exactly** `TemplatesResponseSchema`: only templates an agent really ran (plus `priceSource`, ignored by readers) |
| `/api/owners` | the owners that have agents (`OwnersResponseSchema`) |

**Not deployed yet.** While `deployments/hedera-testnet.json` is absent, every data route answers
`503 {"error":"not-deployed","missing":["deployments/hedera-testnet.json"]}`; while a route's contract
is missing from it, `missing` names the contract (`EnclaveRegistry` for machines, ledgers and revenue,
`SkillRegistry` for the store, `AgentVaultFactory` for the fleet). The file is re-read at every refresh:
a deployment is picked up without a restart. Before the first read: `503 warming-up`; if the mirror
node cannot be read and nothing is cached yet: `503 unavailable`. After that, a failed read keeps the
last snapshot (its `updatedAt` ages) and `/api/health` says `degraded`.

## Where each number comes from (public data only)

- **Machines:** `EnclaveRegistry` events (`EnclaveAdmitted`, `ImageAllowed` for the compose hash,
  `ImageDisallowed`, `OsAllowed`, `OsDisallowed`, `EnclaveRevoked`, `OperatorSet`,
  `ValidationAnswered`, `ValidationWithdrawn`) and `SkillRegistry`'s statuses; the `machine-proof`
  on the `machines` topic for the system image (only messages paid by a platform or operator
  account count, once the accounts file lists one). A machine is verified as
  `EnclaveRegistry.isAdmittedRoleId` decides: admitted, not expired, not revoked, its image and
  system image still allowed and not disallowed since the admission (a disallow then a re-allow
  ends it), and, for `skill:<id>`, a `verified` or `flagged` version still naming its image (I13).
  The operator is the one named by `OperatorSet`; `EnclaveAdmitted.sender` gets no right and is
  not shown. A verdict withdrawn after its last answer is not shown.
- **Green light (I18):** the vault's `LargeRequested`, `LargeApproved`, `LargeExecuted`. A request
  is `pending` only while it is the latest of its action, from the agent registered when it was
  made (still the agent), and at most 1 h old (`REQUEST_TTL`); an approval lasts 30 minutes.
- **Ledgers:** a sealed machine's `ledger-<agent>` topic is the first topic its account created
  (spec S2 § 1: its first transaction). Lines that are not valid `ledger-line` messages, or that
  another account than the machine's paid for, are counted and skipped.
- **Revenue classes (I12):** `config/accounts.hedera-testnet.json` lists our public accounts (the
  5 team members, platform, operators, faucet, demo button, test agents); our machines and the demo
  owner (`API_DEMO_OWNER`) are added. The faucet's grants are read from its public USDC transfers.
  A payment by an online agent counts as its owner's: every agent a vault ever registered, not only
  its current one. Until every list is filled, `/api/revenue` says `complete: false` with what is
  missing, and no external figure is served anywhere: `external` is `null` (totals, per agent, per
  line), a line that would be external or mixed is `unclassified`, and no skill creator is called
  external.
- **Store:** `SkillRegistry` (`SkillPublished`, `SkillStatusChanged`), `ReceiptVotes` (`Voted`),
  the `verify` and `skills` (HCS-2) topics (a verify report is shown only if its hash is the one
  `SkillStatusChanged` recorded), the skill machine's ledger. Manifest bytes come from
  `API_MANIFEST_DIRS` (`<dir>/<skill>/manifest.json`), indexed by keccak256.
- **Fleet:** the factory's `VaultCreated`, then each vault's own events: the constructor emits every
  rule, then pauses, kills, the agent's registration and each spend. The day's spend is the vault's
  own window (25 one-hour buckets). The agent's journal is the first topic its account created; its
  first message must be `born`, whose certificate must name this agent, vault and owner and be
  verified as signed by the registered host (else the agent is skipped). The host is shown only
  while its machine is verified; otherwise `host` is `null` and an `other` alert says why. The
  orders topic is the one `born` names (`ordersTopic`, if the host writes it), else the first topic
  the owner created after the vault whose first message is `set-rules` with the vault's rules hash.
  Allowances and HBAR are read every 4th refresh. Anyone can create a vault, so a refresh reads at
  most 64 vaults with an agent (or of a team or demo owner) and 8 empty ones, in rotation; a
  transient failure on one vault or agent keeps its last read and is listed in `issues`.

## Settings

See `src/config.ts`: `API_HOST`, `API_PORT`, `API_DEPLOYMENTS_FILE`, `API_ACCOUNTS_FILE`,
`API_MANIFEST_DIRS`, `MIRROR_NODE_URL`, `API_REFRESH_MS`, `API_DEMO_OWNER`, `API_SITE_URL`. None is a
secret.
