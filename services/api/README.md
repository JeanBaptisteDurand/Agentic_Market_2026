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
| `/api/machines` | each machine admitted by `EnclaveRegistry`: role, status, admission link, expiry, compose hash, system image, its proof on HCS, its ERC-8004 verdict, its public URL (`publicUrl`: from its newest `machine-proof` message, validated, never fetched; null without one) (`MachinesResponseSchema`) |
| `/api/skills` | the store: status (`flagged` included), price, split, receipts, votes, cost of a fake review, the creator and its earnings (`SkillsResponseSchema`) |
| `/api/skills/<id>` | one skill: fingerprints published and measured (I13), the manifest, the machine, the newest receipts (`SkillDetailSchema`) |
| `/api/skills/<id>/manifest[?version=]` | **the exact manifest bytes** whose keccak256 is the hash in `SkillRegistry` (I5), else `404`; header `x-manifest-hash` |
| `/api/ledger[?agent=&kind=&limit=]` | the books of the sealed agents (`ledger-<agent>` topics of the gateway, the data seller and each skill): each line, its payer's class, the three kinds of cost, each agent's `sales` and, for the data seller, `service` (its price now, stopped or not, its number of changes); a `service-change` line carries `change` (`event`, `service`, `previousAmount`, `reason`) and moves no money; a skill's split line with the code `plan-reserve` carries `kept` (`reason`, `amount`, `text`: what the machine kept for its next AI plan, shown as text, never summed) (`LedgerResponseSchema`). `agent` is a ledger topic, an account or a name (`gateway`, `data-seller`, a skill id); `kind` is one of the five kinds |
| `/api/revenue` | revenue split into external, funded by us and ours (I12), the faucet's grants, and whether the classification is complete (`RevenueResponseSchema`) |
| `/api/fleet?owner=<0.0.x>` | **exactly** `FleetResponseSchema` of `@am/sdk` (docs/contracts/fleet-api.md); an owner without agents gets `agents: []` |
| `/api/agents/<name>?owner=<0.0.x>` | **exactly** `AgentDetailSchema` |
| `/api/templates` | **exactly** `TemplatesResponseSchema`: only templates an agent really ran, and the data seller once it has sold (plus `priceSource`, ignored by readers) |
| `/api/owners` | the owners that have agents (`OwnersResponseSchema`) |

**Before a deployment.** While `deployments/hedera-testnet.json` is absent, every data route answers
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
- **Green light (I18):** the vault's `LargeRequested`, `LargeSwapRequested`, `LargeApproved`,
  `LargeExecuted` (every request the vault recorded, plus those the journal announced, newest
  first). A request is `pending` only while it is the latest of its action, from the agent
  registered when it was made (still the agent), and at most 1 h old (`REQUEST_TTL`); an approval
  lasts 30 minutes. The vault's amount and token win over the journal's; a swap request carries
  `action: "swap"` and `swap` (venue, path, tokens, minimum output) exactly as `LargeSwapRequested`
  recorded them (fleet-api.md).
