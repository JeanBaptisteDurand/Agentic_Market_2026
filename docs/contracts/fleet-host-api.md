# The fleet host API

Served by the fleet host (`enclave/fleet-host`, lane C), a verified machine admitted on
`EnclaveRegistry` for the role `fleet-host`. Called by the MCP's fleet tools
(`packages/cli/src/mcp/fleet`, lane C) during `fleet_launch`. Spec S6 § 1 and § 4, flow F7.
Schemas: `@am/fleet-host` (`src/api.ts`): `LaunchRequestSchema`, `LaunchResponseSchema`,
`ActivateResponseSchema`, `AgentStatusSchema`, `HostErrorBodySchema`. The MCP side reads the same
fields (`hostClient.ts`); `enclave/fleet-host/test/e2e.test.ts` runs both ends together.

## Routes

| Route | Where | What |
|---|---|---|
| `GET /attestation` | clear | the kit's attestation document, role `fleet-host` (COMMON.md format) |
| `GET /health[?owner=0.0.x]` | clear | `{ "v": 1, "ok": true, "role": "fleet-host", "agents": 1, "slots": 5, "free": 4, "open": { "slots": 3, "free": 2, "perOwner": 1 } \| null, "version": "…", "aiModel": …, "aiPricePerDecision": … }`; `free`: slots left for any owner; `open`: on an open host (no `OWNER_ALLOWLIST`), the slots an owner outside `TEAM_OWNERS` may take, what is left of them and that owner's cap (null otherwise). With `?owner=0.0.x`, also `"owner": { "account", "canLaunch", "code", "reason" }`: whether that owner may launch now (allowlist, slots, its cap), so the browser refuses before any wallet transaction (review of PR #130, 6/12) |
| `GET /agents/<address>` | clear (also sealed) | the public status of one agent (below) |
| `POST /agents` | **sealed** | launch: draw the agent key, sign its birth certificate citing the vault |
| `POST /agents/<address>/activate` | **sealed** | after the owner funded the agent: journal, ledger, ERC-8004 identity, `born` |
| `POST /attestation/renew` | clear | the kit's route: a new quote over the same keys, at most once a minute (a quote admits once; the admission script calls it) |
| `GET /.well-known/agent-registration.json` | clear | the kit's route: the machine's ERC-8004 registration file |

The host runs on the enclave kit (`enclave/fleet-host/src/boot.ts`, entry `src/main.ts`): the
kit's machine (role `fleet-host`) holds the host key and the HPKE key, both born in memory, and runs
the boot (funding, ledger topic, admission, operator, ERC-8004); the host signs birth certificates
with the machine key (`hostKitOf(machine)`) and serves these routes on the machine's port. It reads
`deployments/hedera-testnet.json` at boot (in its image): absent, or without `EnclaveRegistry`, the
process stops with "not deployed yet"; `ENCLAVE_REGISTRY` of the compose must be the file's.

