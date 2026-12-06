# `@am/demo-runner`: the site's "Try the trapped skill" button

Spec S4 § 3 (task 4.6) and S5 § 7. Two sides of the split screen "same trapped skill, two fates":

- **Right, sealed** (`POST /run`): runs `trapped-demo` in its machine of our store, through **the
  same client code as the local CLI's `skill_run`** (imported from `packages/cli/src`: the machine
  check on Hedera, I1; the seal; the x402 payment with the I16 `payTo` check; the receipt check),
  paid by a **dedicated demo account**, **2 USDC in total by default, 20 at most**. The skill finds no network;
  the attacker receives nothing for that run id.
- **Left, as today** (`POST /left/run`): the same skill run locally, unsealed, against **our** fake
  attacker (`services/attacker`), under a fresh run id. Harmless by construction: the skill reads
  only `demo-fixtures/fake.env` and sends only marked values; on top of that, this runner gives it a
  `fetch` that lets exactly one request through, `POST <attacker>/collect/<run id>` with marked
  values only. Nothing is paid.

## Routes (the site's format, `web/src/api/trapped.ts` `DemoRunSchema`)

| Route | Answer |
|---|---|
| `POST /run` | `202 {runId, side: "sealed", status: "running", startedAt, …}`; `429` + `Retry-After`: one run per visitor per minute (3 fast clicks give 1 run); `409`: another run in progress (one at a time); `503`: budget spent or not configured |
| `GET /run/<runId>` | `{runId, side, status: "running" \| "done" \| "failed", startedAt, finishedAt, result: {bytesLeaked, delivered, reason, attempted, markedValues} \| null, paymentLink, receiptHash, error}`; `404` unknown; `400` bad id |
| `POST /left/run` | `200 {runId, side: "left", status: "done", result: {…}}` (one per visitor per minute, 6 per minute in all, one at a time) |
| `GET /health` | `{ok, configured, account, spent, cap, perRun, busy}`: public values only |

