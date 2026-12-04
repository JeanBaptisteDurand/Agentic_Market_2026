# Brief of lane `load` (branch test/load-and-abuse)

## Folders you own
Load and soak tests (a new `ops/load/` package or each service's `test/`, opt-in with a setting such as `LOAD_TESTS=1` so the normal suite stays fast), fixes in the services you prove a problem in (each with a test), `docs/load.md` (create it: the report), and your journal `docs/ai/journal/2026-12-04-load.md`. Other agents may be running (a security red team across the system, a runbook rehearsal on a local Hedera network): merge main often, keep fixes small, never use more than half the machine's CPU for long (the others need it).

## Goal
On judging days, several judges and visitors may hit the public pieces at the same time: the site and the indexer (`services/api`), the "Try it" demo runner (`services/demo-runner`), the demo credit faucet (`services/faucet`), the fake attacker page (`services/attacker`), the discovery files (`services/well-known`), the data seller, the private AI gateway (`enclave/gateway`) and the skill machines' gate (`enclave/skill-base`), and on a user's machine the bridge (`packages/cli`, `sealcell up`). Nothing has been tested under concurrency or for hours. Do it offline, with the stand-ins the repository already has (no network, no key; the local Hedera network is NOT needed: use the services' own test doubles for the chain and the mirror node).

1. **Bursts**: for each public service, 50 to 200 concurrent clients for a minute (a small Node script, or `autocannon` pinned as a dev dependency of your package): p50, p95, p99, errors, memory before and after. Every rate limit and daily cap holds exactly under concurrency (no double spend of a faucet's daily cap, no demo budget overrun, the provider's daily budget `PROVIDER_DAILY_BUDGET_USD` never exceeded by racing calls, the attacker page's limits), and the service stays up and answers its health route.
2. **Large and slow inputs**: the 12 MB AI routes (bridge and gateway) with many large bodies at once (memory stays bounded; a 413 above the limit, sent before reading the whole body when the size is declared), slow clients (slowloris: headers or bodies trickled), clients that disconnect mid-answer (no leak, no stuck sealed session, no payment taken for an answer not delivered).
3. **Soak**: the indexer following a mirror-node double that keeps producing events (thousands of ledger lines, machines, skills, agents) for at least 30 minutes, at a speed several times what the demo will produce: memory, CPU, response time of the pages' API routes, nothing grows without bound (caches, maps keyed by client, logs kept in memory).
4. **The fleet host**: many agents in one host (the demo has a few; try 50), each on its schedule, with the AI decision double: no drift, no missed or doubled turn, bounded memory, the guardian and the stop still immediate under load.

For each problem: a test (opt-in if slow) that fails before the fix, the fix, the numbers before and after. Write `docs/load.md` for a judge: what was measured, on what machine, the numbers, the limits we chose and why.

Definition of done: the four parts done with numbers, problems fixed or listed under "Requests to the lead" with the exact fix, root typecheck and tests green (the normal suite unchanged in time), few grouped commits, worktree clean, no process left running.

## Security focus (for the review)
No cap, budget or limit can be raced; a disconnecting or slow client cannot make anyone pay for nothing or hold a sealed session open; fixes keep every invariant (I11, I12, I15, I16 especially); no load test reaches a remote host.
