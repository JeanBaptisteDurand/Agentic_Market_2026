# Chaos rehearsal: the infrastructure fails on purpose (4/12/2026, lane `chaos`)

On judging days our public pieces depend on infrastructure we do not control: the JSON-RPC relay (Hashio) has
outages and rate limits, the mirror node lags or answers errors, a facilitator can be down, the model provider
can fail. Every rehearsal so far ([`rehearsal.md`](rehearsal.md)) ran on a healthy local network. This one breaks
it on purpose, one fault at a time, on the same local Hedera network and with the product's real code, and checks
three things for each fault: **what the user is told**, **whether money moved wrongly** (a charge without
delivery, a double charge, revenue without a settlement), and **whether every piece came back by itself**, and
how long it took. Journal: [`ai/journal/2026-12-04-chaos.md`](ai/journal/2026-12-04-chaos.md).

**Result.** Two money bugs found and fixed, each with a test that fails on the code before the fix:

- **C1, a charge without delivery** (kit, every machine): a facilitator that settles the payer's transfer and then
  loses its answer (a hosted facilitator timing out after it submitted) made the machine answer 402 *"settlement
  failed, nothing was charged"*. On the local network: the client paid 0.01 USDC, the skill machine received it, no
  answer, no receipt, no revenue line. Now the machine looks up the payer's own transaction on the mirror node
  before answering: the same fault ends with the answer, its receipt and one revenue line, charged once.
- **C2, a trade reported as not sent** (fleet host): while the mirror node's importer was paused, an agent's swap
  went through on the consensus node, its receipt could not be read, and the journal said *"The swap could not be
  sent"*. Now the journal says it was sent and may have gone through, and that it is not sent again.

Everything else degraded safely and recovered without a restart: no payer paid twice, none paid for nothing
(after C1), no revenue counted without its settlement (the settlement audit refused no line and left none pending
in any run), agents skipped their turns rather than act in doubt. The five faults ran; the numbers below are the
final runs on this branch (§ 7).

## 1. How it runs

```sh
ops/rehearsal/local-node.sh start
node ops/rehearsal/src/run.ts setup                         # a fresh network's contracts and stand-ins
node ops/rehearsal/src/run.ts chaos provider facilitator    # or relay, mirror, consensus (nothing: all five)
ops/rehearsal/local-node.sh stop                            # always
```

`run.ts chaos` (`ops/rehearsal/src/chaos.ts`) boots, with the other flows' own code: the gateway (its provider
stand-in), the bridge (`sealcell up`) on the client's init wallet, the template skill machine paid in x402, the
fleet host with the gateway, a Smart DCA+ agent **with AI** that buys every 2 minutes (every minute is over the
20 USDC AI cap for a day) and a Sentinel on its vault, the indexer (`services/api`, its settlement audit) and the
faucet (`services/faucet`, in process). Then it runs the faults it is given, and records every step in
`ops/rehearsal/out/results.json`.

**One fresh network per group of faults.** On this machine (Docker's 8 GB shared with 29 containers of other
projects) the consensus node's Java process was OOM-killed (exit 137, `OOMKilled=true`) about 22 minutes into a
run that did all five faults in a row: everything after it failed for that reason alone (the container stays "Up"
with no node inside). The final runs (§ 7) therefore start a new network for each group: provider and facilitator
together, then mirror, consensus, relay, each after `local-node.sh stop`, `start` and `run.ts setup`; no group
saw the node killed (checked after each: `OOMKilled=false`, no "Killed" in its log).

**The fault helpers** (`ops/rehearsal/src/faults.ts`, tests `ops/rehearsal/test/chaos.test.ts`):

- Containers are paused, unpaused or restarted only when every check holds, read again from Docker right before
  each action: the compose project of the tool (`hedera-local`), **started from this checkout's install of the
  tool** (`com.docker.compose.project.working_dir`), a fault target by its compose service (`relay`; `rest`,
  `rest-java`, `web3`; `importer`; `network-node`: never a database), and the very container id listed at the
  start of the run. Another checkout's network, another project's container with the same name, a container
  created since: refused. Every container the run paused is unpaused in a `finally`, and again at the end.
  The machine's 29 other containers were running before and after every run.
