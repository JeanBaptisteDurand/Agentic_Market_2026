# The HOL directory: our listings in Hashgraph Online's registry (HCS-10, HCS-11, HCS-14)

Spec S5 § 5 and S6 § 4 bis (P2): "register `video-cut` first, then the night agent". HOL's
directory does not read Hedera's ERC-8004 identities by itself: an agent appears there through an
HCS-10 registration (R-ERC § 2.2). Code: `ops/src/hol/`, script `ops/scripts/register-hol.ts`,
runbook step 12 bis. Lane `hol`, December 4, 2026.

## What the standards say (sources read on December 4, 2026)

| Fact | Label | Source |
|---|---|---|
| An HCS-10 agent is a Hedera account whose memo points to its HCS-11 profile, with an **inbound** topic (memo `hcs-10:0:{ttl}:0:{accountId}`; public, submit key, or fee) and an **outbound** topic (memo `hcs-10:0:{ttl}:1`, submit key); it joins a registry topic with `{"p":"hcs-10","op":"register","account_id":"0.0.x","m":"…"}` (transaction memo `hcs-10:op:0:0`) | VERIFIED | HCS-10 standard text, `references/hcs-10.md` of `github.com/hashgraph-online/petal-platform` (pushed 2026-11-16) |
| HCS-11: account memo `hcs-11:<protocol reference>`, e.g. `hcs-11:hcs://1/0.0.x`; profile fields `version`, `type` (1 = AI agent), `display_name`, `alias`, `bio`, `socials`, `uaid`, `properties` (free object), `inboundTopicId`, `outboundTopicId`, `base_account`; AI agent: `aiAgent.type` (0 manual, 1 autonomous), `aiAgent.capabilities` (numbers), `aiAgent.model`, `aiAgent.creator` | VERIFIED | `references/hcs-11.md`, same repository |
| `base_account`: "the controlling base account when profiles reuse key material"; HCS-15 "petal" accounts share the base account's key, each with its own HCS-11 profile | VERIFIED | `references/hcs-11.md`, `references/hcs-15.md` |
| HCS-1 file topic: memo `<sha256>:zstd:base64`, a submit key, **no admin key**; zstd, base64, chunks `{"o":n,"c":"…"}` of at most 1024 bytes, the first starting `data:<mime>;base64,` | VERIFIED | `references/hcs-1.md` |
| The official SDK is `@hashgraphonline/standards-sdk` **0.1.192** (published 2026-10-19). `@hol-org/standards-sdk` 0.1.192 is a re-export whose published `package.json` depends on `workspace:*`: not installable | VERIFIED | `npm view` on 2026-12-04; the tarballs |
| The SDK's registry is the "guarded registry" at `https://moonscape.tech` (`guardedRegistryBaseUrl`): `POST /api/request-register {accountId}` with `X-Network`, the registry checks the profile (it needs `inboundTopicId` and `outboundTopicId`) and returns a transaction the agent executes; `POST /api/request-confirm {transaction_id}` until `success`; `GET /api/registrations?accountId=&network=` lists | VERIFIED (code) | SDK 0.1.192 `dist/es` (`HCS10BaseClient.executeRegistration`, `checkRegistrationStatus`, `findRegistrations`) |
| HOL reads a profile through the mirror node (account memo) and its CDN `kiloscribe.com/api/inscription-cdn/<topic>?network=testnet` | VERIFIED (code) | SDK 0.1.192 `HCS11Client.fetchProfileByAccountId` |
| The registry's transaction is a consensus message to the registry topic, paid by the agent | ESTIMATED | the SDK only executes the bytes; our check refuses anything else (below) |
| HOL's CDN serves an HCS-1 topic we wrote ourselves (not through Kiloscribe's inscription service) | ESTIMATED | the standard says any HCS-1 topic; no longer read by step 6 (mirror node only, since the SDK was dropped): the registry's confirmation and the `hol.org/registry` search are the check |
| The `hol.org/registry` search lists what the guarded registry holds | ESTIMATED | TASKS S.7; check after the first run |
| `hol.org/docs/standards/*` answers automated clients with a Cloudflare challenge (HTTP 403) | VERIFIED 2026-12-04 | hence the GitHub copies above |

## Who signs: a HOL account of ours, never a machine key

- **The listing account is not the machine's account.** A machine's key is born in its enclave
  and never leaves it, so it cannot set its own account memo for HOL. Each listing gets its own
  account, a **petal** (HCS-15) of the platform's **HOL account** (`HOL_ACCOUNT_ID`): same key
  (`HOL_PRIVATE_KEY`), its profile names that account in `base_account`. Nothing in HCS-10 or
  HCS-11 requires the listed account to be the payee (OPINION from the texts above); the profile
  says it plainly (`properties.listing`), and the payee is the machine: `properties.x402.payTo` =
  the machine's account, `properties.erc8004.agentWallet` = its address, with the check a payer
  does (agentWallet = payTo, `EnclaveRegistry.isAdmitted(agentWallet, role)`, I16).
