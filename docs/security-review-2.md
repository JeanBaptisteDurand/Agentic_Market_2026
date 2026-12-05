# Security review, second round: the code added since the first red team

December 4, 2026, branch `test/red-team-2`. The first red team ([`security-review.md`](security-review.md),
PR 66: 136 attacks, 30 found and fixed) attacked the system as it was at PR 65. PRs 67 to 75 then
added a lot of security-relevant code, each reviewed once but never attacked as a whole: the time
limits and the payment window (PR 67), the load fixes (PR 68), the price floor and signed launches
(PR 69), the prepaid skill credit, the answer cache and retries, billed errors, the settlement audit
and the faucet taint (PR 70), the bridge's resend (PR 72), the bridge's token, the CSP, look-alike
ids and token naming (PR 73, PR 75), the kit's retry waiters (PR 74). This round attacks that code,
one attacker goal at a time, one attacker after another on the same branch, then a reviewer re-checks
every finding and every fix.

**In short.** 146 attacks in six goals. 126 held, each with the line of code that stopped it. **20
were found and fixed**, each with a test that fails on the code before the fix: **5 medium** (our faucet's
money passed off as external revenue, in two ways; a look-alike skill installed with no warning against
the real store; a skill call that held the machine's only worker for free; a faucet drained of its
fees) and **15 low**. **None is critical or high**: no attack reached a user's funds, a key, or the
content of a sealed call. The review of the round found two more low defects, in two of the round's
own fixes, and one gap in this report; all three are fixed below. What is left is written down as
limits of the design, each with its exact fix. **Six of those limits were closed after the report**
(branch `fix/harden-3`, each with a test that fails on the code before its fix): each goal's "What
remains" now ends with a "Closed after the report" line, and the table below counts what is still open.

## The attacker goals

1. **The prepaid skill credit** (PR 70): spend a credit twice, elsewhere, for another skill or as
   another payer; forge or move the payer's proof; keep the work and get the credit back; tamper
   with the client's `credits.json`; make the receipt, the revenue line or the split differ from an
   x402 call; make a credit outlive its day or move its unspent value.

2. **The answer cache, its waiters and the resends** (PR 70, PR 72, PR 74): get a kept answer for
   other bytes or another payer; make one payment yield two answers, or two payments one answer
   counted twice; fill the cache to evict others' answers or exhaust the machine's memory; hold the
   machine's slots through waiters; make a resend pay; poison the cache with an uncharged answer;
   make a dropped call settle when its sender did not want it.

3. **The settlement audit and the faucet taint** (PR 70, PR 72): make a revenue line count without a
   real payment from its payer (another payer's transaction, a transaction to another account, a
   pack with units left, a failed or scheduled transaction, another token); make honest lines flip
   to refused or stay pending (order, restarts, starved look-ups, mirror node errors); make the
   faucet's money look external (a fourth hop, more than 500 accounts, a contract, a vault or a
   machine in the path, a swap); make the site or the MCP show a refused or pending line as revenue.

4. **Signed launches and the price floor** (PR 69): launch for an owner without its key (a malleated
   or replayed signature, ECDSA and ED25519 mixed up, a key list or threshold key, a key rotated or
   cached, clock skew, a launch for another host, vault or template); go past the per-owner cap or
   the allowlist; keep other owners from launching; make the vault swap under its floor (a route added
   or changed after launch, a floor from a moved pool, rounding, a large swap approved before the floor
   rose, the threshold order's under-floor state).

5. **The bridge's token, the CSP, look-alike ids and token names** (PR 73, PR 75): leak the bridge's
   local token (an error, a log line, a URL, the process list, the leak page, a world-readable config,
   a squatter on the port despite the proof) or get past it (a method, a path, a header's case or a
   duplicate); find a script or connect source the site's CSP still allows, or a page it does not
   cover; get a look-alike skill id past `skill_add`, or a token named as another (a Unicode or ASCII
   look-alike, a known id with a hostile symbol, an id cut in a row).

6. **Time limits, lanes and the faucet in parallel** (PR 67, PR 68, PR 74): make a user pay for a call
   that timed out or was cut at its payment's window; starve the skill gate's queue or the fleet
   host's turn and order lanes so that a stop, a pause or a guardian's action comes late; race the
   faucet's parallel transfers past its daily or per-network caps (reserve, send, give back after a
   failed transfer); make the plan purchase that settles in the background charge twice or count our
   machine as unpaid; hold the kit's retry waiters to block calls.

## Method

