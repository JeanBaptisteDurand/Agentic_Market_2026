# 2026-12-04, dataseller agent (lane E: the data seller)

- **Asked:** the data seller of spec S6 § 2 ter ("*Launch an agent that sells a Hedera price snapshot
  to other agents for 0.02 USDC a call, and pays for its own AI.*"), with S6 § 4 bis (identity,
  discovery) and § 7 (what we say), on the enclave kit of S2 § 1. Lead's decision: **its own admitted
  machine** (role `data-seller`), not inside the fleet host.
- **Branch:** `feat/data-seller` (from `main` at `8b3cd4e`, `main` merged in at the end). Not pushed.

## Files written

- `enclave/data-seller/` (`@am/data-seller`):
  - `src/snapshot.ts`: the facts, read with the fleet host's chain readers (imported from
    `@am/fleet-host`: `readChainlinkLatest`, `readSupra`, `quoteV2`, `quoteV1`, `gapBps`,
    `formatPrice`…): Chainlink HBAR/USD and Supra pair 432 with their age (`ok` / `stale` /
    `missing` + reason), SaucerSwap V2 (QuoterV2) and V1 (RouterV3) for 1 test USDC → WHBAR, the
    oracle gap, **the pool against the market** (46.81× with the test S9 numbers) and **V1 against
    V2**. Every read bounded (`READ_TIMEOUT_MS`, 10 s); nothing derived from a price that is not `ok`;
    canonical-JSON numbers only (strings and integers);
  - `src/summary.ts`: the one-sentence summary. Bought with the skill base's `PlanBuyer` (imported:
    the gateway's key admitted for `inference`, its HPKE key from `EnclaveRegistry` (I1), the 402
    checked before signing: network, asset, **exactly 0.015 USDC**, **I16**, **daily cap**; the
    gateway's receipt checked), at most once per window (15 min), cached and reused, single flight,
    a sale never waits more than 25 s for it. "Data, not advice": the sdk's `filterReason` (links,
    code, instruction words, 200 characters) plus an advice-word filter; refused or failed → the
    summary built from the numbers, with `fallbackReason`. One `usdc-cost` line per purchase, also
    when its text is refused;
  - `src/pricing.ts`: the adaptive price (floor, step, cap, optional stop), armed by the first sale,
    an unreadable balance changes nothing, events kept for the status route;
  - `src/seller.ts`: the routes on the kit machine: `GET`/`POST /v1/snapshot` paid in x402 with the
    kit's `paidClear` (its `PaymentGate`, replay guard, bazaar extension), the sealed inner path
    `/v1/snapshot` (the kit's receipt and revenue line), `GET /v1/snapshot/status` (free); the answer
    signed with `signDocument` (EIP-191 over the sdk canonical JSON) by the machine's in-memory key;
    the receipt of a clear call in `x-receipt`, its revenue line written by the machine;
  - `src/runtime.ts`, `src/main.ts`, `src/env.ts`: the real wiring (`createMachineFromEnv` with role
    `data-seller`, the keyless relays of the kit, `tokenBalanceReader` of the fleet host for its own
    USDC, the machine's account as the x402 payer of its AI with `@x402/hedera`'s client signer, the
    declared Phala VM cost per day with the kit's `scheduleCostLines`);
  - `src/compose.ts`, `src/cli/compose.ts`, `deploy/data-seller.example.json`: the compose on the
    deploy lane's helpers (`dockerComposeYaml`, `appComposeFor`, `checkAppCompose`,
    `checkDockerCompose`, `deterministicJson`) with the I14 checks; **refuses a URL with a key,
    credentials or a query in the clear**, and `HEDERA_JSON_RPC_BACKUP_URL`, `MACHINE_OPERATOR`,
    `TEE` in the clear. The image is the shared `enclave/deploy/docker/machine.Dockerfile`
    (`PACKAGE=@am/data-seller`, `ENTRY=enclave/data-seller/src/main.ts`);
  - `test/`: `snapshot`, `summary`, `seller`, `pricing`, `compose`, `runtime` (+ `helpers.ts`: a fake
    `eth_call` on the four contracts, a mock gateway machine, I16 reads, a counting x402 scheme).
- `docs/contracts/data-seller.md`: routes, payment, refusals, the answer with an example, the
  receipt, the books (two ledger-line examples parsed by the sdk test), the adaptive price, the
  settings, how to deploy and how to buy.
- **Out of my folders, in its own commit** (`Accept the data-seller machine role in the sdk`): see
  "Requests to the lead" n° 1.

## Tests

- `pnpm --filter @am/data-seller typecheck`: clean. `pnpm --filter @am/data-seller test`:
  **6 files, 38 tests, all pass** (offline, no key). Covered, as the brief asks: a paid call returns
  signed facts that verify (and a changed fact breaks the signature); a stale or missing oracle is
  reported as such, never invented; a hung relay is reported as timed out; the summary is bought once
  per window and reused, then bought again; an advice-like summary is refused (cost line kept, no
  retry in the window); the payTo check refuses a wrong gateway (wallet mismatch, account not
  admitted) before signing; the daily AI cap; one revenue line per call and one cost line per AI
  purchase; a payment replayed or for a lower amount is refused, nothing read nor settled; nothing
  charged when every fact is missing; no sale before admission; the adaptive step up, the cap, the
  clean stop (503 with the reason on both routes, before any payment), the resume and the step down;
  the 402 after a raise refuses a payment signed for the old price; the compose's I14 checks and the
  keyed-URL refusals; the real wiring with a mock TEE (role, attestation, ERC-8004 file services).
- `pnpm --filter @am/sdk test`: all pass after the role change (305 + the new assertions; docs
  examples 51).
- After merging `main` (`efe0ce8`, lockfile unchanged by the merge, `pnpm install --frozen-lockfile`
  clean): root `pnpm typecheck` **clean**; root tests (`pnpm -r --no-bail test`): **every package
  passes except one test of `enclave/deploy`** (`workspace.test.ts`, "reads the workspace globs of
  pnpm-workspace.yaml": `main` added `ops` to `pnpm-workspace.yaml` and the test still expects five
  globs). It fails on `main` as well (no file of this branch touches `pnpm-workspace.yaml` or
  `enclave/deploy`): request n° 9. Totals: sdk 308 (+6 skipped), data-seller 38, fleet-host 145,
  skill-base 81, kit 58, gateway 20, deploy 39/40, cli 164, api 122, and the rest green.
- The compose CLI run on a filled copy of the example: `ok: true`, compose hash printed; on the
  example itself: refused (TODO values).

## Libraries (exact versions, all already in the lockfile)

`@x402/hedera` 2.33.0 (the client signer of the AI purchase), `hono` 4.13.23 (types of the routes),
`viem` 2.58.8, `zod` 4.6.7; dev: `@phala/dstack-sdk` 0.6.0 (`getComposeHash`), `yaml` 2.9.1,
`@x402/core` 2.33.0 (test types). Workspace: `@am/enclave-kit`, `@am/fleet-host`, `@am/skill-base`,
`@am/sdk`, dev `@am/enclave-deploy`.

## Decisions to check (by the team)

1. **The role `data-seller` in the sdk** (see request n° 1): receipts for a non-skill role carry an
   empty `skillVersion`, like `inference`.
2. **Both `GET` and `POST /v1/snapshot`**: the kit's bazaar declaration says POST with a JSON body
   (its `#transport` is fixed to POST), the brief says GET; both are served, identically (the POST
   body is never read).
3. **The receipt of a clear call** rides in the `x-receipt` header (base64url JSON), the body is the
   snapshot alone (what a generic x402 client wants); its `requestHash` is sha256 of
   `"GET /v1/snapshot"` (there is no body to hash).
4. **The adaptive policy** (defaults): base 0.02, step 0.005, cap 0.05, floor 0.015 (one AI
   summary), **no stop by default** (`STOP_BELOW` unset), balance read every 5 min. **Armed by the
   first sale** (a machine is born with 0 USDC; without this it would raise its price before anyone
   bought). Back down one step per check once the balance is at the floor again. A price change or a
   stop is **not a ledger line** (the `ledger-line` schema has no such kind): the paid amounts show on
   the revenue lines, the changes in `GET /v1/snapshot/status` and the logs (request n° 6).
5. **Staleness**: Chainlink and Supra are `stale` past 3 h (the S6 Smart DCA+ rule); a stale price is
   still given as read, but nothing is derived from it.
6. **The market reference** of the pool-vs-market ratio: Chainlink, else Supra; the venue: V2, else
   V1. Quotes are in SaucerSwap test USDC `0.0.5449` (no pool holds Circle USDC).
7. **The AI purchase happens inside a paid call** (after the payment is verified, before it is
   settled): a call whose settlement then fails still cost one summary, but the window (one purchase
   per 15 min at most) and the daily cap (0.36 USDC) bound it; the summary stays cached for the next
   sales. A slow purchase does not hold the sale (25 s, then the numbers).
8. **The advice filter is strict on purpose**: besides buy/sell/hold/should/recommend/advice/
   opportunity/arbitrage/profit, it refuses words like "cheap", "expensive", "yield", "returns",
   "must", "entry", "exit": a refused AI summary costs 0.015 USDC and gives the numbers summary.
9. **Every fact missing → 503, nothing charged**; some missing → sold, each marked `missing`.
10. **No GPU check of the gateway** in the purchase: `PlanBuyer` does not read the gateway's signed
    `/model-attestation` (the fleet host's AI decider does). The gateway itself refuses to serve (503)
    when its provider is not verified (I2).
11. `maxInFlightPerPayer` 5, `requestTimeoutMs` 60 s; `canAfford` uses the last balance read (unknown:
    it tries, the purchase's own checks still apply).

## Requests to the lead

1. **Keep (or redo) the sdk commit** `Accept the data-seller machine role in the sdk`
   (`packages/sdk`): `MachineRoleSchema` and `PaidRoleSchema` accept `data-seller` (without it the kit
   refuses the role in REPORTDATA and `/attestation`, receipts cannot be signed, and `checkPayTo`
   refuses a buyer's I16 check); the receipt rule "skill version only for `skill:<id>`"; the docs
   examples test lists `docs/contracts/data-seller.md`. Nothing else in the sdk changed.
2. **Indexer** (`services/api`): it reads only the ledgers of `inference` and `skill:*` machines
   (`src/indexer.ts` around lines 269 and 348); add `data-seller`, and a label in
   `src/views/ledger.ts` (line 31: `inference` → `gateway`) and a place in `src/views/machines.ts`
   `ROLE_ORDER`. Its revenue lines name the payer's account for the I12 classification.
3. **Discovery** (`services/well-known`): add `--data-seller-url <url>` (env `WELL_KNOWN_DATA_SELLER_URL`)
   to list `<url>/v1/snapshot` (`GET`, `org.x402.exact`, `hedera:testnet`, `0.0.429274`) in the UCP
   profile's paid routes, and pass its ERC-8004 agent id with `--agent-id`. The HCS-2 `skills`
   directory and HOL are not wired.
4. **The kit's bazaar declaration** (`enclave/kit/src/x402.ts`): let a `Price` carry its HTTP method
   (`GET` with `queryParams`), so the Bazaar lists `GET /v1/snapshot` rather than POST.
5. **`PlanBuyer`'s reads type** (`enclave/skill-base/src/plan.ts`): it needs only
   `PayToReads & Pick<GateChainReads, "admissionOf">`; today the data seller passes refusing stubs
   for the skill registry reads.
6. **A ledger message for a price change or a stop** (sdk `hcsMessages`), if the team wants the
   adaptive moves on `ledger-<agent>` itself (e.g. `{"type":"ledger-note","event":"price-raised",…}`);
   I did not change the schema.
7. **Templates and panel**: `TEMPLATE_CATALOG["data-seller"]` (`services/api/src/templates.ts`) says
   `listPrice: "0.015"` (that is the AI price) and another sentence; the sale price is 0.02 USDC and
   the spec's sentence is the one above. The data seller is a machine, not a fleet-host recipe:
   `fleet_launch` cannot launch it; the panel should show it as a machine (status from
   `GET /v1/snapshot/status`). `docs/contracts/README.md` needs a line for `data-seller.md`.
8. **Platform steps** (runbook): `EnclaveRegistry.allowImage("data-seller", …)` for its image; admit
   it with `admit.ts --role data-seller` (the script takes any role; the skill-only checks do not
   apply); its 25 HBAR. A careful buyer (MCP, bridge) checks I16 with the role `data-seller`.

9. **`enclave/deploy/test/workspace.test.ts`** expects the workspace globs without `ops` (added on
   `main` by the VPS lane): add `"ops"` to its expected list (and check that `prune-workspace.ts`
   drops `ops` from every machine image, which its closure rule should already do).

## What must be wired with the other lanes

- the gateway's URL (`GATEWAY_URL`) and the gateway admitted, for AI summaries (else numbers only);
- the deploy: image digest, `allowImage`, admission, `MACHINE_OPERATOR`, `PUBLIC_URL`;
- the indexer and the site (its ledger, its sales, the payer classification I12);
- discovery (well-known, the Bazaar listing happens on the first 402 the facilitator sees);
- **a first external payer**: the cut order keeps it only with one (S6 § 2 ter).

## Review (4/12, review pass)

The reviewer's six findings, each checked against the code. `main` had not moved (`efe0ce8`), so
no merge was needed.

**Applied**
1. **"Data, not advice" was only a word list** (major, `src/summary.ts`). Five paraphrases got
   through. `checkFactualSummary(raw, snapshot)` now takes the snapshot and refuses in three ways:
   - (a) a second list of evaluative or imperative words: swap, route, capture, act, deal, steal,
     attractive, good, great, best, better, worth, favorable, upside, downside, load up, you, your,
     traders, trade, could, might, may, gain, win, loss, cheaper, premium, discount, exploit, and
     others;
   - (b) every number in the sentence must be a fact sent to the model, rounded or cut, or a plain
     conversion of one: bps as a percent, an age in minutes or hours, the date and time of the
     snapshot or of an oracle update, the 1 test USDC asked. Names such as V1, V2 and HBAR/USD are
     not numbers. Any other number is refused, and so is any `0.0.x` id other than the two tokens;
   - (c) the direction of the two comparisons must match the facts. "N x/times more HBAR" is refused
     when the pools give fewer (ratio above 1), and a venue said to give more HBAR must be
     `v1VsV2.moreHbar`.
   The system prompt now says what the ratio means and lists the new words. New tests cover the
   reviewer's six paraphrases plus two more, the facts accepted when rounded, cut or converted, an
   invented number (with its paid cost line kept), an unknown entity, and both turned-around
   comparisons. The reviewer's probe now refuses all six sentences.
2. **`secrets` could move a measured setting out of the compose hash** (`src/compose.ts`). `secrets`
   now accepts only the kit's optional secrets (`PUBLIC_URL`, `HEDERA_JSON_RPC_BACKUP_URL`,
   `MACHINE_OPERATOR`) and refuses a name that is also set in the clear. Tested with AI_DAILY_CAP,
   SNAPSHOT_PRICE, GATEWAY_URL, ENCLAVE_REGISTRY, HEDERA_JSON_RPC_URL, FACILITATOR_URLS and TEE.
3. **A relay key as a plain path segment passed** (`src/compose.ts`). In the clear,
   `HEDERA_JSON_RPC_URL` can only be Hashio or thirdweb, and `MIRROR_NODE_URL` only the public testnet
   mirror. Any other relay must go in the encrypted backup. Every other URL setting is also refused
   when a path segment is long (16 or more characters) and mixes letters and digits, or when the URL
   has a fragment. Tests: the Validation Cloud-style URL, a custom relay, a keyed mirror, a keyed
   gateway URL and a keyed facilitator. The reviewer's compose probe now refuses all three cases.
4. **A relay outage was reported as the venue's fault** (`src/snapshot.ts`). The venues are now read
   with `readQuoteV2` / `readQuoteV1`. Both are local and built on the fleet host's exported
   `readContract`, ABIs and `encodeV2Path` (fleet-host is not changed). They throw on every failure,
   so `failureReason` reports the real cause: `"the contract reverted"` (a JSON-RPC error from a
   relay that answered), `"the venue quoted nothing"` (a zero), `"the read failed: no JSON-RPC relay
   answered"` (`RelayUnavailableError`), or `"the read timed out"`. The oracles get the same reasons.
   The test chain now throws what the sdk really throws (`JsonRpcError`, `RelayUnavailableError`). A
   new test covers a relay outage on V2 and Supra and a zero quote on V1.

**Rejected or left as they are**
5. **Price changes are not on `ledger-<agent>`.** The code stays as it is: the sdk ledger-line schema
   has no kind for a price change, and adding one belongs to the sdk owner. The doc now says what is
   true: the price history shows only through the revenue amounts and the list of changes in
   `GET /v1/snapshot/status`. Still open as request 6.
6. **The sdk commit `2f78482` is outside the lane.** It stays as its own commit, as disclosed. Its
   fate is for the lead to decide (request 1).

**Tests after the review**
- data-seller: typecheck clean, 6 files, **45 tests pass** (38 before).
- Root `pnpm typecheck`: clean.
- `pnpm -r --no-bail test`: every package passes, except:
  - enclave/deploy `workspace.test.ts`, known and also failing on `main` (request 9);
  - timing tests that fail only under parallel load: kit `limits.test.ts`, skill-base `gate`,
    `trapped` and `videoCut`, and verifier `verify`. Each passes when run alone (kit 13/13 twice,
    skill-base 81 + 4 skipped, verifier 66 + 2 skipped). This branch does not touch those packages.
  - Totals: sdk 308 (+6 skipped), api 122, cli 164, fleet-host 145, gateway 20.

**Still open**
- Request 6 (a ledger message for a price change).
- The number check is a strong filter, not a proof. A sentence built only from true numbers and
  neutral words still passes, and only the numbers and the two comparisons are checked against the
  facts. The fallback (the numbers summary) is always available.

## Blockers

None in this lane. Nothing was sent to any network; no key was read or written.