- The facilitator (in process, `@x402/hedera` 2.33.0's own code) sits behind a switch: `down` (every call fails
  as a network error), `settle-down` (verify works, settle fails before submitting), `settle-lost` (the real
  settlement is submitted and lands on Hedera, then its answer is lost: what a hosted facilitator that times out
  after submitting does).
- The provider stand-in (`mockProvider.ts`) has a `failure`: `5xx`, `slow` (an answer after N ms), `hang` (read,
  never answered). Its attestation stays good, so the gateway's provider check (I2) is not what refuses.
- Recovery times come from `waitUntil`: a probe asked every 1 to 10 s from the end of the fault until it holds.

Seams of this run (not product changes): the kit's cool-down after a payer's billed errors is 60 s here
(`billedErrorCoolDownMs`; shipped: 5 minutes), so the run sees the payer served again; the bridge's clock is moved
11 minutes forward during the mirror outage so that its 10-minute re-verification of the gateway falls inside it.

## 2. The model provider failing (§ 5 of the brief)

| Case | What the user sees | Money | Recovery |
|---|---|---|---|
| 5a. every completion answers 500 (12 calls through the bridge, a credit pack in hand) | 10 × `502: upstream unavailable` (the provider's message, inside the seal), then `429: this payer's calls ended in 10 errors after the machine's work was billed (a provider time-out or failure): try again in a few minutes; nothing was charged` | no credit unit taken, no settlement, no receipt, no revenue line (credits 9 → 9, receipts 1 → 1, the gateway's revenue lines unchanged); the client's billed errors: 10; the gateway's daily budget took each failed call's estimate (126 → 101 437 µ$ of 20 000 000) | the provider back: the next call served at once once the cool-down was over (60 s here, 5 min shipped) |
| 5a. the AI agent's turns meanwhile | journal: *"Skip this turn (No AI decision this turn (the gateway answered 502 inside the seal); nothing done in doubt.)"* | no decision paid (its x402 payment verified, never settled), no swap | swaps again on a bought decision 90 s after the provider came back (its next turn) |
| 5b. answers after 20 s (under the gateway's 90 s) | `200` in 20.0 s | one credit unit, one receipt, no new payment | — |
| 5c. never answers | `504: the model took too long` after 90.1 s (the gateway's limit) | nothing charged (credits and receipts unchanged); counted as a billed error; its estimate on the budget (+10 132 µ$) | next call served at once |
| 5d. a skill's plan purchase (skill base `PlanBuyer`, as video-cut buys its plan) while the provider answers 500 | `PlanPurchaseError bad-answer: the gateway's inner status is 502 (not charged)`: the gate renders its fallback plan (`gate.ts`, `#buyPlan`) | the buyer's USDC unchanged, none of its payments settled | the same buyer buys a plan at once when the provider is back |

**Finding (harness, fixed):** the first run asked for a 60 s cool-down and the payer stayed refused for 5 minutes:
`bootMachine` (`ops/rehearsal/src/machines.ts`) dropped `billedErrorCoolDownMs` from the config it passes to the
kit. The product's rule worked as shipped (5 minutes, `retry-after` given).

## 3. The facilitator down (§ 4 of the brief)

A paid call of the template skill (0.01 USDC) through the CLI's payer (I16, I11), the facilitator in each state:

| Facilitator | What the client is told | Money | Revenue line |
|---|---|---|---|
| `down` (verify and settle) | outer `503 {"error":"payments are unavailable right now"}` before any payment: nothing signed | none | none |
| `settle-down` (fails before submitting) | the work is done, then 402 (`PaymentRefusedError: the machine refused the payment (402 after paying)`; the 402 says *settlement failed, nothing was charged*) | none: true | none |
| `settle-lost`, **the code before C1's fix** | the same 402 *"nothing was charged"* | **client −0.01 USDC, skill machine +0.01**: paid, no answer, no receipt | **none**: the machine's revenue has no line for money it holds |
| `settle-lost`, **with C1's fix** | **served**, with its receipt | client −0.01, once | one |
| back `up` | the next paid call is served in 0.4 s (no restart: the kit rotates and re-initialises its facilitator) | — | — |

The AI agent's decisions are paid in x402 through the same facilitator: in the run whose agent turn fell inside a
facilitator fault, the turn was skipped (*"No AI decision this turn (the machine refused the payment (402 after
paying)); nothing done in doubt."*), never charged. In the final run the `settle-lost` case **without** the look-up
is the run's one failed step, on purpose: it is C1 itself, on the code before the fix.

### C1: a lost facilitator answer is checked on the mirror node

An x402 payment on Hedera is a transfer **the payer signed**, with its own transaction id; the facilitator only
co-signs and submits it. `PaymentGate.settle` (`enclave/kit/src/x402.ts`) answered every facilitator error with
402 *"settlement failed, nothing was charged"*, and every `success: false` the same way, including
`transaction_failed` (`@x402/hedera`'s own facilitator: `execute` went through, `getReceipt` did not) and
`settlement_pending` ("broadcast but its receipt could not be obtained"). The money may have moved.

The fix: when the facilitator's answer is lost or unclear (a thrown error, or `transaction_failed`,
`settlement_pending`, `unexpected_settle_error`, `settlement_failed`, or a failure that names a transaction), the
machine looks up the payer's transaction id (read from the signed transfer in the payment) on the mirror node
(`mirrorSettlementLookup`, `enclave/kit/src/settlementLookup.ts`): `SUCCESS`, the price credited to the machine's
account and debited from the payer, in Circle USDC, is a settlement, and the call is answered and charged once
(receipt, revenue line, the duplicate check on the transaction id). Not there: the 402 says nothing was charged, as
before. The mirror node not answering: the 402 names the transaction instead of claiming nothing was charged. A
refusal from verification (an invalid payload, the payer's balance) is final, with no look-up. The look-up stays
inside the settlement's own allowance (`FACILITATOR_TIMEOUT_MS`, 30 s): at most 12 s after the failure
(`SETTLEMENT_LOOKUP_MS`, the mirror node's lag), at least one look-up. Wired in the image's runtime
(`createMachineFromEnv`, a mirror client with a 4 s time-out) and in the rehearsal's machines. Tests:
`enclave/kit/test/settlementLookup.test.ts` (11; on the code before the fix, 3 fail: the landed transfer gets a
402, an unclear `transaction_failed` is not looked up, the unreadable case claims "nothing was charged").

**A settled payment presented again (review of this lane, finding 1).** The look-up as first written could not tell
this attempt's transfer from an earlier settlement of the same payment: a payment settled once and presented again
after the gate's 15-minute replay memory, or to a restarted machine (the memory is in the process), passes the
facilitator's `/verify` (signature and balance, not expiry), Hedera refuses its submission (`DUPLICATE_TRANSACTION`
or `TRANSACTION_EXPIRED`), the facilitator answers `transaction_failed`, and the mirror node shows the ORIGINAL
successful transfer under that transaction id: "landed", so one payment bought a credit pack every 15 minutes.
Now a transfer counts only when it reached consensus at or after the attempt's start (minus 5 s of clock allowance,
`CONSENSUS_CLOCK_ALLOWANCE_MS`); an earlier one is verdict `earlier` and the 402 says *"this payment was already
settled earlier: sign a new one"*. A payment whose validity window ended before the attempt is not looked up at
all, and `paidClear` (the gateway's credit pack, a skill credit) refuses an expired payment before any work, as a
sealed call already did. An unclear `success: false` with the mirror node silent now also names the transaction,
and does not count the payer as having left a call unpaid. Tests: `settlementLookup.test.ts` (16; on the code
before this fix, 4 fail: the restarted gate and the 16-minute replay are settled again, the credit pack is issued
again, the silent mirror node's 402 says "transaction_failed").

**Twins of a payment, another payer's transfer, a silent mirror node, a fast clock (review of the look-up, 4/12:
three skeptics).** Their proofs, each now a regression test in `enclave/kit/test/settlementTwins.test.ts` (14; on the
code before the fix, 12 fail; the other 2 guard what must not change):

- *One transfer, two or more answers.* A Hedera transaction id may carry a `nonce` (`/1`) or the `scheduled` flag
  (`?scheduled`). A payer signs twins of a payment that differ only there: each had its own replay key (the id
  written with its suffix), Hedera refuses each twin at precheck (`TRANSACTION_ID_FIELD_NOT_ALLOWED`), the
  facilitator answers the unclear `transaction_failed`, the look-up asks the mirror node for the id without its
  suffix, finds the original settled transfer and says `landed`, and the gate's memory of settled transactions (the
  raw id) saw no duplicate: with realistic timing each payment bought at least 2 answers, packs or credits. Now
  `check()` refuses a payment whose id carries a nonce other than 0 or the scheduled flag with a 402 before
  `/verify`; the replay key and the settled memory use the canonical id (`normalizeTransactionId`) for the payment,
  the facilitator's answer and the look-up; `judgeSettlement` accepts only a record with `nonce` 0 and `scheduled`
  false.
- *Another payer's transfer.* With a payer named by its EVM address, the look-up only checked that one account paid
  the price. Now the payer's `0.0.x` account (the `PayerIdentity` the machine resolved, passed to `settle`; else
  `GET /api/v1/accounts/<0x…>` on the mirror node) must be the one debited; unresolved, `failed`.