The same as the first round ([`security-review.md`, "Method"](security-review.md#method)):

- **Offline only**: services started the way their tests start them, with the stand-ins in the
  repository (mock facilitator, mock Hedera, fake chain); no network beyond 127.0.0.1, no Docker
  engine, no key, no transaction.
- **Read the defending code end to end**, list what a capable attacker would try, then **try each
  attack for real** (on the HTTP routes of a running machine, as its tests do).
- **A finding counts only with a test that fails on the code before the fix**, then the fix at the
  cause, then the test green. An attack that fails gets one line naming the code that stopped it.
- **Stop at proof**: nothing here is a usable exploit against anyone.
- Severity as in the first round: **critical** (funds or secrets of many users), **high** (one user's
  funds or content without their action), **medium** (bounded loss, or an unusual setup), **low**
  (defence in depth, availability at a cost, or the payer's own loss on a broken line). Each finding
  says whether **testnet** (anyone, during judging) or **the demo** would have hit it.

## Results at a glance

| Goal | Attacks | Held | Found and fixed | Open (written up) |
|---|---|---|---|---|
| 1. The prepaid skill credit | 25 | 23 | 2 low | none; 6 limits of the design, below (1 more closed after the report) |
| 2. The answer cache, waiters and resends | 20 | 17 | 3 low | none; 3 limits of the design, below (1 closed after the report, which left a narrower limit, a waiting copy's hang-up) |
| 3. The settlement audit and the faucet taint | 24 | 17 | 2 medium, 5 low | none; 7 limits of the design, below |
| 4. Signed launches and the price floor | 22 | 21 | 1 low | none; 3 limits of the design, below (1 more closed after the report) |
| 5. The bridge's token, the CSP, look-alike ids, token names | 28 | 24 | 1 medium, 3 low | none; 5 limits of the design, below (3 already in the first round's; 1 more closed after the report) |
| 6. Time limits, lanes and the faucet in parallel | 27 | 24 | 2 medium, 1 low | none; 4 limits of the design, below (2 closed after the report; one of them left a narrower limit, the caller's hang-up) |
| **All goals** | **146** | **126** | **5 medium, 15 low** | none; 28 limits of the design (32 at the report; 6 closed after it, 2 narrower ones left by them) |
| Review of the round | (the 20 fixes) | 18 of 20 fixes sound as written | 2 low in two fixes (goal 3), 1 gap in this report (goal 1) | none |

### Every finding

Each test failed on the code before its fix and passes after it; the reviewer checked this again by
reverting each goal's fix alone. "Testnet" means anyone, during judging; "demo" means the recorded
demo or a judge's live run.

| Id | Goal | Severity | The defect | Test (fails before the fix) | Fix | Testnet / demo |
|---|---|---|---|---|---|---|
| C1 | 1 | low | One payer could fill the machine's credit cap, so no one could buy a credit for a day | `enclave/skill-base/test/redteam2Credit.test.ts` | `credit.ts`, `gate.ts`: the cap counts unspent credits, 20 per payer | yes / `skill_run` users only |
| C2 | 1 | low | A purchase whose caller had gone was still settled | `redteam2Credit.test.ts` | `enclave/kit/src/machine.ts`, `#paidClearWork` | the payer's own broken line |
| W1 | 2 | low | A waiting retry that had itself gone still made the dropped call settle | `enclave/kit/test/redteam2Cache.test.ts` | `machine.ts`, `#sealedHeldCall` | the payer's own broken lines |
| R1 | 2 | low | One payment bought unlimited downloads of its answer | `redteam2Cache.test.ts` | `answerCache.ts`: 2 replays at most | yes / no |
| S1 | 2 | low | `skill_run` paid per call did not resend after a broken line | `packages/cli/test/skillCredit.test.ts` | `packages/cli/src/mcp/skills.ts`, `sendRun` | older images only |
| T1 | 3 | **medium** | Taint that reached an account after it was walked never moved on | `services/api/test/redteam2Revenue.test.ts` | `faucetFollow.ts`: one sweep in time order | yes / no |
| T5 | 3 | **medium** | Faucet money split by a skill to its outside creator came back as external | `redteam2Revenue.test.ts` | `faucetFollow.ts`, `indexer.ts`: our machines pass the taint on | yes / no |
| T3 | 3 | low | Dust could fill the 500 followed places | `redteam2Revenue.test.ts` | `faucetFollow.ts`: grants first, then by taint | yes / no |
| T2, T6 | 3 | low | An account found late was read from the wrong time | `redteam2Revenue.test.ts` | `faucetFollow.ts`, `indexer.ts` | yes / no |
| T4 | 3 | low | Two moves in one transaction counted once | `redteam2Revenue.test.ts` | `chain.ts`: told apart by consensus timestamp | yes / no |
| A1 | 3 | low | One transfer paying two machines counted its payer's debit twice | `redteam2Revenue.test.ts` | `settlementAudit.ts`, `views/ledger.ts` | only with a facilitator outside the `exact` scheme |
| L1 | 4 | low | One account kept every other owner from launching | `enclave/fleet-host/test/redteam2Launch.test.ts` | `fleetHost.ts`, `launch`: 5 launches a minute per owner | yes / no (allowlist) |
| L1 | 5 | **medium** | The look-alike check compared with nothing against the real store | `packages/cli/test/skills.test.ts`, `services/api/test/redteam2StoreShape.test.ts` | `packages/cli/src/mcp/skills.ts`: the store's real shape | yes / empty store |
| L2 | 5 | low | `rn`, `vv`, `cl`, `0`, `1` look-alikes were not flagged | `packages/sdk/test/redteam2LookAlike.test.ts` | `lookAlike.ts`, `skeletonSkillId` | yes / no |
| P1 | 5 | low | A squatter could relay the bridge's proof from another port | `packages/cli/test/redteam2Token.test.ts` | `proof.ts`, `app.ts`, `client.ts`: the proof names the port | no / no (a second local account) |
| P2 | 5 | low | The bridge's proof was checked once, at launch | `redteam2Token.test.ts` | `commands/claude.ts`: checked every second | no / no |
| G1 | 6 | **medium** | A call paid per call started work its payment could not cover, and held the only worker for free | `enclave/skill-base/test/redteam2Window.test.ts` | `enclave/skill-base/src/gate.ts`, `#handle` | yes / yes if attacked |
| G2 | 6 | **medium** | A transfer failed at consensus gave the asker's place back though the faucet paid the fee | `services/faucet/test/redteam2Faucet.test.ts` | `services/faucet/src/transfer.ts`, `app.ts` | yes / yes if attacked |
| G3 | 6 | low | A payment valid in the future gave the work the whole request limit | `enclave/kit/test/redteam2Window.test.ts` | `machine.ts`: 402 past 185 s | yes / no |
| V1 | review | low | Our machines passed on more taint than their payers ever received (T5's fix) | `redteam2Revenue.test.ts`, "review: what an account passes to our machines" | `faucetFollow.ts`: capped by the taint received | yes / no |
| V2 | review | low | A re-read from an earlier receipt dropped the transfers already read (T6's fix) | `redteam2Revenue.test.ts`, "review: an account read again" | `indexer.ts`, `chain.ts`: only the gap is read | yes / no |

(Goals 4 and 5 each named a finding L1 when they were found; the goal column tells them apart.)

## Goal 1: the prepaid skill credit

**The code attacked.** `enclave/skill-base/src/credit.ts` (the credit book: issue, use, hold, commit,
release, prune), `enclave/skill-base/src/gate.ts` (`POST /v1/credits`, the `/run` route's `prepaid`
hook, the split in `settled`), the kit's prepaid path and `paidClear` (`enclave/kit/src/machine.ts`),
the settlement audit (`services/api/src/settlementAudit.ts`) for I12, and the client side:
`skill_run`'s purchase, reuse and `credits.json` (`packages/cli/src/mcp/skills.ts`,
`packages/cli/src/secureFile.ts`). The attacks are tests in
`enclave/skill-base/test/redteam2Credit.test.ts` (machine side) and the last `describe` of
`packages/cli/test/skillCredit.test.ts` (client side), next to PR 70's own tests in
`enclave/skill-base/test/hardpay.test.ts`.

### What held

| # | Attack | Stopped by |
|---|---|---|
| 1 | Spend one credit twice in a row (a second `/run` after a charged one) | `credit.ts:178`: a spent credit is refused (402, `X-Credit-Refused`) before any work |
| 2 | Spend one credit twice at once (two sealed `/run` over HTTP, same token) | `credit.ts:179`: held synchronously after the last `await`; one served and split once, the other refused |
| 3 | Spend a credit on another machine of the same skill | `credit.ts:169`: the token must be signed by this machine's key (keys are random per boot) |
| 4 | Spend a credit for another skill or version | `credit.ts:169` and `:173`; a machine only signs credits of its own skill, and refuses to sell another (`gate.ts:174`, 400, no 402) |
| 5 | Spend a credit as another payer (no proof, another key's proof) | `credit.ts:174` and `:176`: the proof must recover the payer named in the signed token |
| 6 | Change the token's price, payer, skill, expiry or id and keep the signature | `credit.ts:169`: the signature covers the canonical JSON of every field |
| 7 | Move a payer's captured proof to another body | `credit.ts:176`: the proof covers `sha256(JSON.stringify(body))`; any other body recovers another address |
| 8 | Buy two credits with one signed payment, or reuse a purchase's payment on `/run` | `x402.ts:304`: the kit's replay guard (first round), one payment serves one request |
| 9 | Keep the work and get the credit back: hang up during the work | `machine.ts:988`: the caller gone, the credit is given back **and** no answer is sent or kept (the charged-answer cache keeps only charged answers) |
| 10 | Make the worker fail after its work so the answer carries it uncharged | `single.ts:27`, `videoCut.ts`: outputs are read only on a clean exit; an error answer has a code and a message, no output |
| 11 | Replay the sealed bytes of a credit call to be served again | `machine.ts:770` and `:773`: the kept answer is returned (sealed to the sender), no second spend; otherwise refused as a replay |
| 12 | Use a credit past its day | `credit.ts:207`: pruned at expiry; refused as unknown or expired |
| 13 | Make a credit outlive its day by holding it across its end, then failing | `credit.ts:207`: a held credit stays only until its call ends; given back, it is pruned on the next use |
| 14 | Move a credit's unspent value to another payer, skill or machine, or get it refunded | no such path: the book has no transfer; the token binds machine, payer, skill and version (`credit.ts:169`-`176`) |
| 15 | Make the receipt differ from an x402 call's | `machine.ts:1018`: the same code path signs it; same payer, amount and role, `payment` = the purchase's settlement |
| 16 | Make the split differ (twice, or on another amount) | `gate.ts`, `#settled`: once per request, on the credit's price (the price registered on chain, fixed per version), same legs as an x402 call (test 7 of the red team file) |
| 17 | Make the revenue line count more than was paid (I12) | `settlementAudit.ts:186` and `:190`: the purchase transaction must credit the machine and debit the line's payer; lines naming it beyond that are refused |
| 18 | Present the gateway's credit proof (same message format) to a skill machine | `credit.ts:172`: credit ids are random per machine; another machine's id is unknown here |
| 19 | Pass another document the machine signed (a receipt, a model attestation) as a token | `credit.ts:51`: a strict schema with `kind: "skill-credit"`; only `issue` signs one |
| 20 | `credits.json`: another payer's entry, or another payer's real token planted under our payer | `skills.ts:523` picks only our payer's entries; a planted token is refused by the machine (`credit.ts:176`), the client buys one new credit, the run succeeds, the planted credit stays its owner's, unspent |
| 21 | `credits.json` as a symlink to another file | `secureFile.ts:75` and `:85`: written to a new temp file, then renamed over the link; the target is never written |
| 22 | `credits.json` world-readable | rewritten 0600 at the next keep (`skills.ts:502`); a token read from it is useless without the payer's key (`credit.ts:174`-`176`) |
| 23 | A machine sells the client a credit for another payer, machine, skill or price | `skills.ts:553`-`558`: refused before use (the purchase is lost, as any payment to a lying machine, under I11's caps) |

### What was found and fixed

**C1 (low): one payer could stop a machine selling credits to everyone for a day.** The book's cap
(`SKILL_CREDITS_HELD`, 10 000) counted every unexpired credit, **spent ones included**, and had no share
per payer. The API doc said "10 000 unspent credits"; the code counted purchases of the last 24 hours.
So one payer buying 10 000 credits (100 test USDC on a 0.01 skill, 500 on `video-cut`), or a busy day of
honest calls, made `POST /v1/credits` answer 503 to everyone until the oldest expired, and
`skill_run` has no other way to pay a call longer than one transfer's window (`video-cut`, the hero
of the demo). *Test*: `redteam2Credit.test.ts`, "spent credits do not count against the machine's
cap" (`full` was `true` after two spent credits with a cap of two) and "one payer holds a share of
the unspent credits at most" (the 21st purchase by one payer was sold). *Fix* (`credit.ts`,
`gate.ts`): the cap counts unspent credits only (a spent one is still remembered until its expiry, so
it is refused as spent), and one payer holds `SKILL_CREDITS_PER_PAYER` (20) unspent credits at most on
one machine; both are checked in the purchase's `run`, after the payment's verification and before
its settlement (503, nothing charged). *Testnet*: yes, anyone with test USDC from a faucet. *Demo*: the
demo runner pays `trapped-demo` per call, so only `skill_run` users would have been blocked.

**C2 (low): a purchase whose caller had gone was still settled.** `paidClear` (the kit's paid route in
the clear: the skill credit, the gateway's packs, the data seller's snapshot) settled after its `run`
without checking the caller, while the sealed path does (`machine.ts:988`, "a payer never pays for an
answer it cannot get"). A client that gave up during the verification (a slow facilitator, a broken
line) was charged and its credit token went nowhere: the book held an unspent credit nobody could
name. *Test*: `redteam2Credit.test.ts`, "a caller gone before the settlement is not charged" (one
settlement on the code before the fix). *Fix* (`machine.ts`, `#paidClearWork`): a caller gone before
the settlement releases the payment, counts as unpaid work (as the sealed path), and nothing is
settled or issued. *Testnet and demo*: only a payer's own broken line; no third party gains.

### What remains

Limits of the design, not attacks that worked; each would change what a credit is:

- **Many payers can still fill the machine's cap** (found by the review of C1's fix). C1 counts only
  unspent credits and gives one payer 20 of them, so filling the 10 000 now takes 500 funded accounts
  instead of one, **at the same total cost as before**: 100 test USDC on a 0.01 skill, 500 on
  `video-cut`. `POST /v1/credits` then answers 503 to everyone until those credits expire (a day), and
  since G1 `video-cut` cannot be paid any other way. The fix raised the number of accounts needed, not
  the price. Accepted for the hackathon: test USDC is rationed by the faucets, and the attacker's
  credits stay unspent on our machine's account. Exact fix: a much higher cap (a credit is a few
  hundred bytes in memory; 200 000 fit in about 50 MB) with a shorter life for an unspent credit
  (an hour), so that blocking the machine costs that price again every hour.
- **A restart loses every unspent credit.** The book is in memory and keys are random per boot, so
  tokens of an earlier boot are refused (fail closed: never spent twice), and their payers lose one
  call's price each, with no refund. Exact fix: on boot, publish the unspent credits' purchase
  transactions on the ledger topic as "unspent at restart", or refund them from the machine's account.
- **A credit bought while the skill was servable cannot be spent once it is revoked or rejected**
  (503 before any work); its value stays on the machine's account.
- **An unspent credit is never split.** Its price stays on the machine's account (where it funds the
  machine's AI plans, B15); no revenue line is written for it, so I12's sums never count it: the
  figures stay honest, the creator is not paid for a call nobody made.
- **A purchase answer lost after its settlement** (the line breaks while the token travels back) is
  paid and lost. Exact fix: keep each issued token by its payment's replay key for a few minutes and
  answer it again for the same `X-PAYMENT`.
- **The outer 402's `X-Credit-Refused`** is in the clear: a network observer learns that a credit was
  used and why it was refused (not the content, which stays sealed).

**Closed after the report:** *two `skill_run` of the same skill at once could lose one kept credit*
(`credits.json` was read, changed and written without a lock). Every change of the file (keeping a
credit, taking one out) is now one step under a lock folder next to it (`withFileLock`, the day's
spending lock: a 5 s bounded wait, a crashed holder's lock broken once 15 s old), in
`packages/cli/src/mcp/skills.ts` (`updateCredits`, `keepCredit`, `takeKeptCredit`); the write stays
atomic and 0600 and still replaces a link without writing its target. *Test*:
`packages/cli/test/creditsConcurrency.test.ts` (before the fix: 12 keeps at once left 1 credit, a take
and a keep at once lost the kept credit, two takes at once both got the same one).

## Goal 2: the answer cache, its waiters and the resends

**The code attacked.** The kit's answer cache (`enclave/kit/src/answerCache.ts`: 5 minutes, 64 MiB,
keyed by the sha256 of the whole sealed request), the sealed path that uses it, the single waiting
retry and the `409` to further copies (`enclave/kit/src/machine.ts`, `#sealed`, `#sealedHeldCall`,
the caller-gone rule in `#workAndCharge`), the replay guard (`enclave/kit/src/sealed.ts`,
`ReplayGuard`), the gateway's large-call pool (`enclave/gateway/src/gateway.ts`), and the two clients
that resend the same bytes: the bridge (`packages/cli/src/bridge/gateway.ts`, credit packs and paid
per call) and `skill_run` (`packages/cli/src/mcp/skills.ts`, `sendRun`). The attacks are tests in
`enclave/kit/test/redteam2Cache.test.ts` (on the machine's route, and once over a real socket) and
the two "red team 2 (S1)" tests of `packages/cli/test/skillCredit.test.ts` (a real skill machine
behind `skill_run`), next to PR 70's and PR 74's own tests (`enclave/kit/test/hardpay.test.ts`,
`packages/cli/test/bridgeRetry.test.ts`).

### What held

| # | Attack | Stopped by |
|---|---|---|
| 1 | Get a kept answer with other bytes that share the victim's `enc` (another ciphertext) | `machine.ts:760`: the message is opened before the cache is read; the AEAD refuses it (400), it never reaches the cache or the wait (red team file, "copies of another sender's bytes") |
| 2 | The sender's own second valid message under the same `enc`, to get a second answer | `sealed.ts:164`: the replay key is the `enc`; `machine.ts:774` then finds no call in flight for these other bytes: 400 |
| 3 | Get a kept answer as another payer, or by sending a payment with the copy | `machine.ts:771`: the kept bytes are answered before any payment is read; they are sealed to the first sender's ephemeral key, nobody else can open them |
| 4 | Two payments, one answer counted twice: a retry carrying its own payment while the first call runs | `machine.ts:793`-`817`: the waiting copy reads no payment; it gets the first call's answer, one settlement, and its own payment stays unspent and usable once elsewhere (red team file) |
| 5 | One payment, two runs: copies of a paid call's bytes while it runs | `machine.ts:784`: one copy waits for the first call's answer (one run, one settlement), the others get `409` at once (`hardpay.test.ts`) |
| 6 | A second receipt or revenue line from a replay | `machine.ts:1046`: the revenue line is written only after a charge; a replay returns the stored sealed bytes, nothing is signed or written |
| 7 | Poison the cache with an uncharged answer (an error, a refusal inside the seal) | `machine.ts:843`: only an answer with a receipt is kept or handed to a waiter; a `429` and a `422` answer are not (red team file, `hardpay.test.ts`) |
| 8 | Make a resend pay: a resend after the answer was forgotten, carrying a payment | `machine.ts:771`-`776`: refused as a replay (400) before any payment is read; nothing charged (red team file) |
| 9 | Two resends racing from one client | `gateway.ts:479`, `:577`, `:639`: one resend per call (`Resend.done`), never with a payment header (`postSealed`, `gateway.ts:555`); `skill_run` resends once per break, never with a payment; a third copy meets the kit's `409` |
| 10 | Hold the machine's slots through waiters | `machine.ts:793`: a waiting copy gives its slot back; only one may wait per call (`:784`); a copy needs a slot to be read at all (red team file, `maxConcurrentSealed: 1`: the copy is refused busy, nothing charged) |
| 11 | Fill the gateway's large-call pool with waiters | `gateway.ts:138`-`142`: the front door counts a waiting copy in its pool of 8, so its memory bound holds (and senders who trickle bodies could already fill it, by design) |
| 12 | A cache key collision or a prefix of the sealed bytes | `answerCache.ts:44`: sha256 of every byte of the message |
| 13 | Exhaust the machine's memory through the cache | `answerCache.ts:69` and `put`: 64 MiB in all, oldest first, an answer larger than that is not kept (the copies sent out are R1 below) |
| 14 | Slip a third copy between a waiter's wake-up and its new reservation | `machine.ts:812`-`824`: no `await` between them; the reservation is synchronous |
| 15 | A third party waits on a victim's call so that its dropped call settles | a waiter needs the exact sealed bytes, which only the path between client and machine sees; such a party can already keep the call's connection open; it gets nothing it can open |
| 16 | A waiter served as a new call after the first ended with no answer, to run it unpaid | `machine.ts:824`-`833`: it is served with its own outer headers; the clients' resends carry no payment, so it is a `402`, never paid (`bridgeRetry.test.ts`, "a paid request that never arrived"; S1's second test) |
| 17 | A kept answer served by a restarted machine | `answerCache.ts`: in memory only; a restarted machine has new keys and cannot open the old bytes |

### What was found and fixed

**W1 (low): a waiting retry that had itself gone still made a dropped call settle.** A copy that waits
for a call in flight is the caller (PR 74, review finding 2): when the first connection drops during
the work, the call settles and the copy gets the answer. But the waiter never watched its own
connection: when the resend gave up too (the local client hung up, the bridge's resend timed out),
it still counted as waiting, so the call settled for an answer nobody would receive, against the
kit's rule "a payer never pays for an answer it cannot get"; and while it sat there, no other resend
of the bytes could wait (`409`). *Test*: `redteam2Cache.test.ts`, "both the first call and its retry
hung up" (one settlement on the code before the fix) and the same over a real socket (the waiter
never left). *Fix* (`machine.ts`, `#sealedHeldCall`): the waiter listens to its own request's abort
signal; when it hangs up, it leaves the wait at once, so the call has no caller again (not settled,
the hang-up counted, as any dropped call), and another resend may wait. *Testnet and demo*: only a
payer whose two connections both drop during one call, one call's price; no third party gains.

**R1 (low): one payment bought an unbounded number of downloads of its answer.** A kept answer was
served to every copy of its bytes for 5 minutes, each a full copy of the answer held in memory while
it is sent, and the slot of a copy is given back as soon as its response starts (before its body is
sent). So one paid call (on the gateway, an answer up to the model's output limit; 0.05 USDC on
`video-cut`, an answer up to about 48 MB) could be downloaded thousands of times in parallel by
readers that never finish: the operator's bandwidth, and the machine's memory, for one payment. Slow
readers of the free `GET /attestation` already cost memory, so this is an amplification, not a new
kind. *Test*: `redteam2Cache.test.ts`, "a kept answer is served again a few times at most" (12
parallel copies all served on the code before the fix). *Fix* (`answerCache.ts`): a kept answer is
served again `ANSWER_CACHE_MAX_REPLAYS` (2) times at most, then forgotten (the bytes are then refused
as a replay); the two clients resend once per break, so an honest call needs at most two
(`skill_run`: after a network error, then after a broken download). *Testnet*: anyone with one paid
call. *Demo*: no.

**S1 (low): `skill_run` paid per call did not resend after a broken line, though the docs said it
did.** `docs/contracts/enclave-api.md` said "`skill_run` and the bridge send the same bytes once more
(with no payment header) after a network error before the answer". The bridge does; `skill_run`'s
per-call path (a machine that sells no credit) returned the error at once: the payment had settled,
the machine kept the answer for 5 minutes, and nobody fetched it. *Test*: `skillCredit.test.ts`,
"red team 2 (S1): paid per call, the answer lost after the machine charged it" (`ok: false`, one
settlement, on the code before the fix) and "a paid copy that never reached the machine: the resend
gets a 402, which is never paid". *Fix* (`skills.ts`, `sendRun`): after a network error once the
payment was signed and sent (and the run not timed out), the same bytes once more with no payment, as
the bridge; a `200` is the kept answer (the payment stays counted), anything else is never paid and
says so (`payment-unconfirmed`). *Testnet and demo*: only a machine that sells no credit (an older
image), and only the payer's own loss on a broken line.

### What remains

Limits of the design, not attacks that worked:

- **The cache holds one `video-cut` answer.** An answer of up to about 48 MB in a 64 MiB budget: a
  second charged answer within the first's download evicts it, and a payer whose download then breaks
  gets the `400` (the clients say the call was paid; nothing is paid again). An attacker would pay one
  call's price per eviction and cannot see when a victim's line breaks. Exact fix: a budget per role
  of at least two of the manifest's largest answers, or keep each payer's latest answer apart.
- **A waiting copy holds its request in memory without a slot.** It gives its slot back (so copies
  cannot block others: PR 74), but keeps its sealed bytes and the opened request until the call it
  waits for ends: at most one extra request per call in flight. On `video-cut` (≈ 42 MB requests,
  `maxConcurrentSealed` = 7), several payers each with a call in flight and its copy waiting can hold
  about twice the memory the slots were sized for. The gateway's large calls are counted by its pool
  (held, 11 above). Exact fix: drop the opened request while waiting and open the bytes again if the
  copy must be served itself.
- **A `409` after the bridge's resend is counted as spent, which holds only while the waiting copy
  stays connected** (left by the fix below). If that waiting copy hangs up (for example a proxy's
  retried copy tied to the same broken line), the call it waited for has no caller again and is not
  charged (W1): the gateway keeps the units the bridge counted as spent, so the local pack stays one
  call below the gateway's count until it expires (the person's own units, never more than one call's).
  The gateway's `402` cannot repair this: it refuses only a call larger than the pack's units left, and
  an undercount never sends one. Exact fix: on a `409`, wait the `Retry-After` and send the bytes once
  more, which gets the kept answer (charged) or the `400` "already served" (not known).

**Closed after the report:** *the bridge's credit path gave the units back on a resend refused as busy
or `409`*, while the first copy could still be charged (`packages/cli/src/bridge/gateway.ts`). Decided
from the gateway's contract: a `409` means another copy of the bytes already waits for the call, and a
waiting copy is the caller, so the first copy settles when served: its units now stay spent, as at the
gateway (unless that waiting copy hangs up before the answer: the narrower limit above). A busy resend was not read, so nothing is known (served before the break, still running with
its caller gone and then not charged, or never arrived): its units stay counted, and the gateway's next
refusal of that pack ("credit pack has N units left", or "used up") now sets the local count to the
gateway's (`packUnitsLeft`, the store's `correct`) instead of dropping the pack, so its last units still
serve a smaller call and nothing is lost on that path. *Test*: `packages/cli/test/bridgeRetry.test.ts`, "the
bridge's credit pack stays in step with the gateway after a resend refused" (the real kit and gateway;
before the fix: the local pack one unit above the gateway's after a `409`, and a pack with 2 units left
dropped after a busy resend).

## Goal 3: the settlement audit and the faucet taint

**Why it matters.** Hedera's "Most Profitable Agent" prize asks for revenue from others. The site's
"external revenue" figure (I12) is that claim: it must never count a payment that did not happen, nor
our own money (the faucet's grants, the team's accounts). PR 70 added two defences in the indexer: the
**settlement audit** (a revenue line counts only once the mirror node shows its transaction crediting
the machine and debiting the line's payer, because the x402 facilitators are third parties) and the
**faucet taint** (the faucet's USDC is followed, 3 hops and 500 accounts, so that a visitor who moves
it to a second account cannot make it look external).

**The code attacked.** `services/api/src/settlementAudit.ts` (look-ups, grace, misses, verdicts),
`services/api/src/views/ledger.ts` (grouping the lines, totals, sales, the price shown),
`services/api/src/faucetFollow.ts` (the taint rule), `services/api/src/chain.ts`
(`OutgoingTransfers`), `services/api/src/indexer.ts` (`followGrants`, the served list, the audit's
wiring), `services/api/src/classify.ts`, `services/api/src/faucetServed.ts`; what shows the figures:
`views/skills.ts`, `views/fleet.ts`, `web/src/pages/Agents.tsx`, `Skill.tsx`, `DataSeller.tsx`, and
the MCP tools of `packages/cli`; on the machine side, what writes a line and names its payer
(`enclave/kit/src/machine.ts`, `x402.ts`, `payers.ts`, `packages/sdk/src/ledger.ts`) and what the
reference facilitator accepts (`@x402/hedera` 2.33.0, `exact`). The attacks are tests in
`services/api/test/redteam2Revenue.test.ts` (on the indexer as its tests start it: the fake mirror
node, the real HTTP routes), next to PR 70's own tests (`services/api/test/hardpay.test.ts`,
`settlementAudit.test.ts`).

### What held

| # | Attack | Stopped by |
|---|---|---|
| 1 | A line naming another payer's settlement to the same machine (a pack another payer bought, units left) | `settlementAudit.ts:200`: the transaction must debit the line's payer; refused, the pack's honest lines stay counted (`hardpay.test.ts`) |
| 2 | A line naming a transaction that credited another account | `settlementAudit.ts:194` (`hardpay.test.ts`) |
| 3 | A failed settlement (`INSUFFICIENT_TOKEN_BALANCE`) | `settlementAudit.ts:187` |
| 4 | A scheduled transfer not executed yet (the mirror node shows its `ScheduleCreate` only) | `settlementAudit.ts:194`: nothing credited (red team file); once executed it is a real payment |
| 5 | Another token: SaucerSwap's test USDC `0.0.5449` (same decimals), or any token named USDC | `settlementAudit.ts:154`: only Circle USDC's token id counts (`hardpay.test.ts`) |
| 6 | A facilitator reports one real settlement for two calls | `x402.ts:348`: the machine refuses a transaction id it settled in the last 15 minutes; after that, `settlementAudit.ts:196` refuses the line past what the transaction credited |
| 7 | A pack's lines beyond what the purchase paid | `settlementAudit.ts:196`, in consensus order: the lines past it are refused, those before stay counted (`hardpay.test.ts`) |
| 8 | A line with no Hedera transaction | `ledgerLine.ts` (a revenue line names one) and `settlementAudit.ts:173` |
| 9 | A later fake line flips the honest lines before it | `settlementAudit.ts:196` and `:200` return before counting: a refused line takes nothing from the next ones |
| 10 | Restart the indexer (or a backlog): old honest lines are refused before they are read | `settlementAudit.ts:118`: never-asked transactions first; not read yet is `pending`, never `refused` (`settlementAudit.test.ts`) |
| 11 | Mirror node errors (5xx, timeouts, 429) during and after the grace | `settlementAudit.ts:160`: the verdict is unchanged, the line stays pending and counts once read (red team file) |
| 12 | Starve the look-ups with settlements that never appear | `settlementAudit.ts:118` and `:137`: new transactions first, a missing one is dropped after 3 misses (`settlementAudit.test.ts`) |
| 13 | Show a refused or pending line as revenue: totals, sales count, the data seller's price, a skill's receipts, a template's observed price | `ledger.ts:114`, `:164`, `:188`; `skills.ts:141`; `fleet.ts:1043`; the site strikes such a line through with its reason (`Agents.tsx:379`) |
| 14 | Show such a line through the MCP | no MCP tool reads the ledgers: `wallet` and `skill_run` show only the person's own receipts (`walletTools.ts:68`) |
| 15 | A faucet grant recorded `pending` that never went through | `faucetServed.ts:22`: counted as funded by us, which can only lower the external figure |
| 16 | Map a faucet-funded agent to an external owner to wash its grant | `classify.ts:78`: the payer's own grant pays first, then its owner's |
| 17 | A pool, a vault or any contract in the path (one transfer per transaction) | the taint follows any `0.0.x` account (`chain.ts:300`): the pool's next payees get it; two moves in one transaction are T4 below |

### What was found and fixed

**T1 (medium): taint that reached an account after it was walked never moved on.** The follow walked
the accounts breadth first and moved each account's taint once, when it was reached. Money that
reached it later (from an account walked after it) stayed there: A (granted 10) sends 1 to C, 9 to B;
B passes 9 to C; C sends 10 to D. D held 1 of the faucet's 10, and its payments of the other 9 counted
as external. Four ordinary transfers, all within the 3 hops. *Test*: "T1" (`moved` D was 1). *Fix*
(`faucetFollow.ts`): one sweep of every transfer read, in time order; what an account received is
available to its later transfers, whichever account was read first. *Testnet*: anyone with a faucet
grant. *Demo*: no.

**T5 (medium): faucet money paid to a skill and split to its outside creator came back as external.**
Transfers to our machines were not followed (a payment to a machine is revenue). But a skill machine
pays 85 % of each call to its creator, who may be anyone (`docs/creators.md`). A faucet-funded caller
pays the attacker's skill; the machine pays the attacker; the attacker pays `video-cut`: external.
*Test*: "T5" (`external` before the fix). *Fix* (`faucetFollow.ts`, `indexer.ts`): our machines are
**pass-through**: a payment to one does not reduce what its payer can move on (counted twice, never
external), and the machine's own transfers to accounts that are not ours carry the taint on. What one
account passes to our machines, over all its payments, is at most the taint it ever received (V1,
below: without that bound a 1 USDC grant paid a hundred times over with clean money put 100 USDC of
taint on the machine). The indexer now reads the machines that received taint. *Testnet*: anyone who
publishes a verified skill. *Demo*: no.

**T3 (low): dust could fill the 500 places.** The accounts to read were taken in the order they were
found, so one visitor sending one micro-USDC to 500 accounts took every place left, and the next
honest move (a grant sent to an agent's account) was never read on. *Test*: "T3" (with 6 places). *Fix*
(`faucetFollow.ts`): the grants first, then the accounts that received the most taint. *Testnet*: a
few hundred transfers of dust.

**T2 and T6 (low): an account found late was read from the wrong time.** An account was read from the
transfer that found it, not from its first tainted receipt: when a grant was read late (a mirror node
error, the 40 reads per refresh), what the account moved on before was never seen. *Tests*: "T2"
(`from` was the later receipt) and "T6" (an indexer whose first read of a grant fails: D's payment was
external). *Fix*: `from` is the first tainted receipt (`faucetFollow.ts`), and when it moves earlier
the indexer reads the gap before what it already read, keeping every transfer read so far
(`indexer.ts`, `followGrants`; the first version of this fix started the account over, V2 below).

**T4 (low): two moves in one transaction counted once.** `OutgoingTransfers` told records apart by
transaction id; a contract's child records and a scheduled transaction share their parent's id. A
contract (a vault, a pool) that pays two accounts in one call moved the taint to the first only.
*Test*: "T4". *Fix* (`chain.ts`): records are told apart by consensus timestamp.

**A1 (low): one transfer paying two machines counted its payer's debit twice.** The audit checked each
ledger alone. One transfer where an outside account pays `video-cut` 0.05 and a faucet-funded account
pays the gateway 0.05, with a facilitator naming the outside account for both calls: both lines were
verified as the outside account's, 0.10 external from 0.05 of its money. The reference facilitator
refuses a transfer with a second receiver, so this needs a facilitator outside the `exact` scheme
(exactly what the audit does not trust). *Test*: "A1" (both lines verified). *Fix*
(`settlementAudit.ts`, `views/ledger.ts`): the lines that name one transaction are checked together on
every ledger, in consensus order; each machine's credit and each payer's debit count once in all.

### What remains

Limits of the design, with the exact fix where there is one:

- **Past 3 hops the taint is lost.** Four moves after the grant make its money external. The accounts
  at the last hop are read, so the taint they move on is known: exact fix, subtract that escaped amount
  from the published external figure (or follow one more hop each time it is non-zero). The bound: no
  more than the faucet's grants (public) can be made external.
- **More than 500 accounts with real amounts.** Ranking by taint stops dust, not a large faucet-funded
  set; an account followed earlier and pushed out is no longer read. Exact fix: no cap on the grants'
  direct recipients, and subtract the taint of the accounts not read, as above.
- **Another asset.** The taint follows Circle USDC only. Faucet USDC sold for HBAR (a pool, a friend)
  and clean USDC bought back is external. Same bound and same fix as above.
- **Our other accounts are not taint sources.** USDC a team member, an operator or the demo runner gives
  an outsider who pays our agents counts as external. Exact fix: treat their transfers to accounts that
  are not ours as grants.
- **The grace counts from the machine's clock.** A machine whose clock runs more than 3 minutes slow,
  with a mirror node that is a few seconds late, can see an honest line refused for good after 3 misses
  (until the indexer restarts). Exact fix: count the grace from the line's consensus timestamp.
- **A facilitator that settled a payer's pack can name it again**, after the machine's 15 minutes of
  memory, for another call naming the same payer: the pack's last honest lines show refused. The totals
  and the payer are unchanged.
- **Busy accounts are read 2 pages a minute.** A tainted account with hundreds of transactions (a pool,
  a busy machine) is read late; until then its recipients' payments may show as external, then move to
  funded by us. Reading more of an account only adds taint, never removes what was read (V2), but an
  earlier transfer read late can move part of an account's taint from one recipient to another, so a
  recipient's figure may change in either direction while the total taint can only grow. Exact fix:
  publish the external figure only for lines whose payers' followed accounts are caught up.

## Goal 4: signed launches and the price floor

**The code attacked.** The host's check of a signed launch (`enclave/fleet-host/src/host/launchAuth.ts`,
`launch`, `authenticate`, `ownerKeyOf` and `checkSigner` in `enclave/fleet-host/src/host/fleetHost.ts`),
the MCP's signature and its key check before the dialog (`packages/cli/src/mcp/fleet/launchAuth.ts`,
`fleet_launch` in `packages/cli/src/mcp/fleet/tools.ts`), and the floor from end to end: the MCP's
measure (`measureFloors`, `routeFloor` in `packages/cli/src/mcp/fleet/plan.ts`), the vault's routes
(`setSwapRoute`, `_checkSwap`, `requestLargeSwap` in `contracts/src/AgentVault.sol`), the recipes'
minimum output (`finishBuy`, `finishOrder`) and the executor's last check before it sends
(`enclave/fleet-host/src/host/executor.ts`). The attacks are tests in
`enclave/fleet-host/test/redteam2Launch.test.ts` (the host, on the in-memory Hedera) and
`contracts/test/RedTeam2Floor.t.sol` (the vault), next to PR 69's own tests
(`enclave/fleet-host/test/hardenFleet.test.ts`, `contracts/test/AgentVaultFloor.t.sol`).