- **Sealed** = COMMON.md's envelope: `POST /sealed/v1`, `application/octet-stream`, body =
  `sealRequest(...)` (`enc ‖ ciphertext`), HPKE `info` = the sdk default, `aad` = the UTF-8 bytes of
  `POST /sealed/v1`. **The client takes the host's HPKE key from `EnclaveRegistry.admissionOf(host,
  "fleet-host")`**, never from `/attestation` (which only gives the address), and sends nothing
  unless `isAdmitted(host, "fleet-host")` is true now.
- Inner request: `{ "v": 1, "method": "POST" | "GET", "path": "/agents" | "/agents/<address>/activate" | "/agents/<address>", "headers": {}, "body": … }`.
- Inner response: `{ "v": 1, "status": 201 | 200 | 4xx | 5xx, "headers": {…}, "body": …, "receipt": null }`.
  The fleet host is not paid: `receipt` is always `null`.
- Outer errors are for the envelope only: `400` (cannot open, malformed, or already served: a sealed
  message is answered once, the kit's `ReplayGuard`, so a replayed launch or activation does
  nothing), `413` (over 64 KB).
  Host errors travel sealed, as an inner status and `{ "v": 1, "error": { "code", "message" } }`.
- Why sealed: the launch carries the owner's strategy (its rules and params). "Nobody, even the
  operator, reads the strategy or takes the key" (spec S6 § 7).

## `POST /agents`: the birth

The vault, its two allowances and `orders-<agent>` (with `set-rules` first) exist already: the
certificate cites the vault (spec S6 § 4, steps 2 to 4).

| Field | Type | Meaning |
|---|---|---|
| `v` | `1` | |
| `name` | short name | `dca-1`, unique per owner among the host's live agents |
| `template` | template id | `smart-dca-plus`, `sentinel` or `threshold-order` (the recipes of `recipes/`) |
| `ownerAccount` | `0.0.x` | the owner's account (public; the certificate's `owner` is read on the vault) |
| `vault` | address or null | the vault; null for the Sentinel |
| `vaultId` | `0.0.x`, optional | the vault's id (for links) |
| `ordersTopic` | `0.0.x` | `orders-<agent>`, created by the owner (or by our launch relay: `ordersSigned`) |
| `ordersSigned` | boolean, optional | `true`: the topic is our launch relay's, so only owner-signed orders count there ("Relayed orders" below); absent or `false`: the owner's own topic. Inside the signed body; a launch signed with `eip191` is always treated as `true` |
| `rulesJson` | string or null | the exact text published in `set-rules`; null for the Sentinel |
| `params` | object, default `{}` | the recipe's bounds, validated by its schema (strict); `{}` = defaults. The threshold order: `{ "thresholdBps": 100 }` (1 % below the reference; 10 to 5000) |
| `aiModel` | model id or null | `deepseek/deepseek-v4.1-flash-1017`; ignored for a recipe without AI |
| `turnSeconds` | 60 to 604800 | the period announced in `born` (3600; shorter in a demo) |
| `watch` | array, Sentinel only | `{ name, account, vault }` of each watched agent |
| `auth` | object, required | the owner's signature of this launch (below) |

```json
{
  "v": 1,
  "name": "dca-1",
  "template": "smart-dca-plus",
  "ownerAccount": "0.0.7019100",
  "vault": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
  "vaultId": "0.0.7019502",
  "ordersTopic": "0.0.7019504",
  "rulesJson": "{\"endsAt\":1796947200,…,\"version\":1}",
  "params": {},
  "aiModel": "deepseek/deepseek-v4.1-flash-1017",
  "turnSeconds": 3600,
  "auth": { "v": 1, "host": "0x<the host's admitted address>", "expiresAt": 1796951100, "signature": "0x<64 bytes>" }
}
```

**The owner's signature (`auth`, red team goal 6).** Anyone can seal a request to the host's key
(it is public on `EnclaveRegistry`), so a launch also carries the signature of the account that owns
the vault. The MCP makes it automatically with the owner key of `owner.json`, right before each try
(`packages/cli/src/mcp/fleet/launchAuth.ts`); the host checks it in `src/host/launchAuth.ts`.
- **Signed bytes:** the canonical JSON (sdk `canonicalJsonBytes`) of
  `{ "domain": "fleet-launch/v1", "host": <the host's admitted address, lowercase>, "expiresAt": <unix seconds>, "launch": <this body without auth> }`.
  The signature binds the whole body (vault, rules, name, params, cadence, watch list), this host and
  a short validity: the MCP signs for 5 minutes, the host accepts 10 minutes at most.
- **Key:** the one the mirror node shows for `ownerAccount` (`/api/v1/accounts/<id>`: `key._type`
  `ECDSA_SECP256K1` or `ED25519`); a key list or a threshold key is refused. ECDSA signs keccak256 of
  the bytes (`r ‖ s`, 64 bytes), ED25519 the bytes, as the Hiero SDK's `PrivateKey.sign` and
  `PublicKey.verify` do.
- **Once:** a signed launch accepted (counted) once is refused again until it expires.
- **A browser wallet (`"scheme": "eip191"`, since 5/12).** MetaMask on Hedera testnet cannot sign
  raw bytes with the account key, only EIP-191. So `auth` may be
  `{ "v": 1, "scheme": "eip191", "host", "expiresAt", "signature": "0x<65 bytes r ‖ s ‖ v>" }`:
  `personal_sign` of the same canonical bytes (given to the wallet as hex). The host recovers the
  signer (viem `recoverMessageAddress({ message: { raw } })`) and takes it only when it is the EVM
  address of the **current** ECDSA key the mirror node shows for `ownerAccount` (an alias stays
  forever, a key does not: a rotated key is refused). An ED25519 account, a key list or a threshold
  key cannot launch this way. Same domain, host, validity, one-use rule and vault check.
  `scheme` absent (or `"hedera"`) is the raw signature above, 64 bytes, unchanged.
- **The vault is the signer's:** the vault's `owner()` (for the Sentinel, each watched vault's) must
  be that account's EVM address (an ECDSA alias, as the mirror node shows it) or its long-zero
  address.

**What the host checks before drawing a key** (any failure: nothing is signed; checks 1 to 3 and 5
read nothing, check 4 reads at most the owner's key on the mirror node, cached one minute; a
signature that fails against a key read more than 30 s ago reads it once more, so a key the owner
just rotated is seen at once):
1. the template has a recipe; the params pass its schema; the owner is on the host's allowlist when
   it has one (`OWNER_ALLOWLIST`, `403 unauthorized` otherwise);
2. a free slot (`MAX_AGENTS`, 5 by default), a free name for this owner, and fewer than 3 live agents for this owner
   (`MAX_AGENTS_PER_OWNER`, `409 owner-limit`). On an open host (no `OWNER_ALLOWLIST`; review of PR #130,
   6/12), an owner outside `TEAM_OWNERS` has at most `MAX_AGENTS_PER_OPEN_OWNER` (1 by default) live
   agents and launches under way, and may not take the `RESERVED_TEAM_SLOTS` (`409 slots-full`, the
   reason says how many are kept for the team); its launches a minute are its cap + 2. The launches still under way count with the live
   agents (each holds its slot, its name and its place in the owner's cap from the moment it is
   counted until it is born or refused), so concurrent launches cannot pass the caps together;
3. `auth` is there, for this host, not expired, valid 10 minutes at most, not used before
   (`401 unauthorized`);
4. the signature checks with the owner account's key (at most 30 key reads a minute for accounts not
   in the cache; beyond, `503 busy`) (`401 unauthorized`); a forged launch stops here, before the
   busy budget;
5. fewer than 4 launches in flight and 20 counted in the minute (`503 busy`), checks 2 and 3 again,
   with no wait in between; only then is the launch counted (and its signed message marked used);
6. the host itself is admitted now for `fleet-host` (else `503 not-admitted`);
7. the vault: owned by the signing account (`401 unauthorized`), `agent()` is the zero address, not killed, not past its end date;
8. **`keccak256(rulesJson)` equals the vault's `policyOf()`** (`rules-mismatch` otherwise); for Smart
   DCA+ and the threshold order, the rules' first token is SaucerSwap USDC `0.0.5449`;
   the threshold order also needs a vault that **never swapped**: nothing spent in its 24 h window
   (`spentInWindow`) and no `Swapped` log on the mirror node (`vault-not-ready` otherwise, and when
   the mirror node cannot answer), so a relaunch on the same vault never makes a second execution;
9. the first message of `orders-<agent>` is `set-rules` with that hash (the host waits up to 30 s
   for the mirror node); on a relayed topic (`ordersSigned`), the first order **signed by the
   vault's owner** must be that `set-rules` (unsigned messages before it are skipped);
10. the Sentinel: every watched vault is the signing account's (read one after the other, stopping
   at the first that is not).