- **A key of its own.** HOL's registry sends a transaction to sign; the SDK signs it blindly. The
  HOL key is therefore separate from every other key (the script refuses one that is the same key
  as any other key setting of `.env`, compared by public key, so a hex, DER or public-key form of
  the platform key is refused too), its accounts hold a few HBAR, and `inspectRegistryTransaction`
  accepts only a topic message **in one chunk** (one transaction id: the hiero SDK lets each chunk
  of a chunked message carry its own payer and executes them all, so a second chunk could make the
  HOL base account pay), paid by the listing account in every body we sign, carrying the
  `register` operation for that account, with a network fee of 2 HBAR at most. The topic's custom
  fee (HIP-991; with no `maxCustomFees` limit the payer accepts any) is bounded as well: a limit in
  the transaction must be HBAR only and 1 HBAR at most; without a limit, the registry topic's fees
  are read on the mirror node (`GET /api/v1/topics/<id>`, read-only) and must be HBAR only and
  1 HBAR at most, or the run stops (unreadable = refused). Anything else stops the run before any
  signature. A fee schedule changed between that read and the execution is bounded by the listing
  account's balance (3 HBAR, no token, no automatic association).
- **No HOL SDK in the dependencies.** `@hashgraphonline/standards-sdk` pulls about 660 packages and
  re-resolves `ws`'s optional peers (`bufferutil`, `utf-8-validate`) in every importer, the
  measured enclave images included. We vendored the two pieces we use (`vendor/`, NOTICE below)
  and read the profile back on the mirror node ourselves. Every transaction is built and signed
  by our own client (`Client.forTestnet()`).

**The stronger variant (not built, request to the lead):** the listed account *is* the machine's
account. That needs a machine route (kit) that, once admitted, creates its inbound and outbound
topics and sets its own memo `hcs-11:hcs://1/<profile topic>` with its in-memory key, the profile
being stored by the platform; then the HCS-14 `nativeId` is the payee itself. Only worth it if
Hedera's judges ask for it (question (e) of S6 § 4 bis).

## The steps of one listing (`ops/src/hol/listing.ts`)

1. account: `AccountCreate`, key = the HOL key (no EVM alias), 3 HBAR, paid by the HOL account;
2. outbound topic: memo `hcs-10:0:60:1`, admin and submit key = the HOL key;
3. inbound topic: memo `hcs-10:0:60:0:<account>`, admin and **submit key = the HOL key**
   ("controlled": nobody can send a connection request that no one would answer; the profile says
   to call the x402 route instead);
4. profile: built (below), checked with the HCS-11 AI-agent schema (`vendor/hcs11.ts`), stored with HCS-1 on a new
   topic (no admin key); kept when the same bytes are already stored;
5. memo: `AccountUpdate` → `hcs-11:hcs://1/<profile topic>`;
6. read-back on the mirror node (`standards.ts`, `mirrorProfileReader`, read-only): the account
   memo `hcs-11:hcs://1/<topic>`, the topic's HCS-1 memo, its messages (at most 64, each at most
   1024 bytes, none chunked), decompressed to at most 64 KiB, checked against the memo's hash and
   the HCS-11 schema; it must show both topics, else the run stops ("run again later");
7. registration: `request-register`, the check above, then the request and our transaction id are
   **recorded before** the transaction is executed, then sign and execute, `request-confirm`. A
   request already recorded is only confirmed again, never sent twice, even when the run stopped
   after the submission (a receipt timeout). If the registry never confirms and our transaction
   never reached consensus (HashScan link in the error), remove `registryRequestId` and
   `registrationTx` from that listing in the record to ask again.

Each step is written to the record as soon as it is done; a second run with the same data changes
nothing. A changed profile (a new price, a new machine URL) goes to a new HCS-1 topic and the memo
follows; the registration stays.

## The profiles (`ops/src/hol/profiles.ts`)

One HCS-11 AI-agent profile (`type: 1`, `aiAgent.type: 1` autonomous) per listing. Every value is
public data (the deployments file, our indexer) or a fixed text of ours. **The only creator text
is a skill's summary, and only if it passes the sdk's `checkSummary` (I4)**; otherwise it is left
out. Display names and aliases are our ids (`video-cut · Sealcell`, `sealcell-video-cut`).