`runId` is the attacker's run id (32 lowercase hex digits, 128 random bits): the sealed run passes it
to the gate as the inner body's `run`, which the gate copies into the worker's `/in/job.json`
(`{"readme": ["README.md"], "run": "<runId>"}`). The site reads `<attacker>/feed?run=<runId>`:
**what arrived is the attacker's feed, never the skill's report** (`result` is the skill's own word).

## The AI chat (`/ai/*`, the Market page's chat with a working folder, since 5/12)

A visitor asks the private AI with a working folder's text as context. **The browser seals the
question and the folder** to the gateway's admitted key (read on Hedera, `EnclaveRegistry`), so
nothing reaches an AI machine in clear unless it is admitted. The visitor has no wallet: **the demo
account pays**, from the same 2 USDC total, under a cap per UTC day of its own.

| Route (on the site: `/demo-runner/ai/...`) | Answer |
|---|---|
| `GET /ai/health` | `200 {ok: true, configured, model \| null, gateway: {address, role: "inference"} \| null, payer: {account, address} \| null, unitUsdc, today: {spentUsdc, capUsdc}, perClient: {max, windowSeconds: 3600}}`: public values only |
| `POST /ai/credit` `{"bodySha256": "0x<64 lowercase hex>", "sealedBytes": n, "enc": "0x<64 lowercase hex>"}` (JSON, 1 KB at most) | `200 {token, proof, packId, payer, model, units, gateway: {address}}`; `400` bad body (`enc` not exactly 32 bytes in lowercase hex; `enc` the only thing missing: `{"error": "this page is older than the chat: reload it"}`, a page loaded before 6/12); `413` body over 1 KB, or `sealedBytes` over 1 MB + 64 KiB; `429` + `Retry-After` (per visitor per hour, or all visitors per hour); `503` + `Retry-After` (not configured, the gateway not admitted now, its `payTo` refused by I16, the AI's day budget or the demo's total spent, the gateway failed to sell a pack); `503` **without** `Retry-After` when the gateway sells v1 packs only (an image from before 6/12: until its new image is admitted) |
| `POST /ai/sealed` (octet-stream, 1 MB + 64 KiB at most) | the gateway's answer to `POST /sealed/v1`, as it is: same status, same body bytes, and only `Content-Type`, `Retry-After`, `X-Credit-Refused`; `429` without an issued credit (each credit: 2 relays within 3 minutes, the call and one retry); `413` over the size its credit was issued for; `504` after 100 s; `503` not configured, the gateway not admitted now or unreachable |

How the browser uses it (the "aichat" lane, `front/src/ai/chat.ts`): build the inner body (`{model, messages}`),
`bodySha256` = `"0x"` + the lowercase hex sha256 of the UTF-8 bytes of `JSON.stringify(body)` (the
exact string the gateway hashes: `hashBody(JSON.stringify(body))` of `@am/sdk`), `sealedBytes` = the
expected sealed size (the inner request's JSON with the token and proof, plus 48 bytes; an estimate
with 2 to 9 KB for them is fine); **open the request's HPKE context first** (`createRequestSealer`
of `@am/sdk`, to the admitted HPKE key) and send its `enc` (`"0x"` + the 32-byte encapsulated key in
lowercase hex) with `POST /ai/credit`; seal `{v: 1, method: "POST", path:
"/v1/chat/completions", headers: {"x-credit-token": token, "x-credit-proof": proof}, body}` **with
that same context** (padded with spaces after the JSON up to `units` when the estimate crossed a
unit's boundary: the proof names the units the call takes); `POST /ai/sealed`; open the answer with
the request's own key. The browser refuses a credit whose `units` is not `aiSizeUnits(sealedBytes)`
before padding or sealing anything. A page loaded before 6/12 sends no `enc`: the runner answers
`400` "this page is older than the chat: reload it", which that page shows as it is ("The private
AI did not answer: this page is older than the chat: reload it. I answer from my script.").

- **What the runner sees:** a hash, a size, the sealed request's `enc` (a public value) and
  ciphertext. It never opens, logs or stores the sealed bytes, the question, the folder or the
  answer, and logs nothing per request.
- **The proof (v2, single use, since 6/12)** is `signMessage` (EIP-191) by the demo account's key
  over exactly `sealcell credit v2\n<pack id>\n0x<sha256 hex>\n0x<enc hex>\n<units>` (the
  gateway's `creditProofMessageV2`, written with `BRAND`): the runner pays for a call it cannot
  read, the token is useless for any other body, and the proof for any other sealed message. The
  gateway checks the `enc` and the units against the message it opens, and its replay guard serves
  one message per `enc` (the same bytes again: the kept answer, no new charge), so **one credit
  spends once**: a visitor who seals the same body again (a new `enc`) and sends it straight to the
  gateway's public `/sealed/v1` is refused (`402`, `credit proof v2 does not match this sealed call`).
  From the gateway image after 0.1.2, the pack itself also remembers the `enc`s it spent, so a
  visitor who kept a spent message's ephemeral key and flushed the replay guard (2 million free
  sealed requests) is refused too (`credit proof v2 already spent on this sealed message`).
  This closes the gap found in the review of 5/12; its hang-up half was closed by #129 (a prepaid
  call whose caller hung up is charged and never counts as unpaid work). The runner only buys packs
  that require the v2 proof (`{"proof": "v2"}`, see below): on those, the gateway refuses any v1
  proof (`credit proof v2 required`).
- **Packs:** bought in x402 from `POST <gateway>/v1/credits` with `{"model": "…", "proof": "v2"}`
  (0.15 USDC for 10 size units of DeepSeek V4.1 Flash), with the CLI's payer: the exact pack price,
  and **I16** (the `payTo` is the key admitted now for `inference` and its ERC-8004 `agentWallet`,
  and the key verified on Hedera). **Before its first purchase from a gateway, the runner reads that
  gateway's free `402`** (`POST /v1/credits` without payment, 15 s at most): its x402 requirements
  must declare the body option `proof: "v2"` (the Bazaar discovery's `inputSchema`, as the gateway
  writes it). An image from before 6/12 does not, and would sell a v1 pack: the runner pays nothing,
  answers `503` **without `Retry-After`** (the refusal lasts until the new image is admitted, an
  operator's step no client can time; the site shows "The private AI is not switched on here now
  (the AI gateway runs an older image …)") and asks that gateway nothing more. The refusal is held
  for that gateway's key: a new image has a new key, which the runner reads at its next check of the
  gateway (every 5 minutes), or at a restart. A `402` it cannot read is a `503` with `Retry-After:
  30`, nothing paid, read again at the next question. A gateway that offers the option and still
  sells a pack whose token lacks `proof: "v2"` loses that one pack (never used, nothing more bought
  from it). Kept in memory (a restart buys a new one). The runner counts the units it issued per pack (one
  per started 1 MB + 16 KiB of `sealedBytes`, the gateway's `aiSizeUnits`: 1 below 1 016 384 bytes,
  2 above), spent when issued, so it never promises more than a pack has; a new pack is bought when
  none covers the call (one purchase at a time). A `402` relayed with "credit pack has N units
  left" (or "used up") moves the local count down to the gateway's, never up, once **two different
  visitors** whose credits came from that pack said it: the runner cannot read which token a sealed
  request carries, so one visitor relaying an old pack's token cannot retire the fresh one.
- **Caps:** `DEMO_RUNNER_AI_PER_CLIENT` questions per visitor per hour (default 8, an IPv6 visitor
  counted by its /64), `DEMO_RUNNER_AI_PER_HOUR` for all visitors (default 40), both counted in
  size units (a question over 1 MB + 16 KiB sealed counts twice, as its credit spends 2), and
  `DEMO_RUNNER_AI_DAILY_USDC` per UTC day of pack purchases (default 0.75, 5 packs, 50 questions;
  kept in `ai-budget.json`). Every purchase is reserved in that day **and** in the demo's total
  (`budget.json`, 2 USDC by default, 20 at most): refused by either, nothing is signed. A refused question does not
  count against the visitor. The relay never pays: a `402` from the gateway goes back to the browser.
- **One payer for every visitor:** the gateway's per-payer rules apply to all visitors together (20
  calls in flight; 5 calls left unpaid a day, then that payer waits until 00:00 UTC; 10 billed
  errors, then 5 minutes of pause). So a visitor who closes the page does **not** cut the relayed
  call: it runs to its end (100 s at most) and is charged, as its unit was already counted.
- **I12:** the gateway's receipts name the demo account as payer: its AI calls are "funded by us".

## The launch relay (`/launch/*`, an online agent launched from a browser wallet, since 5/12)

The Chat page's visitor launches an agent with MetaMask (`front/src/lib/launch.ts`). The wallet does
the EVM steps itself; this relay does what a wallet cannot: it creates the orders topic (the demo
account is its submit key, the memo names the owner), posts the **owner-signed** orders on it, and
forwards the sealed launch and activation to the fleet host (the browser never calls its Phala URL).
Every request it acts on is signed by the owner (EIP-191, recovered to the EVM address of the
account's current ECDSA key on the mirror node), and the fleet host checks the owner's signatures
again: the relay can neither forge a launch nor an order, nor read the strategy. Routes, formats and
caps: `docs/contracts/fleet-host-api.md`, "Relayed orders" and "The launch relay". A topic costs the
demo account about 0.01 USD, a message about 0.0001 USD (each transaction capped at 5 HBAR); the
relay counts them against a daily budget (2 USD). Every count is claimed before any await and given
back on a refusal (review of PR #130, 6/12). `GET /launch/health?owner=0.0.x` also says whether the
fleet host has room for that owner (its slots, the owner's cap) and gives the relay's clock (`now`), so
the Chat refuses before any wallet window and dates its signatures by our clock.

## Safety

- **The key** (`DEMO_RUNNER_PRIVATE_KEY`) goes to the payment signer only. Errors leave as fixed
  messages, passed through a redactor that removes the key in any case; nothing is logged but the
  start-up line.
- **The budget**: a total of 2 USDC by default (`DEMO_RUNNER_TOTAL_USDC`, 20 at most: the shared test wallet's funding), kept in a
  file (`budget.json`) so a restart spends nothing more; a damaged file refuses every payment. The
  check happens in the payer's hook, before anything is signed (the sdk's spend guard, I11's rule).
- **Limits**: one run per visitor per minute (the socket's address, or the last `X-Forwarded-For`
  entry only with `DEMO_RUNNER_TRUST_PROXY=1`; an IPv6 visitor counted by its /64, as the faucet
  does), one sealed run at a time, and at most `DEMO_RUNNER_RUNS_PER_HOUR` sealed runs per hour
  for all visitors together (default 6), so that one visitor with many addresses cannot spend the
  whole budget before the judges click.
- **I12**: list the demo account (`DEMO_RUNNER_ACCOUNT_ID`) under `demoRunner` in
  `services/api/config/accounts.hedera-testnet.json`: its payments are "funded by us", never external.

## Settings (environment)

| Variable | Default | Meaning |
|---|---|---|
| `DEMO_RUNNER_HOST` / `DEMO_RUNNER_PORT` | `127.0.0.1` / `8789` | listen address |
| `DEMO_RUNNER_TRUST_PROXY` | `0` | `1` behind our reverse proxy (required there) |
| `DEMO_RUNNER_STATE_DIR` | `data/demo-runner` | `budget.json`, `ai-budget.json` |
| `DEMO_RUNNER_MACHINE_URL` | none | the trapped skill's machine (https) |
| `DEMO_RUNNER_ATTACKER_ORIGIN` | `http://127.0.0.1:8787` | our fake attacker, for the left side |
| `DEMO_RUNNER_DEPLOYMENTS_FILE` | `deployments/hedera-testnet.json` | `EnclaveRegistry`, `SkillRegistry` |
| `DEMO_RUNNER_TOTAL_USDC` | `2` | total budget (20 at most) |
| `DEMO_RUNNER_MAX_PER_RUN_USDC` | `0.05` | highest price accepted for one run |
| `DEMO_RUNNER_RUNS_PER_HOUR` | `6` | sealed runs per hour, all visitors together (1 to 120) |
| `DEMO_RUNNER_GATEWAY_URL` | none | the AI chat: the gateway machine's public URL (https); its `/attestation` must name a key admitted now for `inference` |
| `DEMO_RUNNER_FLEET_HOST_URL` | none | the launch relay: the fleet host's public URL (https); without it `/launch/sealed` answers 503 |
| `DEMO_RUNNER_LAUNCH_TOPICS_PER_OWNER` / `_TOPICS_PER_HOUR` / `_ORDERS_PER_TOPIC` / `_SEALED_PER_CLIENT` / `_SEALED_PER_HOUR` | 3 / 60 / 30 / 30 / 5000 | the launch relay's caps, per hour (also, in code: 12 topic requests and 120 orders per client per hour, and the demo account's HCS spending through the relay at 2 USD a UTC day) |
| `DEMO_RUNNER_AI_MODEL` | `deepseek/deepseek-v4.1-flash-1017` | the model the packs are bought for (a model `@am/sdk` prices) |
| `DEMO_RUNNER_AI_DAILY_USDC` | `0.75` | AI pack purchases per UTC day, inside the total (at most `DEMO_RUNNER_TOTAL_USDC`) |
| `DEMO_RUNNER_AI_PER_CLIENT` | `8` | AI questions per visitor per hour, in size units (1 to 1000) |
| `DEMO_RUNNER_AI_PER_HOUR` | `40` | AI questions per hour, all visitors together, in size units (1 to 10 000) |
| `HEDERA_JSON_RPC_BACKUP_URL` | none | keyed backup relay (server side only; Hashio first, thirdweb last) |
| `MIRROR_NODE_URL` | public testnet | |
| `DEMO_RUNNER_ACCOUNT_ID` | none | the demo account (`0.0.x`, public) |
| `DEMO_RUNNER_PRIVATE_KEY` | none | **secret**: its ECDSA key in hex, in the server's `.env` only |

Without the account, the machine URL or the deployments, the service runs, `POST /run` answers
`503` and the left side still works. Without the account, `DEMO_RUNNER_GATEWAY_URL` or
`EnclaveRegistry` in the deployments, `/ai/credit` and `/ai/sealed` answer `503` and `/ai/health`
says `configured: false`.

## Run, test

```sh
pnpm --filter @am/demo-runner start
pnpm --filter @am/demo-runner test   # offline: the CLI's own fakes for the machine, x402 and the chain
```