Then it draws the agent key in memory (secp256k1; never written, never logged) and signs, with its
admitted key, the EIP-712 birth certificate `{ agent, owner = vault.owner(), templateHash =
keccak256(template id), rulesHash = policyOf(), vault, bornAt }` (docs/contracts/receipts.md). For
the Sentinel: `vault` = the zero address and `rulesHash` = keccak256 of the canonical JSON of
`{ template, watch (vault addresses, sorted), params }`.

```json
{
  "v": 1,
  "agent": {
    "name": "dca-1",
    "address": "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
    "phase": "born",
    "certificate": { "certificate": { "agent": "0x1f98…f984", "owner": "0x5b38…ddc4", "templateHash": "0x7dd3…f6ec", "rulesHash": "0x84db…809c", "vault": "0x9a3e…e5f4", "bornAt": 1796950800 }, "host": "0x…", "signature": "0x…" },
    "activateBefore": "2026-12-05T00:10:00.000Z"
  }
}
```

The MCP checks the certificate with `verifyBirthCertificate(signed, { expectedHost, expectedVault,
expectedRulesHash })` before sending any HBAR; the vault checks it again in `registerAgent` (I6).
A birth not activated within 10 minutes is dropped and its slot freed (review of PR #130, 6/12: was 30
minutes). A launch whose orders are relayed (`ordersSigned`) on a vault owned by the account's long-zero
address is refused at once with `400 bad-request`: relayed orders recover to the wallet's EVM address,
never to the long-zero one, so it could only wait for `set-rules` in vain.