- *A 404, then silence.* The verdict is now the last ask's: a 404 then no answer until the deadline is `unknown`
  (the 402 names the transaction, the payer is not counted as unpaid), not `absent`.
- *A fast clock.* `notBefore` compares the machine's clock with Hedera's consensus time: a machine more than ≈ 5 s
  ahead judges an honest lost-answer settlement `earlier`. That refusal now counts the payer as having left a call
  unpaid only when this gate saw that transaction settle (its memory of settled transactions); the log line
  `x402.settle.replay` carries the record's consensus time and the attempt's start. A machine behind still widens the
  `landed` window for a replay after a restart (§ 8.6). When this gate did not see that transaction settle, the 402
  names the transaction and says it may have paid for a call that was not answered.

What it does not cover: a facilitator that keeps a payment and submits it **later** than the look-up (the transfer
stays valid ≈ 2 minutes). The 402 then said nothing was charged; the transfer appears on the mirror node with no
revenue line, and the settlement audit never counts it (no line names it). Rare with the public facilitators (they
submit once, at once); written as a request (§ 8).

## 4. The relay down (§ 1 of the brief)

`docker pause json-rpc-relay` while, at the same time: a paid skill call, a `fleet_launch`, the Sentinel's pause
(`fleet_test_sentinel`), and the AI agent's turns. The relay stayed paused 129 s (the window waits for the slowest
of the four, the Sentinel's tool, and 60 s at least).

