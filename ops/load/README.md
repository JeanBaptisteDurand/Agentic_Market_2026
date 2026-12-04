# `@am/load`: load, abuse and soak tests

Offline, on the services' own stand-ins (the repository's fake mirror node, mock facilitator, mock
TEE, fake model provider, the fleet host's in-memory Hedera). No network, no key, no transaction:
every server listens on 127.0.0.1 and the raw socket helpers refuse any other host. The report for
a judge, with the numbers, is [`docs/load.md`](../../docs/load.md).

```sh
pnpm --filter @am/load test          # the harness's own quick checks (part of the normal suite)
pnpm --filter @am/load load          # everything below (≈ 50 min with the 30-minute soak)
pnpm --filter @am/load load load/gateway.load.ts      # one file
LOAD_BURST_SECONDS=10 LOAD_SOAK_MINUTES=2 pnpm --filter @am/load load   # a quick pass
```

| File | What |
|---|---|
| `load/vps.load.ts` | faucet, demo runner, fake attacker, indexer API: 200 clients for a minute each; every cap and limit counted exactly |
| `load/gateway.load.ts` | the AI gateway: unpaid and paid bursts, the provider's daily budget raced, 12 MB bodies (the gateway in its own process for its memory), a declared 13 MB body, trickled bodies, 1 000 slowloris connections, callers that hang up |
| `load/bridge.load.ts` | the local bridge in front of the gateway: 50 parallel requests (I11 caps), 12 MB histories, a client that hangs up |
| `load/sellers.load.ts` | the data seller and a skill gate: unpaid and paid bursts |
| `load/soak.load.ts` | the indexer following a mirror node that keeps producing, `LOAD_SOAK_MINUTES` (30) |
| `load/fleet.load.ts` | the fleet host with 50 agents: 48 hours on the fake clock, then real time with testnet latencies |

Settings: `LOAD_BURST_SECONDS` (60), `LOAD_SOAK_MINUTES` (30), `LOAD_RESULTS` (one JSON line per
measure; default `<tmp>/am-load-results.jsonl`), `LOAD_SLOWLORIS_WAIT=1` (also waits for Node to
close the 1 000 slow connections, ≈ 90 s). One file runs at a time (`vitest.load.config.ts`): a run
takes one to two cores.

The clients and the service share one Node process, except the gateway's large-body test, where the
gateway runs alone in a child process (`src/gatewayChild.ts`) so that its memory is its own: the
other latencies are those of one event loop serving both, an upper bound for the service alone.