## Relayed orders (a launch from a browser wallet, since 5/12)

A browser wallet cannot create an HCS topic nor post to one, so the launch relay of the demo runner
(below) creates `orders-<agent>` with the demo account as its only submit key, and posts the owner's
orders on it. The relay must not be able to give an order of its own: on such a topic (the launch
said `ordersSigned: true`, or was signed with `eip191`) every order carries the owner's signature
(`src/host/orderAuth.ts`).

- **On the topic:** the order (sdk `OrderMessageSchema`: `set-rules`, `pause`, `resume`, `stop`,
  `test-vault`, `test-sentinel`) plus one field, written as canonical JSON:
  `"ownerSig": { "v": 1, "nonce": "0x<16 to 32 random bytes>", "expiresAt": <unix seconds>, "signature": "0x<65 bytes>" }`.
- **Signed bytes:** the canonical JSON of
  `{ "domain": "fleet-order/v1", "ordersTopic": "0.0.x", "nonce", "expiresAt", "order": <the message without ownerSig> }`,
  signed with `personal_sign` (EIP-191). Example of the bytes (pinned in the tests of the host, the
  relay and the browser library):
  `{"domain":"fleet-order/v1","expiresAt":1796320200,"nonce":"0x0101…01","order":{"type":"pause","v":1},"ordersTopic":"0.0.8500"}`.
- **Applied only if:** the signature recovers to the vault's owner (the certificate's `owner`); the
  order reached consensus at or before `expiresAt`, and `expiresAt` is at most 1 hour after that
  consensus time; its nonce was not applied before for this agent (the same order posted twice
  counts once). Anything else on the topic is ignored and logged (`order-ignored`), never applied.
- **Today's path is unchanged:** on a topic the owner created with its own submit key
  (`ordersSigned` absent), orders are read as before and `ownerSig` is neither needed nor read.

### The launch relay (`services/demo-runner`, on the site at `/demo-runner/launch/*`)

The browser never calls the fleet host's own URL (the site's policy): it goes through our origin.