| Piece | What the user sees | Money | Recovery |
|---|---|---|---|
| paid skill call | `RelayUnavailableError: no JSON-RPC relay answered: local relay (timeout after 60000 ms)` after 60 s: the payer's I16 check could not read the chain, **nothing signed** | none | the next call served 0.4 s after the unpause |
| `fleet_launch` | `{"ok":false,"error":{"code":"timeout","message":"Checking the fleet host: no JSON-RPC relay answered … (timeout after 8000 ms)"}}`: the first step (the host's admission) fails, nothing created, nothing signed (checked since the review: the owner's vaults on the factory, `vaultsOf`, 1 → 1) | none | — |
| the Sentinel's pause | `fleet_test_sentinel`: *"TEST reading sent; the Sentinel has not answered yet."* (the order goes on HCS, not through the relay) | — | by timing: the vault paused by the guardian as soon as the relay came back (0.0 to 3.1 s, the first runs), or (the two runs after the review) the Sentinel's turn could not read the other oracle and wrote *"All watched vaults look normal (An oracle could not be read; nothing paused on a failed read.)"*: it acts on no failed read, and the one-shot TEST reading is used up (§ 8.5) |
| the AI agent | no line during the outage (its reads failed; no decision, no swap); after: *"Refused by vault: vault paused"* (the Sentinel's pause; another run: *"Refused by host: the vault is paused"*), then decisions again | none | swaps again 90 s after the unpause (its next turn once the owner resumed the vault) |
| money over the window | the client paid exactly the answers it got: one (the recovery call, 0.01), one settlement, one revenue line, nothing during the outage (since the review the step counts delivered answers, not settlements) | | |

## 5. The mirror node down, then behind (§ 2 of the brief)

**2a. Its read side paused 150 s** (`rest`, `rest-java`, `web3`: the REST API and what the relay's `eth_call` runs on):

| Piece | What it answered | Money | Recovery |
|---|---|---|---|
| indexer (`/api/fleet`) | `200` from its last refresh (stale, not an error) | — | fresh at the next refresh |
| paid skill call | `RelayUnavailableError … (HTTP 500)`: I16 could not read the chain, nothing signed | none (checked since the review, before any recovery call: the client's USDC, its settlements and the machine's revenue lines unchanged) | served 0.4 s after the unpause |
| bridge (its 10-minute re-verification moved into the outage) | `502: sealcell bridge: the admission could not be read on Hedera (relays unreachable)`; status `refused (unreachable)`; nothing sent, nothing paid | none | verified again and serving 0.9 s after |
| faucet (`services/faucet`, in process, the treasury as funder) | `200` in 10.3 s: the grant (1 HBAR, 0.50 USDC) goes to the consensus node and succeeds; the person's `0.0.x` could not be read (`account: null`, after the mirror client's 10 s time-out); the served list records the grant (`sent`, by address and transaction), so I12 still never counts it as external revenue | the grant only, once | — |
| settlement audit | no line refused during the outage (a mirror node error leaves a verdict as it was) | | every line verified after |
| the AI agent | one line: *"The last turn failed (Reason withheld: it failed the host's text filter.)"* (the relay's error text holds an address the journal's filter withholds); no swap | none | swaps again 65 to 80 s after the unpause (its next turn) |

**2b. Its importer paused 200 s** (longer than the audit's 180 s grace): the REST API answers, up to 197 s behind.

- A paid skill call **was served** meanwhile (the facilitator checks and submits on the consensus node; the
  payer's key and balance were already on the mirror node), and paid once (checked since the review, after the
  catch-up: the client −0.01 USDC, one settlement, one revenue line). Its revenue line and its settlement reached the mirror
  node together when the importer resumed; the importer caught up in 6 to 8 s.
- The settlement audit: every revenue line verified after the catch-up, **none refused**, the lines written during
  the pause included (their settlement is imported before them: a line is written after its settlement).
- **C2:** the AI agent's swap went out during the pause; the relay accepted it (the consensus node executed it) and
  its receipt could not be read within 60 s: the journal said *"The last turn failed (The swap could not be sent:
  timed out waiting for the receipt)"*. Money moved as the vault allowed (the vault's own caps hold on chain); the
  owner was told the opposite. With the fix (final run): *"The last turn failed (The swap was sent, but its outcome
  could not be read yet (the chain's read side is behind or down): it may have gone through. It is not sent
  again.)"*; the agent swapped again 30 s after the importer resumed.

### C2: sent, outcome unknown, is not "could not be sent"

`createRelayEvm` (`enclave/fleet-host/src/adapters/hedera.ts`) now throws `EvmOutcomeUnknownError` (with the hash)
when any read after `eth_sendRawTransaction` fails, and also when `eth_sendRawTransaction` itself fails other than by
a JSON-RPC refusal (a time-out, a reset socket, every relay unreachable: the relay may have forwarded the transaction
before its answer was lost; the hash is computed locally, keccak256 of the signed bytes; review of this lane,
finding 5); only a JSON-RPC error from the relay (nonce too low, insufficient funds) is "could not be sent"; `runAction` (`fleetHost.ts`) journals *"The swap was sent, but
its outcome could not be read yet (the chain's read side is behind or down): it may have gone through. It is not
sent again."* and logs the hash (`action-outcome-unknown`); a failure before the relay accepted the transaction is
still "could not be sent". Seen live in the consensus run (§ 6). Tests: `enclave/fleet-host/test/outcomeUnknown.test.ts`
(4; on the code before the fix, 3 fail). The journal cannot carry the 64-hex hash: the host's text filter withholds
long hex strings (a key could hide there), so the hash is in the host's log.

## 6. The consensus node restarted (§ 3 of the brief)

`docker restart network-node` 0.3 s into a paid skill call (the command returns after 3.6 s; the node takes
transactions again 59 s later in the final run, 74 s in the run before):

- The call caught by the restart **was served** with its receipt (after 33 s; 78 s in the run before): the
  facilitator's transfer waited for the node (the payer's transfer stays valid ≈ 2 minutes), then settled once.
- The relay answered at once; a paid skill call was served 0.5 s after the node came back, nothing of ours
  restarted.
- Money: the client paid exactly for the two answers it got (−0.02 USDC), one revenue line each (the lines a machine
  writes while the node is down are queued and written once it is back: `MachineLedger` never drops a line, and a
  line written twice would be refused by the settlement audit, never counted twice).
- The AI agent swapped again 40 s after the node came back. In the run before, its turn fell inside the restart:
  journaled with C2's text (*"The swap was sent, but its outcome could not be read yet … It is not sent again."*),
  then a swap 132 s after the restart.

## 7. The final runs (this branch, fresh network per group)

One fresh local network per group (`local-node.sh stop`, `start`, `run.ts setup`, `run.ts chaos <group>`), 4/12/2026,
19:06 to 19:47 UTC, this branch with both fixes; the consensus node alive in every group (`OOMKilled=false`).

| Group | Steps (setup and world included) | Failed | The chaos steps | Settlement audit at the end | Requests that left the machine |
|---|---|---|---|---|---|
| provider, facilitator | 74 | 1, on purpose: C1 on the code before the fix (§ 3) | 29 | 10 verified, 0 pending, 0 refused | none |
| mirror | 74 | 0 | 29 | 9 verified, 0 pending, 0 refused | none |
| consensus | 62 | 0 | 17 | 4 verified, 0 pending, 0 refused | none |
| relay | 69 | 0 | 24 | 3 verified, 0 pending, 0 refused | none |

Recovery, every piece, after the fault ended (final runs): relay 0.3 s, a paid call 0.4 s, the Sentinel's pause
0.0 s; mirror REST 0.3 s, the bridge 0.9 s, a paid call 0.4 s, the indexer at once, the importer's catch-up 6 s; the
consensus node 59 s, then a paid call 0.5 s; the provider: the next call at once (after the billed-error cool-down
when the payer had reached it); the facilitator 0.4 s; the AI agent at its next turn every time (30 to 90 s, every
2 minutes). Nothing was restarted by hand.

The runs before these (same day, kept in the journal): a run of all five faults on one network, cut by the
consensus node's OOM kill at its 22nd minute (§ 1), which first showed C1 (client −0.01, machine +0.01, no
answer); a run per group that showed C2 and three harness faults (the cool-down not passed to the kit, balance
reads before the mirror node showed the last payment, the shared facilitator's settlements counted for the
client), each fixed in the harness before the final runs. The faucet row of § 5 comes from one more mirror run
(19:48 to 20:00 UTC, 0 failed; the final one called the faucet with a client-address hook of the wrong shape: a harness 500).