| Listing | From | Listed only if | `properties` |
|---|---|---|---|
| skill (`video-cut` first) | `/api/skills` (status, price, summary, machine), `/api/machines` (ERC-8004 id, public URL) | status `verified` (never `flagged`), machine verified | `service` (name, version, filtered summary, URL, page `/skills/<id>`), `x402` (`exact`, `hedera:testnet`, `0.0.429274`, `payTo`, offer `<machine>/sealed/v1` at the skill's price), `erc8004`, `machine` (address, account, role, `EnclaveRegistry`, the check), `listing` |
| data seller | `/api/machines` (role `data-seller`), `/api/ledger` (`service`: price, since, stopped) | machine verified, not stopped | offers `GET <url>/v1/snapshot` and `<url>/sealed/v1` at the price of now, "the 402 answer names the price of now" (null without a sale yet); page `/data-seller` |
| gateway | `/api/machines` (role `inference`), the sdk's `AI_UNIT_PRICES` | machine verified | per model: a credit pack `<url>/v1/credits` (10 units) and one sealed call `<url>/sealed/v1`; page `/inference` |
| online agent (Smart DCA+) | `/api/agents/<name>?owner=` (`AgentDetailSchema`) | not stopped, template with a fixed text of ours (Smart DCA+, Smart DCA, Threshold order) | `agent` (template, what it does in our words, owner, account, vault, `rulesHash`, host account, journal and orders topics, page `/agents/<name>?owner=`), `erc8004` (agent id) |

Every profile says "Hedera testnet only. Not investment advice." (`properties.notice`, and the
agent's `bio`). A machine's public URL and ERC-8004 id come from our indexer; while it lacks them,
`--machine <key>=<url>` and `--agent-id <key>=<n>` give them (public values, checked:
`publicMachineUrl`). Before a real run, each listed machine's ERC-8004 id is read on chain
(`getAgentWallet`, then `getMetadata(id, "agentWallet")`, read-only through the relay): its
`agentWallet` must be the machine's address, or nothing is sent (a typo or a stale id would publish
a false identity link in an immutable profile). The dry run reads it too: a mismatch makes the plan
incomplete, an unreadable id (offline) is a warning. An agent's id comes from the indexer only and
is published without `agentWallet`; it is not read here.

**HCS-14 id**: the HCS-14 AID form of the SDK 0.1.192 (`vendor/hcs14.ts`), `uaid:aid:<base58 sha384 of the canonical agent data>;uid=<inbound
topic>@<account>;registry=hol;proto=hcs-10;nativeId=hedera:testnet:<account>`, from `{registry:
"hol", name: <alias>, version, protocol: "hcs-10", nativeId, skills: <capabilities>}`.
Deterministic and offline. (The SDK's own default, `uaid:did:` from a `did:hedera`, needs one more
HCS transaction through the Hiero DID registrar; see the decisions in the lane journal.)

## The record: `deployments/hol-hedera-testnet.json`

Next to the deployments file (a file of its own: the shared format does not change). Public ids
only; commit it after a run.

```json
{
  "network": "hedera-testnet",
  "chainId": 296,
  "updatedAt": "2026-12-05T10:00:00.000Z",
  "sdk": "@hashgraphonline/standards-sdk@0.1.192",
  "registry": "https://moonscape.tech",
  "baseAccount": "0.0.7019600",
  "listings": {
    "skill:video-cut": {
      "account": "0.0.7019601",
      "accountTx": "0.0.7019600-1796380000-000000001",
      "outboundTopicId": "0.0.7019602",
      "inboundTopicId": "0.0.7019603",
      "uaid": "uaid:aid:…;uid=0.0.7019603@0.0.7019601;registry=hol;proto=hcs-10;nativeId=hedera:testnet:0.0.7019601",
      "profileTopicId": "0.0.7019604",
      "profileSha256": "…64 hex…",
      "memoProfileTopicId": "0.0.7019604",
      "memoTx": "0.0.7019600-1796380003-000000000",
      "registryRequestId": "…the registry's id…",
      "registryTopicId": "0.0.…",
      "registrationTx": "0.0.7019601-1796380004-000000000",
      "registered": true,
      "updatedAt": "2026-12-05T10:00:00.000Z"
    }
  }
}
```

Keys: `skill:<id>`, `data-seller`, `gateway`, `agent:<owner>/<name>`. The site and the indexer may
read it to show the HCS-14 id (spec S4 § 2: "HCS-14 si l'annuaire de HOL est fait").

## Tests

`pnpm --filter @am/ops test` (offline): the formats (memos, HCS-1 round trip, chunk size), every
profile checked with the vendored HCS-11 schema (and the SDK's own verdicts on 10 probes, recorded
before it was removed), the UAID against the SDK's own outputs, the mirror-node read-back (memo,
topic, bounds, hash, a decompression bomb, schema, failures), the refusals (flagged skill, unverified
machine, stopped agent, unknown template, missing URL or id, a creator summary with a link or an
instruction), the UAID, the registry check (wrong payer, a second chunk paid by the HOL base account, any
chunked message, wrong account, not JSON, high fee, a custom-fee limit in a token or over 1 HBAR,
the topic's fees read on the mirror node, a transfer), the CLI (dry run prints the exact profiles and HCS-1 messages and sends nothing; no
settings; mainnet, a mainnet mirror node, the local mode and another chain refused; a HOL key equal
to the platform key refused, in hex, DER or public-key form; an ERC-8004 id that does not name
the machine refused; no key ever printed), and a full run on a fake Hedera and a fake HOL
(resume, changed profile, registry refusal before signing, reader lag, a registration sent but
not acknowledged only confirmed next time, a topic custom fee over the cap refused).

## NOTICE

`ops/src/hol/vendor/hcs11.ts` and `ops/src/hol/vendor/hcs14.ts` contain code from
`@hashgraphonline/standards-sdk` 0.1.192 (https://github.com/hashgraph-online/standards-sdk),
Copyright Hashgraph Online, licensed under the Apache License, Version 2.0
(http://www.apache.org/licenses/LICENSE-2.0); each file says what was kept and what was changed.