- **Ledgers:** a sealed machine's `ledger-<agent>` topic is the first topic its account created
  (spec S2 § 1: its first transaction), for the roles `inference`, `data-seller` and `skill:<id>`.
  Lines that are not valid `ledger-line` messages, or that another account than the machine's paid
  for, are counted and skipped. Only the four money kinds are summed; a `service-change` line (the
  data seller's new price, stop or resume) is listed with what changed and its `amount` is the
  price after it, never added to revenue or costs. The data seller's `service` is its newest change
  or sale, whichever is newer (stopped when its newest change is a stop with no sale after it).
- **Data seller in `/api/templates`:** listed once one of its machines has a `revenue` line, with
  the price it asks now; `liveAgentUrl` is `<API_SITE_URL>/data-seller` while one of its machines
  is verified and not stopped.
- **A threshold order's reference** (`/api/agents/<name>`, `reference`): from `born.reference` when
  the host set it at activation, else from the first `watch` decision that set it (`data.refPrice`,
  `data.triggerPrice`), with that message's time and HashScan link; null while none is set; absent for
  other templates.
- **Threshold order's last action:** its host's own words (the `text` of its decisions, the
  `reason` of its final `stop`), filtered again and cut to 60 characters; it uses no AI. Every
  other agent's lines are written by the indexer from the structured fields.
- **Revenue classes (I12):** `config/accounts.hedera-testnet.json` lists our public accounts by
  role (`team` (5), `platform`, `operators`, `verifier`, `faucet`, `demoRunner`, `testAgents`; shape
  and meaning in `config/accounts.hedera-testnet.example.json`). Every role must be present (`[]`
  when empty); a file that does not match is ignored and `/api/health` says which roles are
  missing, which keys are unknown, which lists are wrong. Our machines and the demo owner
  (`API_DEMO_OWNER`) are added. The faucet's grants are read from its public USDC transfers and,
  with `API_FAUCET_SERVED_FILE`, from its `served.jsonl` (`sent` and `pending` both count as funded
  by us; a transaction the mirror node already showed counts once; an address-only line is matched
  to its account when the network has created it). A payment by an online agent counts as its
  owner's: every agent a vault ever registered, and every guardian it ever had (the Sentinels),
  not only its current ones. Until every list is filled, `/api/revenue` says `complete: false` with what is
  missing, and no external figure is served anywhere: `external` is `null` (totals, per agent, per
  line), a line that would be external or mixed is `unclassified`, and no skill creator is called
  external. One exception, reviewed by hand: the file's optional `confirmedExternal` lists the
  buyers the team confirmed in writing are none of its members' accounts, each with `account`,
  `confirmedOn` (YYYY-MM-DD), `by` and `source`. Their payments keep their class (`external`, or
  `mixed` beyond a faucet grant) and their external part meanwhile; the external figures then count
  those buyers only (`null` where none of them paid), and `/api/revenue` publishes the list under
  `classification.confirmedExternal`. An account listed there and in one of our roles makes the file
  invalid (nothing is then called external). Since December 6 the list holds `0.0.11744463`, the
  first outside buyer (confirmed by JB on December 5 and again on December 6).
- **The faucet's money moved on (I12, since 4/12):** each grant's USDC is followed on the mirror
  node to the accounts it was sent to (`src/faucetFollow.ts`): an account's tainted amount is its
  grant plus what tainted accounts moved to it, and it moves on, transfer after transfer, at most
  what it holds tainted; their payments to our agents are funded by us up to that amount. Transfers
  to our accounts and machines are not followed (a payment to a machine is revenue); an account's
  own payments do not lower what it can move on (the faucet's money may be counted twice as funded
  by us, never once as external). Bounded: 3 hops, 500 accounts, each read at most once a minute
  (40 reads a refresh), from its first tainted transfer. The public `faucetGrants` list keeps the
  direct grants only.
- **The settlement audit (since 4/12):** the machines write a revenue line when their facilitator
  says a payment settled; the indexer counts it only once the mirror node shows its `txId`
  succeeded, credited the machine's own account with Circle USDC and debited the line's payer
  (its `counterparty`). The revenue lines of one ledger naming one transaction (a gateway pack and
  its calls) are taken in their order on the topic: a line counts while it and the counted lines
  before it stay within what the transaction credited the machine and debited that payer; past
  that it is refused and takes nothing from the lines after it (`src/settlementAudit.ts`). Each
  revenue row says `settlement`: `verified` (counted), `pending` (not read yet, or not shown yet
  while no look-up after 180 s from the line has missed it: not counted yet) or `refused`
  (failed, crediting another account, not paid by the line's payer, past what it moved, or missed
  by a look-up after 180 s: never counted, its `payerClass` and `split` null, and `/api/health`
  lists how many). A transaction seen is final; one not seen is asked again on the next refreshes
  until 3 look-ups after the grace have missed it (then never again). 100 look-ups a refresh at
  most, 8 at once, the transactions never asked first: a restart or a backlog leaves revenue
  `pending`, and missing settlements cannot starve new ones.
- **Store:** `SkillRegistry` (`SkillPublished`, `SkillStatusChanged`, `CreatorSet`: the skill
  page's `idReassigned`, the id given to another creator for its next versions), `ReceiptVotes`
  (`Voted`, also of the earlier deployments listed in `API_PREVIOUS_RECEIPT_VOTES`, each receipt
  once, as `isUsed` decides),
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
  The rules are the newest `set-rules` text whose hash is the vault's (served parsed, `swapRoutes`
  included, with its hash); if the vault's own routes (`SwapRouteSet`) differ from them, an `other`
  alert says so. `pausedBy` is `sentinel` when the vault's guardian of that moment paused it.
  **The Sentinel** (`vault: null`, `watching`): each non-zero guardian of the vaults read (16 at
  most); its journal is the first topic its account created, whose `born` must be of the
  `sentinel` template with a certificate naming this key, the zero address as vault and the
  watched vaults' owner, signed by the host it names (shown only while that host is verified). Its
  orders topic is the newest topic the owner created in the 30 minutes before its birth that does
  not start with `set-rules` and matches every `order-ack` it journaled. Its state follows its
  journal and the `pause`, `resume`, `stop` orders it acknowledged.
  Allowances and HBAR are read every 4th refresh. Anyone can create a vault, so a refresh reads at
  most 64 vaults with an agent (or of a team or demo owner, those first) and 8 empty ones, in rotation; a
  transient failure on one vault or agent keeps its last read and is listed in `issues`.

## Settings

See `src/config.ts`: `API_HOST`, `API_PORT`, `API_DEPLOYMENTS_FILE`, `API_ACCOUNTS_FILE`,
`API_MANIFEST_DIRS`, `MIRROR_NODE_URL`, `API_REFRESH_MS`, `API_DEMO_OWNER`, `API_SITE_URL`,
`API_PREVIOUS_RECEIPT_VOTES`, `API_FAUCET_SERVED_FILE`. None is a
secret.