**After the review (4/12, 20:14 to 21:01 UTC).** The review found that several steps could not fail (the launch, the
Sentinel's order, the mirror node's paid calls) and that the relay's money step counted settlements instead of
answers; those steps now assert what this report states (`chaos.ts`). With the review's fixes (§ 3 and § 5), one fresh
network per group again, `OOMKilled=false` each time: mirror 0 failed; facilitator 1 failed, the same on-purpose
step (C1 without the look-up), and C1 with the look-up served and charged once; relay, twice: every new money and
launch step held, and the Sentinel's step failed both times, its turn having paused nothing on a failed oracle read
(the Sentinel's journal, recorded since). That step's condition was timing luck in the first runs; it now accepts
either safe outcome, a pause that reached the vault or the Sentinel's own words that it paused nothing on a failed
read (the condition holds on the recorded journal of the last run; the relay group was not run a third time).
The network is stopped, no `hedera-*` container or network left, the machine's 29 other containers running.

## 8. Requests and what stays open

1. **C1's late submission** (§ 3): a facilitator that submits a payment after the machine's look-up. Exact fix, if
   the team wants it: after a 402 that followed a lost facilitator answer, the kit keeps the payment's transaction id
   for its validity window (≈ 2 minutes) and looks it up once more at its end; a transfer that landed gets a
   `revenue` line marked `late` (the audit verifies it as any other) and the operator a log line, so the money is
   counted and can be refunded; the payer already got a 402.
2. **The agents' silent turns** (§ 4, § 5): when its reads fail, a turn writes nothing (relay down) or a withheld
   reason (mirror node down). The panel shows no line for one or two turns. A short fixed text for read failures
   (*"The chain could not be read this turn; nothing done."*) would tell the owner why (fleet host, `dcaTurn`).
3. **The bridge during a relay or mirror outage** says *relays unreachable* and that nothing was sent: right. Here
   one relay was configured; the CLI's default is the sdk's `PUBLIC_RELAYS` (Hashio, then the backups), so an
   outage of Hashio alone is covered on testnet, unless a judge's settings name one relay only. Worth one line in
   the runbook. A mirror node outage is not covered by more relays (they all read a mirror node).
4. **Docker memory for the rehearsals** (§ 1): a fresh network per group of faults, or more memory for Docker.
5. **The Sentinel's TEST reading is used up by a turn that cannot read** (§ 4, seen after the review): a
   `test-sentinel` order handled while an oracle or a vault cannot be read ends in "nothing paused on a failed
   read", and the reading is gone (`sentinelTurn` sets `record.pendingTest = null` before its reads). A real
   oracle disagreement is read again at the next turn, so only the demo's TEST is lost. Exact fix (fleet host,
   `sentinelTurn`): when the decision's reason is a failed read and `test !== null`, put the reading back
   (`record.pendingTest = test`) so the next turn uses it, and journal that it waits for the chain.
6. **A payment replayed to a restarted machine within 5 s of its first settlement** (§ 3, the clock allowance)
   would still be taken for this attempt's transfer (a machine whose clock is behind Hedera's widens that window),
   **but only for a gate re-created with the same `payTo`** (tests, the rehearsal's fixed keys): a real machine draws
   new random keys at every boot (`enclave/kit/src/keys.ts`), so after a restart it has a new account and a new
   `payTo`, and the old payment no longer matches its requirements at `check()`.
   The machine's replay memory is in its process: persisting the settled transaction ids for 15 minutes (the kit's
   state folder) would close it entirely, and would let an `earlier` refusal after a restart count against the payer
   again (since the review of 4/12 it counts only when the running gate saw the settlement). Measuring the clock skew
   at boot (the mirror node's latest consensus time against the machine's) would bound the allowance.
