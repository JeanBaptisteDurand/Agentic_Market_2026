# Load, abuse and soak: what we measured

On judging days, several judges and visitors may hit our public pieces at once. Before that, we
measured them under bursts, large and slow inputs, clients that hang up, a 30-minute soak and a
fleet of 50 agents. Eight problems were found; each now has a test that failed before its fix. The
tests are in [`ops/load/`](../ops/load/README.md) (`pnpm --filter @am/load load`); the regression
tests of the fixes run in the normal suite.

**What this is and is not.** Everything ran offline on one laptop, against the repository's own
stand-ins for Hedera (the fake mirror node of the indexer's tests, the enclave kit's mock
facilitator, mock TEE and mock Hedera, the fleet host's in-memory chain, a fake model provider). It
measures **our code** under load: limits, caps, memory, latency of our routes. It does not measure
Hedera, the Hashio relay, the public mirror node, Phala, RedPill or Caddy, nor the network between
them. Numbers are COMPUTED from these runs (December 4, 2026).

- **Machine:** Apple M5 (10 cores), 24 GB, macOS 26.2, Node 25.2.1 (the production images run Node 24.23.0, pinned by digest).
- **How:** each service is built as its `main.ts` builds it and served by the same Node HTTP server
  (`@hono/node-server`), on 127.0.0.1; the clients are `fetch` (undici, keep-alive) or raw sockets
  for the abuse cases. Behind our reverse proxy each client has its own address: the tests send a
  distinct `X-Forwarded-For` per client, as Caddy does.
- **Same process.** Except where said, clients and service share one Node process: latencies are
  those of one event loop serving both, an upper bound for the service alone; memory "after" is
  measured after a forced garbage collection and includes the clients.
- **Bursts last 60 s** (20 to 30 s for the secondary ones), 200 concurrent clients unless said.

## 1. Bursts: every cap and limit holds exactly

| Service, route | Clients | Requests (rate) | p50 / p95 / p99 | Answers | Cap or limit checked |
|---|---|---|---|---|---|
| Faucet `POST /` (200 ms transfers), 200 addresses | 200 | 609 280 (10 153/s) | 19 / 31 / 45 ms | 200 × 40, 429, 503 | **exactly 40 grants** (the daily cap), 40 lines in `served.jsonl` (I12) |
| Faucet `POST /`, one client, 200 connections, new wallet each time | 200 | 174 394 | 17 / 48 / 184 ms | 200 × 1, 429 | **1 grant** per client (I12) |
| Faucet `GET /served` | 100 | 200 645 | 9 / 13 / 18 ms | 200 | |
| Demo runner `POST /run` (2 s sealed runs) | 200 | 378 920 | 18 / 106 / 289 ms | 202 × 6, 409, 429 | **one run at a time, 6 an hour** |
| Demo runner, 120 runs an hour allowed, fast runs | 200 | 261 455 | 18 / 44 / 129 ms | 202 × 40, 409, 429, 503 | **2.00 USDC spent, never more** (40 × 0.05) |
| Demo runner `POST /left/run` | 200 | 114 121 | 18 / 130 / 220 ms | 200 × 6, 409, 429 | 6 a minute, one at a time |
| Fake attacker `POST /collect/<run>` | 200 | 864 751 | 13 / 18 / 22 ms | 200 × 240, 429 | **120 a minute** for all clients (two windows) |
| Fake attacker `GET /feed` | 200 | 357 854 | 10 / 15 / 17 ms | 200, 429 | 240 a minute per client |
| Fake attacker, 150 event streams from 30 clients | 150 | | | 100 open, 50 refused | 100 streams at most, 5 per client; **0 left open** after they hang up |
| Indexer API, 11 routes of the site and the panel | 200 | 835 451 (13 922/s) | 13 / 20 / 30 ms | 200 | answered from the snapshot |
| AI gateway, unpaid sealed calls | 200 | 208 792 | 56 / 68 / 79 ms | 402 | nothing forwarded to the model |
| AI gateway, paid calls from 200 payers, provider budget for 60 calls | 200 | 34 431 | 166 / 211 / 364 ms | 200 × 981, 503 | **provider budget never passed** (worst spent + held: 607 857 of 607 860 µ$); 981 payments settled = 981 answers with a receipt |
| Data seller `GET /v1/snapshot`, unpaid | 200 | 188 911 | 20 / 26 / 33 ms | 402 | **no chain read before a payment** |
| Data seller, 50 buyers paying at once (×4) | 50 | 200 | 53 / 75 / 75 ms | 200 | 200 sales = 200 settlements; 4 relay reads per sale (the stand-in chain answers at once, so the sales never overlapped; since polish6, buyers served at the same moment share one snapshot in flight: 50 at once = 4 reads, `enclave/data-seller/test/seller.test.ts`) |
| Skill gate `/run`, unpaid | 200 | 51 342 | 75 / 88 / 124 ms | 402 | nothing run |
| Skill gate `/run`, 100 paying clients | 100 | 25 255 | 76 / 90 / 101 ms | 200 × 90, 429 | **one job at a time**; 90 settled = 90 receipts; a 429 is never charged |
| Local bridge, 50 parallel requests of a coding agent | 50 | 170 763 | 5 / 10 / 18 ms | 200 × 60, 402 | **one pack bought at a time, 6 packs = 0.90 USDC under the 1 USDC daily cap** (I11) |

Every service still answered its health route during and after its burst; no 500 and no client
error anywhere. The discovery files (`services/well-known`) are static files written at deploy time
and served by Caddy: there is no process of ours to load.

## 2. Large and slow inputs, clients that hang up

| Case | Result |
|---|---|
| Gateway: 24 senders of 11.9 MB sealed bodies for 30 s, unpaid (the gateway in its own process) | pool of 12: 473 × 402, 638 × 503 "busy" (the large-call pool is full: refused **before the body is read**); gateway RSS 194 MB → peak 1 380 MB; heap back to 58 MB after. **Pool of 8 (polish6):** 349 × 402, 862 × 503; RSS 197 MB → peak **1 003 MB**; heap back to 58 MB |
| Gateway: 12 paid 11.9 MB calls held by the model | the 13th large call: 503 at the door; a small call is still served (200); gateway RSS **1.35 GB** while the 12 are held (heap 331 MB, buffers 643 MB); reruns after merging the red team (one payer per held call, its one-x402-at-once rule): 1.2 to 1.5 GB. **Pool of 8 (polish6):** the 9th: 503 at the door, a small call still served; RSS **1.00 GB** while the 8 are held (heap 241 MB, buffers 461 MB), 825 MB after; rerun after merging PR 70: **0.86 GB** while held (heap 275 MB) |
| Gateway: `content-length: 13000000` | **413 after 1 ms, 0 body bytes read** |
| Gateway: a chunked body past 12 MB | the gateway stops reading at the limit (12.6 MB) and answers 413; a client still pushing gets a reset |
| Gateway: 14 bodies of 2 MB trickled at 20 KB/s | 12 cut with **408 at 10.8 s** (the least pace: 10 s, then 256 KiB/s), 2 refused at once (pool full); meanwhile 5 640 small paid calls from 50 payers, all 200, p99 94 ms. Pool of 8 (polish6): 8 cut with 408 at 10.8 s, 6 refused at once; 4 817 small paid calls, all 200, p99 160 ms |
| Gateway: 1 000 slowloris connections (one header byte every 5 s) | `/health` p99 3.7 ms, a paid call still served; Node closed all 1 000 at **85 s** (its `headersTimeout` of 60 s, checked every 30 s; `LOAD_SLOWLORIS_WAIT=1`) |
| Gateway: 10 paid callers hang up while the model answers | **0 payments settled**, a credit call abandoned keeps its unit (10 → 10); the same 10 payers call again at once: all 200 (no slot or sealed session left held). Since 5/12 (PR #129), a credit pack's unit is spent on a hang-up: the pack was paid in advance, and the hang-up no longer counts as unpaid work (`docs/guarantees.md`) |
| Bridge: `content-length: 13000000` | **413 after 1 ms, 0 bytes read** |
| Bridge: 20 coding agents sending 11.9 MB histories at once, 20 s (bridge and gateway in one process) | 63 × 200, then 503 when the gateway's provider budget for the day (20 $) is spent: each call is held at 0.32 $ before it is forwarded, "nothing was charged"; p50 5.2 s, p99 6.3 s; peak RSS 1.9 GB for both. Before fix 6: also 4 × 502 (the leak counter's lock) and lost credit units |
| Bridge: 5 clients hang up while the gateway answers | **nothing charged**: no unit taken, no second pack needed for the 9 next calls (after the fix, § 5). Since the red team, the gateway refuses (429) a payer that left 5 served calls unpaid in a day: the rerun hangs up 4 times. Since 5/12 (PR #129), each hang-up spends its pack unit at the gateway and never counts as unpaid; the bridge counts the unit as left until the pack's next refusal corrects it |

## 3. Soak: the indexer for 30 minutes

The indexer followed the fake mirror node while a producer added, every second, 5 ledger lines and
one agent decision, and every 10 to 30 s a machine admitted, a skill published (with its status), a
visitor's new agent (vault, rules, orders topic, journal with a signed birth certificate) and a
faucet grant: four to ten times what the demo will write. It refreshed every 2 s (production: 8 s)
while 20 visitors read the routes (about 100 requests a second).

| Minute | Ledger lines | Decisions | Machines / skills / agents added | Agents served (demo) | Heap (MB, after GC) | RSS (MB) | CPU | Slowest refresh (ms) | Routes p50 / p99 / max (ms) |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 300 | 60 | 3 / 2 / 3 | 4 (1) | 36.6 | 178 | 5 % | 28 | 3.6 / 6.9 / 22 |
| 5 | 1 500 | 300 | 15 / 10 / 15 | 16 (1) | 41.5 | 243 | 6 % | 43 | 3.3 / 6.6 / 8 |
| 10 | 2 995 | 599 | 30 / 20 / 30 | 31 (1) | 45.5 | 232 | 9 % | 70 | 3.9 / 6.8 / 16 |
| 15 | 4 490 | 898 | 45 / 30 / 45 | 46 (1) | 49.8 | 271 | 11 % | 163 | 3.7 / 8.0 / 16 |
| 20 | 5 975 | 1 195 | 60 / 40 / 60 | 61 (1) | 54.1 | 269 | 13 % | 611 | 4.1 / 22.7 / 98 |
| 25 | 7 440 | 1 488 | 75 / 50 / 74 | 72 (1) | 58.1 | 263 | 13 % | 772 | 2.2 / 23.0 / 90 |
| 30 | 8 930 | 1 786 | 90 / 60 / 89 | 72 (1) | 62.5 | 459 | 11 % | 164 | 4.8 / 9.5 / 11 |

858 refreshes, none failed; the slowest took 1.3 s (under the 2 s interval); 171 094 route answers,
all 200; the worst minute's p99 was 65 ms. The demo agent `dca-1` was served at every minute. Past
64 vaults with an agent, a refresh reads 64 of them plus 8 in rotation (the 72 "agents served"): the
cap that bounds a refresh's work, by design; the team's and the demo owner's first (fix 5). CPU is
the whole test process (indexer, fake mirror node, producer and visitors).

**Nothing grows but the chain's history.** The indexer keeps each event once, decoded: the heap
grows by 2.2 KB per event (from the end of the first minute to the end) and is otherwise flat. Its maps (`logStreams`, `topicStreams`,
`accountCache`, `lastVault`, `lastAgent`…) are keyed by chain entities (contracts, topics, accounts,
vaults), never by clients; the API keeps nothing per client. Refreshes never failed.

## 4. The fleet host with 50 agents

49 Smart DCA+ agents and one Sentinel (the guardian of 16 of their vaults) in one host, on the fleet
host's in-memory Hedera and an AI decision double.

- **48 hours on the fake clock** (2 880 passes, one a minute): every agent turned **exactly 48
  times**, turns 1 to 48, none missed or doubled; the host's heap 67.6 → 70.9 MB with the world's
  2 938 journal lines in the same process (the test fails above +20 MB).
- **Real time, testnet-like latencies** (relay read 150 ms, mirror node read 100 ms, HCS message
  400 ms, transaction 1 s, AI decision 2.5 s), the host's 5-second pass as in production: all 49
  turns fall due at once; 2 s later the Sentinel gets a TEST reading and the last agent a stop order.

| | Before | After |
|---|---|---|
| The guardian's first pause after the TEST reading | 64.6 s | **5.3 s** |
| The host's stop of the last agent (its order acknowledged) | 55.9 s | 51.3 s (fix 3) → **6.1 s** (fix 7) |
| All 48 other turns done | 60.4 s | 48.5 s |

The stop itself is the owner's `kill()` on the vault, immediate on chain whatever the host does
(I8). The host's acknowledgement now comes at its next 5-second pass: every agent's orders are
read on each pass, even while its turn waits for a lane (the test fails above 15 s).

- **Chainlink history, cold:** the agents share one price history. With 9 agents turning at once
  on a cold cache (a host start), each walked the same uncached rounds: **421** `getRoundData`
  reads on the relay in one burst; one refresh in flight is now shared: **85** (fix 8).

## 5. Problems found and fixed

| # | Where | Problem (measured) | Fix | Test (fails before) |
|---|---|---|---|---|
| 1 | Faucet | Each request, a 429 or 503 included, waited for every grant queued before it: the transfer ran inside the limits' lock. 200 clients, 200 ms transfers: **p50 8.2 s**; with Hedera's few seconds per transfer, 40 grants queued = 2 to 3 minutes for the last visitor | Check and reserve under the lock, send outside it (8 transfers at once at most); a failed transfer gives back its own reservation only | `services/faucet/test/faucet.test.ts` "under a burst" (2 tests). After: **p50 19 ms**, still exactly 40 grants |
| 2 | Local bridge | A client that hung up mid-answer still paid: the bridge finished the sealed call, the gateway settled it, the credit unit was taken | The client's request signal goes into the sealed call; the gateway sees its caller gone and charges nothing (its existing rule); the bridge gives the unit back | `packages/cli/test/bridgeGateway.test.ts` "a client that hangs up…". Load: 5 hang-ups, 0 units taken. Changed on 5/12 (PR #129): a credit pack is paid in advance, so a hang-up now spends its unit at the gateway (the test says so) |
| 3 | Fleet host | Agents were stepped one after the other: with 49 turns due at once, the Sentinel (launched after the agents it watches) waited for all of them | Each agent's step runs on its own, 8 at once at most (`TURN_LANES`); a busy agent is skipped (no doubled turn); a Sentinel never waits for a lane | `enclave/fleet-host/test/manyAgents.test.ts` |
| 4 | Fleet host, Sentinel | It wrote its decision and one alert per vault before its first pause (16 HCS writes, seconds each), while spec F10 says pause, then write | The pauses go first; the decision, the alerts and the action lines are written right after, in the same journal order as before | `manyAgents.test.ts`. Pause after a TEST reading: 64.6 s → 11.9 s (fix 3) → **5.0 s** (fix 4) |
| 5 | Indexer | Past 64 vaults with an agent (anyone can register agents on our host over a week), the oldest were read only once every few refreshes: the demo agent `dca-1` dropped out of `/api/fleet` and its page answered 404 in between (seen in a first soak run, with 89 agents) | The team's and the demo owner's vaults are read first, then the others, newest first | `services/api/test/resilience.test.ts` "always reads the demo and team owners' vaults…" |
| 6 | Local bridge | Under 20 large calls at once, some requests failed with 502 "could not take the lock …/leaks.json.lock in 10000 ms" (the calls of one process raced for the leak counter's file lock). Worse, a call that failed there, after taking its credit units and before sending, never gave them back: paid units lost | The leak counter updates one at a time within the process, then takes the file lock; any failure before the request is sent (the proof's signature, sealing, the leak counter) gives the units back | `bridgeGateway.test.ts` "a call that fails before it is sent…"; load: 0 × 502 in two runs (4 before) |
| 7 | Fleet host | A queued agent's orders were read only when its lane came up: a stop order to the last of 49 agents due at once was acknowledged after 51.3 s | Orders are read on every pass for every agent (16 at once at most, `ORDER_LANES`), outside the turn lanes; one agent's orders and turn still never overlap, orders first | `manyAgents.test.ts` "reads a queued agent's orders while every lane is busy…"; load: **6.1 s** |
| 8 | Fleet host, price history | Agents in lanes refreshed the shared Chainlink history at once: on a cold cache, up to 8 × 48 relay reads in a burst (a Hashio rate limit there skips those turns) | One refresh in flight, shared by the agents asking meanwhile | `manyAgents.test.ts` "…share one cold Chainlink history refresh…": 421 → 85 reads |

## 6. The limits we chose, and why

- **Faucet:** 8 transfers at once (`MAX_PARALLEL_TRANSFERS`): enough that 40 grants leave in
  about 5 transfer times, few enough not to flood one account's transactions; the caps themselves
  did not change (40 grants and 20 USDC a day, one per client, device and address in 24 h). The
  red team's limit per network (3 grants per IPv4 /24 or IPv6 /48 in 24 h) is reserved and given
  back the same way; the burst gives each client its own /24 since. Rerun with it: exactly 40
  grants, p50 19 ms.
- **Fleet host:** 8 turns at once (`TURN_LANES`): the AI gateway serves 20 calls in flight
  per payer, the relays and the mirror node are shared public services; 8 keeps 49 due turns
  under a minute with the latencies above. Orders: 16 reads at once (`ORDER_LANES`), one mirror
  node read each, so 50 agents' orders are read in well under a pass. The Sentinel takes no lane.
- **Gateway: 8 large calls at once, 3 per payer** (since polish6; was 12 and 4). 12 held 12 MB
  calls took the gateway to 1.2 to 1.5 GB RSS, about 90 to 105 MB each, not the 60 MB (720 MB for
  12) the docs said; on a 2 GB tdx.small that also runs the kit and dstack, that left too little
  room. With 8: **0.86 to 1.00 GB** while held (two runs), peak 1.00 GB under 24 unpaid senders
  (rerun on 4/12, same laptop, `load/gateway.load.ts` 6/6; its bound is now 1.4 GB). One payer
  holds 3 of the 8 (less than half the pool). Still to measure in a real tdx.small (test S3).
- Everything else measured kept its limits: the demo runner (one at a time, 6 an hour, 2 USDC in
  all), the attacker page (20 and 120 collects a minute, 240 reads, 100 streams), the provider
  budget (held synchronously before forwarding), the bridge's caps (0.20 a call, 1 USDC a day).

## 7. Not covered

Hedera, Hashio and the public mirror node's own limits (their rate limits are not published to us);
Caddy in front of the VPS services; Phala's gateway in front of the machines; Node 24.23.0 in the images (we ran 25);
a real 2 GB VM (the gateway's memory was measured on the laptop); the skill machines' real workers
(`video-cut`'s ffmpeg): the load used a 50 ms echo worker.

## Reproduce

```sh
pnpm install
pnpm --filter @am/load load                                   # ≈ 50 minutes, 1 to 2 cores
LOAD_BURST_SECONDS=10 LOAD_SOAK_MINUTES=2 pnpm --filter @am/load load   # a quick pass
```

Each measure is also written as one JSON line to `LOAD_RESULTS` (default
`<tmp>/am-load-results.jsonl`).