### What held

| # | Attack | Stopped by |
|---|---|---|
| 1 | Replay a used launch with its ECDSA signature malleated (s → n − s), inside a fresh envelope | `launchAuth.ts:80`: a launch is remembered by its signed content, not its signature bytes; `fleetHost.ts:497` refuses it as used, before any read |
| 2 | An ED25519 signature for an ECDSA account, or an ECDSA one for an ED25519 account (both are 64 bytes) | `launchAuth.ts:63`: the key type is the mirror node's, never the sender's; the right key launches, the other is refused |
| 3 | An account whose key is a key list, a threshold key, a protobuf or DER-encoded key, or a deleted account | `launchAuth.ts:50`-`59`: anything but one plain ECDSA or ED25519 key is `other` and refused (`fleetHost.ts`, `refusal`); a deleted account has no key |
| 4 | A launch for another host, another vault, template, cadence or name than the owner signed | `fleetHost.ts:484` (the host's admitted address is in the signed bytes) and the signature over the whole body (first round's H3 tests, `hardenFleet.test.ts`) |
| 5 | Clock skew between the MCP and the host | `fleetHost.ts:485`-`486`: valid 1 s to 600 s ahead; the MCP signs for 300 s, so either clock may be 5 minutes off; nothing outside is taken |
| 6 | A key rotated between the MCP's check and the host's: the old key (stolen, the reason for the rotation) launches from the host's cache | bounded to the cache's minute (`fleetHost.ts:229`, re-read after 30 s on a refusal only: `:231`), and such a launch gains nothing: the agent only acts once the owner registers it in the vault (`AgentVault.sol:421`, `_onlyOwner`) |
| 7 | Poison the negative cache: a forged launch names an account before it exists, so "does not exist" is cached | `fleetHost.ts:510`: a refusal against an answer older than 30 s reads the key again; the owner launches 30 s later (test) |
| 8 | Get past the allowlist or the per-owner cap with another spelling of the same account (`0.0.0123`, a checksum) | `packages/sdk/src/ids.ts:19`: leading zeros and checksums are refused by the schema; another shard or realm is another account, with no key on testnet |
| 9 | One owner's launches that wait on the chain (vaults the relay cannot read yet) hold the host's 4 places | `fleetHost.ts:391`: a launch under way holds its place in the owner's cap, so one owner holds 3 of the 4, the 4th is `owner-limit`; another owner launches (test) |
| 10 | Fill the host's memory of used launches (4 096) so every launch is `busy` | only launches counted in the window are remembered (20 a minute, 10 minutes each: 200 at most) |
| 11 | Lower the host's floor with a `set-rules` on the orders topic | the topic's submit key is the owner's (`ownerChain.ts:143`); the message's hash must be its text's (`hcsMessages.ts:373`) and the vault's `policyOf` (`fleetHost.ts`, `handleOrder`); and the executor reads the floor on the vault before it sends (`executor.ts:116`) |
| 12 | A route removed while the agent runs, then added again with a lower floor, or the same pair on another fee tier | `AgentVault.sol:548`: while an agent is registered, only a route still allowed may change, and only upwards (`RedTeam2Floor.t.sol`) |
| 13 | A large swap requested at the floor, approved, and made after the owner raised the floor | `AgentVault.sol:312`: `swap` checks the route's floor of the moment it runs, approved or not; refused before the router (`RedTeam2Floor.t.sol`) |
| 14 | A hacked host's large-swap request with a minimum under the floor (for the owner to approve by mistake) | `AgentVault.sol:378`: `requestLargeSwap` checks the floor before it records anything |
| 15 | Rounding at the floor: a minimum one unit under it, at any size; a size whose floor rounds to 0 | `AgentVault.sol:795`: `amountOutMin ≥ amountIn × minRate / 1e18` rounded down, and never 0 (fuzzed over every size up to the per-operation maximum: the loss is at most one base unit) |
| 16 | The host's floor older than the vault's (the owner raised it on chain; `set-rules` not read yet), so the host sends a minimum under it | `executor.ts:116`: the last check reads `swapRouteOf` on the vault; nothing is sent (and the vault would refuse it) |
| 17 | The threshold order on a pool under the floor: fire anyway, or close for good | `thresholdOrder.ts:240`-`253`: it holds as `under-floor` and watches again; a minimum is never under the floor (PR 69's tests) |
| 18 | A swap whose quote is above the floor but whose slippage minimum is under it | `smartDcaPlus.ts:314`, `thresholdOrder.ts:253`: the minimum is raised to the floor, which the vault accepts at equality |

Three more attacks worked as the first round already wrote them down, and are limits below, not new
findings: a floor computed on a pool moved at the launch (its "What remains" 1), forged launches from
unknown accounts that keep new owners `busy` (2), and an owner with several accounts holding more slots
(3).

### What was found and fixed

**L1 (low): one account kept every other owner from launching.** The host counts the launches that
passed the checks needing no read, 20 a minute for the whole host (first round, P5), so a flood cannot
starve the running agents' reads. A signed launch passes those checks, and a launch is signed by the
owner's own key: any testnet account (free) can sign launches for itself. Twenty of them a minute, each
naming a vault the account does not own (or one that already has an agent), are counted, read the
chain twice, and are refused; every other owner then gets `busy` until the minute ends, again each
minute, at no cost on chain (no vault, no HBAR). `fleet_launch` retries a `busy` host for about 45 s,
then fails, with the vault, its allowances and the orders topic already made. *Test*:
`redteam2Launch.test.ts`, "one owner's self-signed launches, refused after they count, no longer keep
every other owner busy" (the honest owner's launch was `busy` before the fix). *Fix*
(`fleetHost.ts`, `launch`): one owner account takes at most `perOwnerPerMinute` of the minute's
launches (default: its live-agent cap + 2, so 5), counted after its signature (so no one spends another
owner's share), `busy` before any read beyond that. One account now holds 5 of the 20; filling the
window takes 4 accounts, each with its own key, which is the first round's limit 3 below. *Testnet*:
yes, anyone with an account during judging. *Demo*: no, the demo host's `OWNER_ALLOWLIST` refuses any
other account before the count.

### What remains

Limits of the design, with the exact fix where there is one:

- **The floor is half the pool's rate at the launch** (first round, limit 1): a hacked host can still
  sell at it, and a pool moved at the moment of the launch sets it from the moved rate. Each route is
  measured on its own pool, so an attacker who moves one pool sets that route's floor. Exact fix (not
  made: the test pools are thin, 7 % apart in test S9 on December 3 and 25 to 39 % apart on December 5
  in `dca-5`'s journal): refuse a launch whose two routes disagree by more than the venue gap Smart DCA+
  is launched with (50 % on testnet since PR #89; the recipe's default is 25 %), and keep the higher of the plan's and the launch's floors.
- **Several accounts still share the host** (first round, limits 2 and 3): forged launches from unknown
  accounts use the 30 key reads a minute, and 4 accounts with their own keys can fill the launch
  window, as 2 can fill the slots. Exact fix: an owner allowlist (the demo has one), or a small HBAR
  deposit per launch, refunded at activation.
- **A key rotated away still launches for up to a minute** from the host's cache. It gains nothing (the
  owner registers the agent), but it holds one of the owner's places until the birth expires. Exact
  fix: read the key again for every launch whose key was read before the owner's last key change
  (`/api/v1/accounts` gives no such time; the mirror node's transactions do).

**Closed after the report:** *the ECDSA signature was not checked for a low `s`.* Checked again: the
Hiero SDK's `verify` (2.x) already refused a high `s`, and its `sign`, which the MCP uses, always gives
a low one; but the host relied on that. It now refuses a high `s` (or an `s` of zero or past n) itself,
with its own reason, before the library is asked (`enclave/fleet-host/src/host/launchAuth.ts`,
`ecdsaHighS`; `fleetHost.ts`, `launch`); ED25519 signatures are not read as ECDSA. *Tests*:
`enclave/fleet-host/test/hardenLowS.test.ts` (before the fix: the refusal named no high `s`; the host
had no check of its own) and `packages/cli/test/launchLowS.test.ts` (the MCP's `signLaunch` gives a low
`s` for 300 launches with 10 fresh keys).

## Goal 5: the bridge's token, the CSP, look-alike ids and token names

**The code attacked.** The bridge's local token: `packages/cli/src/bridge/auth.ts` (the check),
`app.ts` (the guard every route goes through), `proof.ts` and `client.ts` (the proof the launchers check
before they send the token), `up.ts` (the token read at start, the leak page), `commands/claude.ts` and
`claudeEnv.ts` (the launcher), `commands/leaksCmd.ts` (the leak page file), `init/opencode.ts` (OpenCode's
`{file:...}` reference), `wallets.ts` and `secureFile.ts` (the 0600 file). The site's CSP: `web/csp.ts`,
the site block of `ops/vps/Caddyfile.sealcell`, the meta fallback (`web/vite.config.ts`), the zod switch
(`web/src/zodConfig.ts`), and every other route of the same origin. The look-alike rule
(`packages/sdk/src/lookAlike.ts`) and its two users (`skill_add` in `packages/cli/src/mcp/skills.ts`,
the site's skill page). The token naming rule (`packages/sdk/src/tokens.ts`) and its users (the MCP's
fleet tools, the pane's copy, the site). The attacks are tests in
`packages/cli/test/redteam2Token.test.ts` (the real bridge on 127.0.0.1, raw bytes on the socket),
`packages/sdk/test/redteam2LookAlike.test.ts`, the "L1 (round 2)" test of
`packages/cli/test/skills.test.ts`, and `services/api/test/redteam2StoreShape.test.ts`.

### What held

| # | Attack | Stopped by |
|---|---|---|
| 1 | `HEAD`, `OPTIONS` (with a preflight's headers), `PUT`, `DELETE`, `PATCH`, `TRACE` on every route, without the token | `app.ts:76`: the guard is one middleware on `*`, before any route: 401 (or 400), no CORS header, nothing reaches the gateway (test) |
| 2 | A path the routes do not match: `//v1/models`, `/v1/../local/status`, `/%6cocal/status`, `/V1/MODELS`, a trailing `/`, `*` | the same middleware, which does not depend on the route (test) |
| 3 | The header's case (`AUTHORIZATION: bEaReR`), two `Authorization` or two `X-Api-Key` lines (the token split in halves), padding, `Token`, `Basic`, `Proxy-Authorization`, a cookie, `X-Api-Key: Bearer <token>` | `auth.ts:22`: only the first `authorization` (Node drops the duplicates) as `Bearer <one value>`, and `x-api-key` whole; a joined or split value is another value (raw socket test) |
| 4 | The token in the query string, in a path parameter or as a path segment | `auth.ts:22`: only the two headers are read; none of the answers echoes it (test) |
| 5 | A 2 MB body without the token, to make the bridge read it | `app.ts:93`: the token is checked before the body limit and before any read; 401, nothing sent (test) |
| 6 | Learn the token by timing | `auth.ts:38`: SHA-256 digests compared with `timingSafeEqual`, every presented value compared |
| 7 | Make an error carry the token: a 404, a 413, a 400 (bad JSON), a wrong method, the leak page, the status with a nonce | the token is never in a message: `fail` (`app.ts`) writes only fixed words, the path and the method; checked on every body and header (test) |
| 8 | Read the token from the process list | it rides in the assistant's environment (`claudeEnv.ts:19`), never in its arguments; another account cannot read a process's environment |
| 9 | Read it from a world-readable file | `opencode.json` (0644) holds only `{file:<path>}` (`init/index.ts:81`); `bridge-token` is created `O_EXCL` 0600 in a 0700 folder (`wallets.ts:236`, `secureFile.ts`); `leaks.html` holds no token and is 0600 |
| 10 | A config folder path that would break OpenCode's `{file:...}` parsing (a `}`, a quote, a control character) | `opencode.ts:49`: refused, `init` prints the snippet to add by hand |
| 11 | A squatter on the port at launch (no relay) | the first round's L2, still green (`client.ts:46`) |
| 12 | A squatter on `[::1]:<port>` or `0.0.0.0:<port>` while the bridge is up | every client dials `127.0.0.1` (`client.ts:32`, `claudeEnv.ts`, `init/index.ts:79`), where the bridge's own bind (`up.ts:125`) is the most specific |
| 13 | Forge the proof without the token | `proof.ts`: HMAC-SHA256 keyed by the token over a fresh 32-byte nonce |
| 14 | A script or connect source the CSP still allows | `web/csp.ts`: `'self'` only, plus the two public relays in `connect-src`; no `unsafe-inline`, no `unsafe-eval`, no wildcard, no scheme (`web/test/csp.test.ts`, which also checks the Caddyfile holds the same text) |
| 15 | A same-origin response used as a script (`script-src 'self'`): the manifest bytes anyone registers (`/api/skills/<id>/manifest`), a `SKILL.md` under `/.well-known/`, a verifier report, the fake attacker's feed | every response of the origin carries `nosniff` (`Caddyfile.sealcell:32`, `services/api/src/app.ts:102`) and these are JSON (`app.ts:158`), Markdown or an event stream: a browser refuses them as scripts; the attacker's page has its own hash-only policy |
| 16 | A page the policy does not cover | only the SPA block serves HTML; the meta fallback is the same list minus `frame-ancestors` and is the first tag of `<head>` (`vite.config.ts:27`) |
| 17 | The zod switch: a parse before it, so `new Function` would need `unsafe-eval` | `web/src/main.tsx:2`: imported first; without it zod's probe fails closed (a report, not a need for `unsafe-eval`) |
| 18 | A Unicode look-alike skill id (Cyrillic, full-width, a mark) | `SkillIdSchema` (`packages/sdk/src/contracts/primitives.ts:121`): lowercase ASCII, checked by `skill_add` before any read and by the indexer before any listing |
| 19 | The case or the separators (`Video-Cut`, `video--cut`, `v-i-d-e-o-c-u-t`) | `lookAlike.ts:19`, `:51`: lowercased and squashed |
| 20 | A known token's id with a hostile symbol | `tokens.ts:58`: a known id always gets the product's own symbol |
| 21 | An unknown token named `USDC`, or after a known id | the indexer keeps 1 to 12 ASCII letters and digits that name neither dollars nor HBAR (`services/api/src/format.ts:101`, first round S1), and `tokenUnit` writes the id after any symbol |
| 22 | A token id that reads as a known one (`0.0.05449`, full-width digits) | ids are canonical: `fromLongZeroAddress` prints a `BigInt` (`ids.ts:79`), the schemas and the pane's `isEntityId` take ASCII digits only |
| 23 | An amount that pushes an unknown token's id past the 60-character cut of a journal row, so the row reads `0.0.5449` | a decision word is 24 characters at most (`hcsMessages.ts:268`) and the id comes before the amount (`tokens.ts:70`): it always ends before character 47 |
| 24 | `fleet_approve` naming another token than the request's | `tools.ts:1170`: the token is the vault's `requestOf(id).token`, named by the sdk's rule; an unknown one in base units with its id |

### What was found and fixed

**L1 (medium): `skill_add`'s look-alike check compared with nothing, and `skill_search` listed nothing,
against the real indexer.** The first round's S5 made `skill_add` ask before installing an id close to
a verified skill's, reading the list of `GET /api/skills`. The CLI parsed each listing with its own
schema, which wanted `votes` as a number and `summary` and `machine` never null; the indexer sends
`votes` as an object (`count`, `averageRating`, ...), and `summary: null`, `machine: null` when they
are missing. Every real listing failed and was dropped (silently, by design for I4), so the
look-alike check found no neighbour and installed the squat without a word, though the site's skill
page tells the reader "our tool asks you to confirm"; `skill_search` returned an empty list. The CLI's
tests served a hand-made listing in the old shape, so nothing failed. *Test*: `skills.test.ts`, "L1
(round 2)", serving `packages/cli/test/fixtures/api-skills.json`, which
`services/api/test/redteam2StoreShape.test.ts` checks against the API's own `SkillsResponseSchema`
(before the fix: `videocut` installed with no dialog). *Fix* (`packages/cli/src/mcp/skills.ts`): the
listing schema takes the indexer's shape (still fixed fields only, I4); the look-alike check parses only
the id, the status and the creator of each listing, so a field it does not use can never again drop a
listing from the comparison; `skill_search` shows the indexer's average rating and vote count.
*Testnet*: yes, anyone could publish a look-alike id during judging (it still has to pass the verifier
to be installable), and nobody typing it was warned. *Demo*: `skill_search` would have shown an empty
store; the demo installs `video-cut` by its id.

**L2 (low): ASCII sequences that read as one letter were not look-alikes.** Skill ids are ASCII, but
`rn` reads as `m`, `vv` as `w`, `cl` as `d`, `0` as `o`, `1` as `l` in most fonts. Once repeated, they
are more than two edits apart: `rnemo-rnaker` (from `memo-maker`), `svvap-vvatch`, `vvord-c0unt`,
`rnail-surn` were not flagged. *Test*: `packages/sdk/test/redteam2LookAlike.test.ts` (before the fix:
`memo-maker ~ rnemo-rnaker: expected false to be true`). *Fix* (`lookAlike.ts`, `skeletonSkillId`): the
ids are also compared as they read (those five sequences folded), with the same two-edit limit; two ids
that read the same rank first, like two that differ only by their dashes. One rule, so the site's
warning changes with it. *Testnet*: yes (an id anyone can register). *Demo*: no.

**P1 (low): a squatter could relay the launcher's nonce to the real bridge on another port.** The
bridge gives its proof without the token (so a launcher can check the port before sending it), and the
proof was HMAC(token, nonce) only. If the bridge runs on another port than the one the launcher dials
(`SEALCELL_BRIDGE_PORT` set in one terminal only, or the measurement runner's own port), a process of
another account listening on the launcher's port forwards the nonce to the real bridge, returns its
proof, and then receives the local token and every prompt from `sealcell claude` (or the page request
of `sealcell leaks`). *Test*: `redteam2Token.test.ts`, "P1" (before the fix: `contactBridge` returned
`ok` and the headers with the token). *Fix* (`proof.ts`, `app.ts`, `client.ts`): the proof is
HMAC(token, `bridge-proof:127.0.0.1:<port>:<nonce>`), the bridge signing the port it listens on and the
launcher checking the port it dialled; a relayed proof names the wrong port. *Testnet*: no (another
account on the user's machine). *Demo*: no.

**P2 (low): the proof was checked once, at launch.** If the bridge stops while the coding assistant
runs (a crash, Ctrl-C, a restart), another account waiting for the port binds it, and the assistant's
next request (the whole conversation, with the local token) goes to it. *Test*:
`redteam2Token.test.ts`, the three "P2" tests (before the fix: the assistant kept sending to the
squatter until it ended on its own, exit 0). *Fix* (`commands/claude.ts`, `bridge/client.ts`): while the
assistant runs, the launcher checks the proof again every second (`BRIDGE_WATCH_EVERY_MS`), with a 5 s
timeout (a squatter that accepts the check and never answers is not the bridge); when the port no
longer proves it is the bridge, or is down, the assistant is stopped (SIGTERM) with a line saying why
and how to continue. *Testnet*: no. *Demo*: no.

### What remains

- **A window of one check** (P2): between the bridge's stop and the next check (1 s at most), a
  request may still reach a squatter that binds at once. Over TCP the coding assistant cannot check who
  holds the port. Exact fix: none for these clients over TCP; a Unix socket in the 0700 config folder
  would close it, for clients that can use one.
- **OpenCode and the measurement runner have no watch** (first round, "What remains", for OpenCode):
  OpenCode reads the token by reference and dials the port with no proof at all; the measurement
  runner checks the proof once, then spawns the assistant itself. Exact fix: a `sealcell opencode`
  launcher with the same check and watch, and the runner using `runClaude`'s watch.
- **The proof is an oracle**: any local process may get the bridge's proof for a nonce of its choice.
  Since P1 it names the port, so it proves only what it should: that the bridge holds that port.
- **Combosquatting** (`video-cut-pro`, `official-video-cut`) is not a look-alike by design, and a
  warning cannot stop a person who confirms (first round). The check compares with verified skills
  only, and an install goes on, saying so, when the store does not answer.
- **`frame-ancestors` needs the header**: a host that serves the built site without the Caddy block
  applies the meta fallback, which cannot forbid framing (first round, S3).

**Closed after the report:** *the token file's mode was set at creation only.* `readBridgeToken`
(`packages/cli/src/wallets.ts`), through which the bridge (`up`), the launcher (`claude`), `leaks` and
the measurement runner read it, now opens it without following a link and refuses
(`BridgeTokenFileError`, with the reason and the fix) a symbolic link, anything but a plain file, a
file of another account, and a file the group or others can read or change. Such a file is refused,
not repaired: its token may already be known (the message says to delete it and run `init` again, or
`chmod 600` when the person is sure). The bridge does not start, the launcher starts nothing, `leaks`
says why and still prints its counts. The wallets keep their first-round behaviour (rewritten 0600 at
their next write). *Test*: `packages/cli/test/bridgeTokenFile.test.ts` (before the fix: every such file
was read and its token used).

Also seen, outside this goal (not a security finding): the indexer's listing has no machine URL
(`SkillMachineSchema`), so `skill_run` reaches a skill machine only through `skillMachines` in
`config.json`; sent to the lead.

## Goal 6: time limits, lanes and the faucet in parallel

**The code attacked.** The time limits of a paid call and its payment's window (PR 67): the kit's
`#serveSealed`, `#workAndCharge` and `#run` (`enclave/kit/src/machine.ts`: the window read from the
payer's transfer by `paymentValidUntil` in `x402.ts`, the 15 s settlement margin, the caller gone, the
retry waiters of PR 74), the skill gate's time budget (`enclave/skill-base/src/budget.ts`, `gate.ts`
`#handle`: the queue's check, `raceAbort`, the plan budget), the plan purchase that finishes in the
background (`plan.ts`: `PlanPurchaseError.settling`, `PAID_CALL_TIMEOUT_MS`), the gateway's billed
time-outs (`enclave/gateway/src/upstream.ts`). The load fixes (PR 68): the faucet's reservation, its
eight transfers in flight and its give-back (`services/faucet/src/app.ts`, `transfer.ts`), the fleet
host's turn and order lanes, the Sentinel's held journal (`enclave/fleet-host/src/host/fleetHost.ts`
`tick`, `sentinelTurn`), the bridge's hang-up and its credit units given back
(`packages/cli/src/bridge/gateway.ts`). The attacks are tests in
`enclave/skill-base/test/redteam2Window.test.ts` (a real skill machine and supervisor, payers' signed
Hedera transfers with chosen valid starts), `enclave/kit/test/redteam2Window.test.ts` and
`services/faucet/test/redteam2Faucet.test.ts`; the held ones on the faucet and the fleet host are
covered by the existing tests named below.

### What held

| # | Attack | Stopped by |
|---|---|---|
| 1 | Many asks at once from one client, address or device, to get two grants while the first transfer is in flight | `services/faucet/src/app.ts:145`: checks and reservation under one lock, before any transfer (test "three fast requests give one grant") |
| 2 | Race the daily cap (grants, USDC) with transfers in parallel | `app.ts:165`: each grant counted before it is sent; at most 8 in flight (`app.ts:74`); test "never passes the cap" |
| 3 | Race the per-network cap (one /24, one /48) the same way | `app.ts:158`, same lock |
| 4 | Make a failed transfer's give-back erase another grant's reservation (same key, same network, same day) | `app.ts:192`, `:195`: only entries equal to its own reservation time, one network entry (test "gives back only its own reservation") |
| 5 | A give-back after 00:00 UTC, to free a place in the new day | the reservation keeps its own day (`day`), the give-back decrements that day |
| 6 | An unknown outcome (a time-out after the node took it), to ask again | kept, written as `pending` under its transaction id (`app.ts`, unknown branch) |
| 7 | A crash between the reservation and the transfer | the reservation is on disk (`saveLimits`) before the transfer starts |
| 8 | Take a freed sending slot ahead of the grants already waiting | `app.ts:88`: a slot goes straight to the next waiter |
| 9 | Get charged for a call cut at the payment's window or at the request limit | `machine.ts:1074` (`#run`): a cut is inner `504`; an answer of 400 or more releases the payment, nothing settled |
| 10 | A payment already at the end of its window | `machine.ts:948`: `402` with the requirements before any work |
| 11 | A caller that hung up at its own time-out is charged anyway | `machine.ts:1022`: nothing settled nor consumed, counted against the payer (first round U1) |
| 12 | Copies of a paid call's bytes as waiters, to hold slots | one waiter per message, the next copy `409` (`machine.ts:791`); the waiter gives its slot back while it waits (`:800`) and leaves on hang-up (`:798`, goal 2's W1) |
| 13 | Many waiters at once to block other calls | a waiter needs a call of the same bytes in flight, and calls in flight are bounded per payer (one x402 payment, `maxInFlightPerPayer`) and by the sealed slots |
| 14 | A queued skill call started with too little time left, then cut | `enclave/skill-base/src/gate.ts:321`: inner `503 busy` before any work, not charged |
| 15 | The worker's late result, after the kit's cut, charged | `gate.ts:341` (`raceAbort`): the route answers at the cut; the kit answers `504` |
| 16 | Make the gate's plan budget cut a signed plan, so the gateway counts our machine as a payer that hung up | `plan.ts:375`: the paid request is never aborted by the budget; its own limit (`plan.ts:37`, 150 s) passes the gateway's 90 s plus its 30 s settlement |
| 17 | Make the background plan charge twice, or past the day's cap | the paid request is sent once (`#paidCall`); the late settlement only writes its cost line (`gate.ts:415`); the cap is reserved before signing (`plan.ts:350`) and a spent budget signs nothing (`plan.ts:349`) |
| 18 | A near-expired payment on the gateway: the provider bills a call cut at once, for free | `enclave/gateway/src/upstream.ts:117`: a cut upstream call is `billed`, so it counts against the payer (first round HP3) |
| 19 | Fill the fleet host's turn lanes so a guardian's pause waits | `enclave/fleet-host/src/host/fleetHost.ts:1569`: a Sentinel takes no lane |
| 20 | Fill the order lanes so a stop or a pause is acknowledged late | 16 order lanes and 8 turn lanes (`fleetHost.ts:234`, `:236`) for 5 agent slots (`env.ts:32`; the demo's allowlist); the stop and the pause themselves are the owner's calls on the vault (I8) |
| 21 | Make a pass run one agent's turn twice, or read its orders twice at once | `fleetHost.ts:1551`, `:1562`: the flags are claimed before any await; one agent's read and turn never overlap (`exclusive`) |
| 22 | Delay the Sentinel's first pause behind its own journal lines | `fleetHost.ts:1494`: the lines are held while the pauses are sent |
| 23 | A local client's hang-up through the bridge charged, or its credit units lost | the client's signal cuts the sealed call (the gateway's caller-gone rule) and the units come back (`packages/cli/src/bridge/gateway.ts:487`) |
| 24 | Cut the fleet host's or the data seller's paid AI call with a budget, so the gateway counts them unpaid | neither passes a signal to its paid request (`gatewayAi.ts` `fetchPaying`, `data-seller` `summary.ts` waits for it on the side) |

### What was found and fixed

**G1 (medium): a call paid per call started work that its payment's window could not cover, and its
worker ran on for nothing.** The kit stops a paid call 15 s before its payment's window ends (inner
`504`, nothing charged), and the skill gate checked that the time left covers the skill's worst case
only for a call that had waited in the queue: "a call that did not wait starts with all it was given"
(PR 67, a known gap). But the kit's cut does not stop the gate's worker, which runs on to its own end
while it holds the machine's one worker, and a cut at the window counted nothing against the payer.
A payer picks its transfer's valid start: one signed 104 s in the past leaves 1 s of window, so its
call starts the worker, is cut at once, pays nothing and counts nothing, and the next one can follow
at once (its x402 slot is free as soon as the `504` goes out). On video-cut (worst case 232 s; a window
leaves at most 165 s of work, 97 s with the Hedera SDK's defaults), any payment per call starts work that may be cut, with a plan bought for it.
Honest callers meanwhile get `503 busy`. *Test*: `enclave/skill-base/test/redteam2Window.test.ts`
(before the fix: the worker counted 2 runs for 1 paid call; on a skill whose worst case passes the
window, a fresh payment per call was served `200`). *Fix* (`enclave/skill-base/src/gate.ts`, `#handle`):
a call paid per call in x402 starts only while the time the kit gives it covers the skill's worst
case, whether it waited or not; otherwise inner `402` (`payment-window`) before any work and any
queue, nothing charged, naming `POST /v1/credits`. A call paid by a prepaid credit has the skill's
whole request limit and is checked only after a wait, as before. Two older tests that wrote the gap
down now expect the refusal (`hardpay.test.ts`, `timeBudget.test.ts`). `skill_run` already buys a
credit from every machine that sells one, and the demo's button calls `trapped-demo` (worst case
57 s, a fresh window leaves 95 s): neither changes. *Testnet*: yes (anyone, any skill machine, during
judging). *Demo*: yes if attacked (video-cut and the trapped-demo button would answer busy).

**G2 (medium): a transfer that failed at consensus gave the asker's whole place back, though the faucet
had paid its fee.** The faucet reserves a grant under its limits, sends it, and gives the reservation
back when nothing was sent. A receipt that names a failure was classified "nothing sent", so the
client, the address, the device, the network and the day's count all came back. But a transaction
that reached consensus is charged to its payer, the faucet. An existing account that refuses the USDC
(no free token association slot, or the receiver's signature required) makes every grant fail at
consensus: its owner could ask again and again, at eight transfers in flight, each fee paid by the
faucet and none counted, until the faucet's HBAR runs out, while honest grants wait for those eight
lanes. *Test*: `services/faucet/test/redteam2Faucet.test.ts` (before the fix: five asks, five
transfers). *Fix* (`services/faucet/src/transfer.ts`, `app.ts`): `transferErrorOfReceipt` classifies a
failed receipt. The faucet's own lack of funds (`INSUFFICIENT_*_BALANCE`) is still "nothing sent",
and everything is given back. Any other failure is the receiving account's (`"failed"`): nothing was
given, so the day's count comes back, but the client, address, device and network keep their place
for 24 h. The answer says why and points to the Hedera and Circle faucets. *Testnet*: yes (an account
anyone can make). *Demo*: yes if attacked (`init`'s demo credit would run dry).

**G3 (low): a payment whose valid start is in the future gave the work the whole request limit.** The
kit reads the payment's window as the transfer's valid start plus its duration, both chosen by the
payer. A valid start two minutes ahead gives a window that ends four minutes from now, so the work
got the machine's whole request limit (and G1's check passed on video-cut), for a transfer no Hedera
node accepts now (a valid start after the consensus time, or more than 180 s of validity). The
settlement then fails after the work: free work, counted only against the payer's unpaid allowance (5
a day per payer). *Test*: `enclave/kit/test/redteam2Window.test.ts` (before the fix: `200`, the work
done). *Fix* (`enclave/kit/src/machine.ts`): a payment still valid more than
`X402_MAX_PAYMENT_WINDOW_MS` (180 s, Hedera's longest validity, plus 5 s of clock difference) from now
gets `402` with the requirements before any work. The longest valid payment (180 s, started a few
seconds ago) is still served (test). One fixture of the first round's R1 test used a valid start a week
ahead; it now uses one just past. *Testnet*: yes. *Demo*: no.

### What remains

- **A valid start a little in the future still passes** (a window under 185 s from now): Hedera then
  refuses the settlement and the payer is counted as leaving work unpaid, as before (5 a day per
  payer). Exact fix: read the valid start too and refuse one later than now plus a small skew.
- **G2 keeps an honest asker out for 24 h** when its own account refuses the USDC (it is told why and
  where else to get test USDC). A failure for the faucet's own lack of funds still gives everything
  back, so an empty faucet costs a fee per ask: the team watches its balance (`/health`).
- **The order lanes are shared, not split per owner.** With the default 5 agent slots they cannot be
  filled. If `MAX_AGENTS` is raised past 16 without the allowlist, owners with their own keys could fill
  them with slow order reads (for example many `test-vault` orders, one transaction each) and delay
  other agents' acknowledgements (not the stop itself, which is on chain). Exact fix: one order lane
  share per owner.
- **A caller that hangs up does not stop its call's work** (the kit does not pass the caller's hang-up
  to the route: a retry of the same bytes may still come and wait for the answer). A credit call whose
  caller hangs up runs to its end or its deadline, counted against the payer as unpaid work, and is not
  charged.

**Closed after the report:**

- *The kit did not race a route against its deadline* (`enclave/kit/src/machine.ts`, `#run`). At the
  deadline the route's signal aborts and the route has `ROUTE_ABORT_GRACE_MS` (2 s) to answer for
  itself (the gateway's billed `504`, HP3, is kept); then the kit answers `504` and drops the route's
  late result. An answer under 400 that comes after the deadline is never charged: no settlement, no
  receipt, no revenue line. *Test*: `enclave/kit/test/routeDeadline.test.ts` (before the fix: the late
  `200` was settled, and the kit waited for the route as long as it took). A late answer under 400 that
  is dropped still did its work (the gateway's provider was paid, with its receipt audit in step): it
  is a billed error, counted against the payer's daily allowance as a cut upstream call (remains 2), and
  the route's `unsettled` hook is called with `too-late` (a skill gives back its plan reserve), as for
  any answer under 400 that was not charged (review of `fix/harden-3`, finding 1).
- *A cut call's worker was not stopped* (`enclave/skill-base`). When the call's signal aborts (its
  deadline, or its payment's window), the gate writes `/in/.skill-base/cancel.json` (`{ v: 1, id }`)
  for the run in progress (`src/worker.ts`, `FileWorker.run(mode, signal)`, passed by both drivers);
  the supervisor reads it at each poll while the command runs, kills its process group, cleans up as
  after any run, and reports it `cancelled` (`worker/supervisor.ts`); the slot is freed for the next
  call. *Test*: `enclave/skill-base/test/cancelWorker.test.ts` (before the fix: the worker's process
  still ran seconds after the cut, until its own 20 s limit, and the next payer's call was refused
  busy).

## The review of the round

A reviewer re-ran every test of the round on the merged branch (root `pnpm typecheck` and `pnpm test`,
all packages green), then reverted each goal's fix alone in a throwaway copy and ran its tests: all
20 findings' tests fail without their fix. It read each fix for its cause and tried variants of it
(the credit cap by payer and by unspent credit, the caller-gone check of `paidClear`, the waiter's
abort listener with a new waiter after one left, the replay cap under parallel copies, `skill_run`'s
unpaid resend, the cross-ledger audit against a fake line from another machine, the per-owner launch
window, the port-bound proof and its watch, the look-alike skeleton, G1's wiring and the demo's
budget, G3's bound, G2's classification), and checked that no first-round fix or invariant is weaker:
the older tests changed by this round now expect the stricter behaviour. It found three problems:

**V1 (low): our machines passed on more taint than their payers ever received.** T5's fix made our
machines pass the faucet's taint on, and a payment to one did not reduce its payer's taint, so the
payer passed its whole taint again with every payment. One faucet grant of 1 USDC, then 100 payments of
1 USDC to a skill with the payer's own money, put 100 USDC of taint on the machine, which then marked
its 85 USDC split to the skill's creator as faucet money. This errs on the safe side of I12 (the
external figure only goes down), but it let anyone with one grant mark an honest outside creator's
later payments to our agents as "funded by us", far beyond the faucet's money. *Test*:
`services/api/test/redteam2Revenue.test.ts`, "review: what an account passes to our machines is at
most the taint it received" (before the fix: 100 USDC on the machine, 85 on the creator). *Fix*
(`faucetFollow.ts`): what one account passes to our machines, over all its payments, is at most the
taint it ever received; its own taint is still not reduced by paying our machines (counted twice,
never external). *Testnet*: anyone with one grant who pays a skill whose creator also pays our agents.
*Demo*: no.

**V2 (low): an account read again from an earlier receipt lost the transfers already read.** T6's fix
replaced the account's stream by a new, empty one, read from the earlier receipt at 2 pages a refresh;
a mirror node error during that read left it empty until the next refresh. Meanwhile the taint the
account had already passed on disappeared, and its recipients' payments counted as external: the
published figure went up for a while. *Test*: `redteam2Revenue.test.ts`, "review: an account read
again from an earlier receipt keeps the taint it already passed on while the gap is read" (before the
fix: the recipient's line turned external when the re-read failed), and "a bounded re-read stops at
its bound". *Fix* (`indexer.ts`, `followGrants`; `chain.ts`, `OutgoingTransfers`): the stream and its
transfers stay; only the gap between the new first receipt and where the stream started is read, by a
stream bounded to that gap (it stops at its bound whatever the mirror node's next link keeps of the
filter), whose transfers count as soon as they are read and join the stream's once the gap is read
in full. *Testnet*: after a mirror node error, or with more than 40 reads per refresh. *Demo*: no.

**A gap in this report.** Goal 1's "What remains" did not say that C1's fix raised the number of
accounts needed to fill the machine's credit cap, not its cost. It does now (the first item there).

## How to check this report

The tests run offline and need no key: after `pnpm install`, run `pnpm typecheck` and `pnpm test` at
the root, or one package's tests (`pnpm --filter @am/api test`, for example). The round's own tests are the
files named `redteam2*` and the tests named in the table above; each one's comment says what it did on
the code before the fix. The contract tests (`contracts/test/RedTeam2Floor.t.sol`) run with
`(cd contracts && forge soldeer install && forge test)`, as in the README.