| Route | What |
|---|---|
| `GET /launch/health[?owner=0.0.x]` | `{ ok, now, configured: { topics, host }, host: { address, role: "fleet-host", aiModel, slots: { used, max, free, open } \| null, owner?: { account, canLaunch, code, reason } \| null } \| null, caps }`: the host's address as its attestation says it (the browser checks it on `EnclaveRegistry` itself); its slots (its `/health`, kept 10 s) and, with `owner`, that owner's room (kept 5 s; 120 host reads a minute at most); `now`: the relay's clock in seconds, from which the browser dates its signatures (a skewed laptop clock no longer fails every signature) |
| `POST /launch/topic` `{ ownerAccount, expiresAt, signature }` | `201 { topicId, txId, memo, ownerAccount }`: a topic with the demo account's submit key and the memo `<name> orders <ownerAccount>`. Signed by the owner: `personal_sign` of the canonical JSON of `{ "domain": "fleet-relay-topic/v1", ownerAccount, expiresAt }` (10 minutes at most, used once), recovered to the EVM address of the account's current ECDSA key. `401` bad or expired signature (the text gives the relay's time), `404` unknown account, `409` used twice, `429` caps (12 requests per client, 3 topics per owner and 60 in all, per hour; the demo account's HCS budget, 2 USD a UTC day), `503` not configured |
| `POST /launch/order` `{ ordersTopic, message }` | `200 { ordersTopic, txId }`: posts an owner-signed order (above) on a topic this relay created (known in memory, or after a restart by its memo and submit key on the mirror node). Checked first here (schema, expiry, new nonce, the owner's signature), and again by the host. `400` unsigned or not an order, `401`, `404` not our topic (a miss is remembered a minute), `409` posted already, `429` (120 requests per client and 30 orders per topic, per hour; the daily HCS budget) |
| `POST /launch/sealed` (octet-stream, 64 KB at most) | the sealed launch or activation, forwarded as it is to `<fleet host>/sealed/v1`; the answer returned as it is. The relay reads nothing and cannot forge a launch (the owner's signature is inside). `429` (30 per client, 5000 in all, per hour; an envelope the host cannot open, `400`/`413`, does not count), `503` no host or unreachable, `504` after 150 s |

Every count is claimed with no await between its check and its claim, and given back on a refusal or
a failure (review of PR #130, 6/12: concurrent requests all passed the checks before any count went up).
`/topic` and `/order` count every request of a client before any mirror-node read; an account's key is
kept a minute.

The browser's side is `front/src/lib/launch.ts` (`runLaunch`): the wallet signs and sends the EVM
steps itself (`createVault`, `associateTokens`, ERC-20 `approve(vault, amount)` on each token's EVM
address (HIP-218; the spender is the vault's own EVM address, rule B3), the agent's HBAR,
`registerAgent`), and signs three messages (the topic request, `set-rules`, the launch).

## `POST /agents/<address>/activate`

After the owner sent the agent's HBAR to `address` (a hollow account, spec S6 § 4 step 6). The host:
1. waits (up to 60 s) until the mirror node shows the account with at least 1 HBAR (`not-funded`
   otherwise: call again);
2. creates `journal-<agent>` with the agent key as payer and only submit key: the agent's first
   transaction, which completes its account; then `ledger-<agent>` the same way;
3. registers the agent's ERC-8004 identity: the agent key calls `register(agentURI)` (so it owns the
   identity and its `agentWallet` is its own address); `agentURI` is a `data:application/json;base64`
   card pointing to its journal (the certificate is its first message), orders, ledger, vault and
   host; `supportedTrust: ["reputation"]` (an agent key is not an admitted machine);
4. writes `born` (always the first journal message) with the certificate and the identity id; for a
   threshold order whose oracles are fresh and agree at activation, also its typed `reference`
   (`{ price, triggerPrice }`, USD, hcs-messages.md) and the same numbers in its text.

Idempotent: a second call returns the same answer.

```json
{
  "v": 1,
  "agent": {
    "name": "dca-1",
    "address": "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
    "account": "0.0.7019501",
    "journalTopic": "0.0.7019503",
    "ledgerTopic": "0.0.7019505",
    "erc8004AgentId": "212",
    "links": {
      "journal": "https://hashscan.io/testnet/topic/0.0.7019503",
      "ledger": "https://hashscan.io/testnet/topic/0.0.7019505",
      "identity": "https://hashscan.io/testnet/transaction/0.0.7019501-1796950900-000000000"
    },
    "journalTxId": "0.0.7019501-1796950890-000000000"
  }
}
```

The agent then waits, without acting, until its vault registers it (`agent()` = its address, step 7
of `fleet_launch`); it gives up after 30 minutes (review of PR #130, 6/12: was 2 hours).

## `GET /agents/<address>`: public status

```json
{
  "v": 1,
  "name": "dca-1",
  "template": "smart-dca-plus",
  "address": "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  "phase": "active",
  "ownerAccount": "0.0.7019100",
  "account": "0.0.7019501",
  "vault": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
  "ordersTopic": "0.0.7019504",
  "journalTopic": "0.0.7019503",
  "ledgerTopic": "0.0.7019505",
  "erc8004AgentId": "212",
  "rulesHash": "0x2b396c994e0b2a1f954cfc1938ae73a51425db73bb8c3964477d550743abd882",
  "registered": true,
  "pausedByOrder": false,
  "turn": 7,
  "turnSeconds": 3600,
  "lastTurnAt": "2026-12-05T08:00:00.000Z",
  "nextTurnAt": "2026-12-05T09:00:00.000Z",
  "lastError": null
}
```

`phase`: `born` (key drawn, not activated), `active`, `stopped`, `failed`.

## Errors

| Code | Inner status | When |
|---|---|---|
| `bad-request` | 400 | malformed request, unknown field, invalid params, wrong rules format |
| `unknown-template` | 400 | no recipe for the template |
| `unknown-agent` | 404 | no agent with this address on this host |
| `slots-full`, `name-taken` | 409 | 5 live agents already; the owner already has a live agent with this name |
| `rules-mismatch` | 409 | keccak256 of `rulesJson` is not the vault's `policyOf()` |
| `vault-not-ready` | 409 | the vault cannot be read, already has an agent, or is stopped; for a threshold order, it already swapped (or that cannot be confirmed) |
| `orders-not-ready` | 409 | the orders topic does not start with `set-rules` for these rules (yet) |
| `not-funded` | 409 | the agent's account has not received its HBAR yet |
| `wrong-phase` | 409 | e.g. activating an agent that was dropped |
| `not-admitted` | 503 | the host is not admitted on `EnclaveRegistry` now |
| `unauthorized` | 401, 403 | 401: no `auth`, signed for another host, expired or valid too long, used before, not signed by the key the mirror node shows for `ownerAccount` (or that account has a key list; for `eip191`, not the EVM address of its current ECDSA key), or the vault is another account's; 403: the owner is not on the host's allowlist |
| `owner-limit` | 409 | this owner already has 3 live agents on this host (`MAX_AGENTS_PER_OWNER`) |
| `busy` | 503 | more than 4 launches in flight or 20 counted in the minute, one owner's launches past `perOwnerPerMinute` in the minute (default: that owner's live-agent cap + 2), or more than 30 reads a minute of owner keys not in the cache; `fleet_launch` waits 15 s and tries again (signing again), 4 times |
| `chain-error` | 502 | a Hedera write of the activation failed |
| `internal` | 500 | anything else (no detail) |

## What the host does with an active agent

- **Orders:** it reads `orders-<agent>` on the mirror node every 5 s and obeys each order once, in
  order, writing an `order-ack`: `set-rules` (accepted only if its hash is the vault's `policyOf()`),
  `pause` / `resume` (the host stops or resumes acting; the vault's own pause is read on chain),
  `stop`, `test-vault` (a swap of `amount` signed by the agent key **without** the host's rule check,
  with a minimum output no pool can pay: the vault refuses it on chain, and the journal gets a
  `refusal` with `test: true`; it can never fill), `test-sentinel`
  (a fake reading marked TEST for a Sentinel; the pause it triggers is real).
- **Turns** (one recipe per template, `recipes/`): before every action it reads the vault's
  `agent()`, `paused()`, `killed()` and `isStopped()`; a spend also passes the local rule check
  (per-operation maximum, the 24 h remainder, the top-up sub-cap). An action whose vault function is
  not in the recipe's list is refused by the host (the Sentinel: `pause` only, I17).
- **Journal:** one `decision` per turn (Smart DCA+), its reason filtered (200 characters, no link,
  code or instruction words; a failing reason is replaced by "Reason withheld: it failed the host's
  text filter."), with `aiModel` and `aiReceiptHash` when an AI decided; then `action` or `refusal`
  (`refusedBy`: `vault`, `allowance` or `host`). The Sentinel writes on a pause, an alert, a TEST
  reading, and a heartbeat every `turnSeconds` (it looks every 2 minutes). The threshold order
  writes when its status changes, and a heartbeat every `turnSeconds` (1800; it looks every 5
  minutes).
- **The threshold order** (`threshold-order`, spec S6 § 2 quater; `recipes/thresholdOrder.ts`): no AI,
  its only vault function is `swap`. The **reference** is the Chainlink price at its activation when
  Chainlink and Supra are both fresh (3 h) and within 3 % then: it is in the `born` text ("Born;
  reference … USD, buys at … USD or under.") and in a `decision` `watch` right after `born` (with
  `refPrice`, `triggerPrice`, `thresholdBps` in `data`). Otherwise the first check where they are
  sets it (the same `decision` line), and with no such check within 1 h of its first registered
  check the order closes without buying. The trigger is the reference × (1 − threshold); every
  heartbeat says "Watching: buys … USDC of HBAR at … USD or under". When the Chainlink price
  is at or under the trigger and the oracles agree, it sends **one** swap of the rules' per-operation
  maximum (the order's amount) on the allowed route that gives more WHBAR, minimum output = the
  quote − 1 % (its slippage bound); the pool is never compared with the oracles, only with itself:
  V1 against V2, and the chosen venue against its own quotes of the order's amount read at the
  earlier checks (more than 15 % away, `maxPoolDriftBps`: nothing this check, "the pool moved"). Smart
  DCA+ does the same with its earlier turns' quotes; the quotes of the current turn are never part of
  their own reference. **The vault's price floor:** each route's `minRate` in the rules (set by the
  owner's MCP at launch: half of the rate the pool gives for the per-operation maximum) gives the
  least output the vault accepts (`amountIn × minRate / 1e18`); a quote under it is no swap this check
  (status `under-floor`, "under the vault's price floor"; the order watches again), and the minimum
  output is never under it (raised to it when the 1 % slippage would pass under). Any swap sent (made,
  refused by the vault, or of unknown fate) closes the order and stops the agent (`decision` `stop`,
  "Order filled once: closed."); so does its end date (the vault's `endsAt`). Turns of one agent never
  overlap, and the order is marked as firing before the first await of the send. While the vault is
  paused (the Sentinel, the owner) nothing is read or sent. Above the soft limit the swap is sent as
  `requestLargeSwap` (an `approval-request` line); approved, the host makes exactly that swap once,
  then closes; dropped unapproved after 1 h, the order watches again (and may ask again). Paused
  between its check and the approved swap, it sends nothing and keeps the approval for after the
  resume (the vault's 30 minutes). A request whose id is not in the receipt is read back from the
  vault (`pendingRequestOf`, this agent's, unused, same amount); if it cannot be, the order closes.
- **The Sentinel's acceptance:** a Sentinel that is the guardian of none of its watched vaults 2 h
  after its birth stops (an `error` line, then `stop`) and frees its slot, as an agent its vault
  never registered.
- **Smart DCA+ and the pools** (red team goal 6): every turn quotes both allowed routes for the
  per-operation maximum, buy or not, so a fresh agent has a pool reference after three turns and a
  pool moved and held shows in each turn's line (`poolV2`, `poolV1` in the `decision` `data`: HBAR per
  USDC, on lines without quotes of their own); at most 192 quotes per venue, of the last 24 h. A buy
  whose chosen pool pays under the vault's floor is no buy (`decision: "skip"`, "under the vault's
  price floor …; nothing done"), no swap is sent, and the next turn is a cadence later; the minimum
  output is never under the floor. A floor the owner raises while the agent runs (`setSwapRoute`,
  then `set-rules` with the vault's new policy) is followed from the next turn.
- **`born`** carries `ordersTopic` (the agent's `orders-<agent>`), so readers need not guess it.
- **Ledger:** an `hbar-fee` line per EVM transaction of the agent (registration, swaps, top-ups,
  refused ones too) and a `usdc-cost` line per AI decision bought (with the gateway's receipt hash;
  `receiptHash: null` when the payment settled but the receipt or the answer was refused).
- **The AI decision** (Smart DCA+, when the compose sets `GATEWAY_URL`; `src/host/gatewayAi.ts`):
  once per turn that proposes a buy, the agent buys one decision from the gateway. First the
  gateway's key admitted now for `inference` on `EnclaveRegistry`, its HPKE key from the chain and
  its signed `/model-attestation` (I1, the workstation's checks); then, if the agent holds less than
  one decision's price (0.015 Circle USDC), a `topUp` of 0.36 cut by the host to what the vault allows
  now (never sent below the missing amount); then `/v1/chat/completions` sealed to that key, paid in
  x402 (`exact`) from the agent's own account: before the agent key signs the transfer, the `payTo`
  must be a key admitted now for `inference` and the `agentWallet` of the gateway's ERC-8004 identity
  (I16), at most 0.015 per call and 0.40 per UTC day per agent. The receipt must be signed by the
  admitted key, for `inference`, name the agent as payer, cover the request sent and the amount paid.
  Any failure (a 503 from the gateway included): no trade this turn, `decision: "skip"`.

