# The local Hedera rehearsal

Runs the product's real code against a **local Hedera network** (consensus node, mirror node, JSON-RPC
relay, real HTS precompiles) before anything goes to testnet. What it found: [`docs/rehearsal.md`](../../docs/rehearsal.md).

```sh
ops/rehearsal/local-node.sh start          # @hashgraph/hedera-local 2.40.2, installed in ops/rehearsal/.local (git-ignored)
node ops/rehearsal/src/run.ts all          # setup (stand-ins, our deploy scripts, our topics script), then the flows
node ops/rehearsal/src/run.ts flows fleet  # one flow again: skill, x402, fleet, indexer
ops/rehearsal/local-node.sh stop           # always, even after a failure
```

Docker needs about 6 GB free. The network is the tool's, with two changes made by `local-node.sh` in its
own installed copy so it never collides with other projects of the machine: the mirror node's Postgres on
port 5434 (not 5433) and the consensus node's bridge network on `10.227.0.0/16` (not `172.27.0.0/16`).
The tool's `stop` only removes its own compose project and its `hedera-*` networks; `local-node.sh`
checks that every container running before (other than its own compose project's) is still running after.

## Guards

- **Local mode only.** Our scripts accept chain 298 only with `HEDERA_LOCAL_REHEARSAL=1` AND every
  address on `127.0.0.1` (`ops/src/localRehearsal.ts`, `contracts/script/deploy.sh`,
  `record-deployment.mjs`, `HederaTestnet.requireTestnet`, which also reads `HEDERA_JSON_RPC_URL` and
  `MIRROR_NODE_URL`: run forge scripts with `--rpc-url "$HEDERA_JSON_RPC_URL"`); without the setting nothing
  changes. Only `create-topics` and `publish-skill` know the mode, and they first check that the relay answers
  298 and the mirror node lists the local node (`ops/src/localLive.ts`); every other ops script refuses it.
- **No request leaves the machine.** The flows install a fetch guard that refuses any non-local URL, and
  Hedera SDK clients for testnet are pointed at the local node (`src/profile.ts`); the run reports every
  URL the product code tried.
- **No key in the repository.** The accounts are the tool's public development keys, read at run time
  from its installed copy; they are scrubbed from every recorded line. Everything the run writes goes to
  `ops/rehearsal/out/` (git-ignored), never to `deployments/`.

## Files

| File | What |
|---|---|
| `local-node.sh` | start, stop, status of the local network |
| `src/setup.ts` | HTS tokens, Solidity stand-ins (`contracts/script/rehearsal/RehearsalMocks.sol`), our deploy and topics scripts |
| `src/profile.ts` | points the process's testnet constants at the local network, then the fetch guard |
| `src/facilitator.ts` | a local x402 facilitator from `@x402/hedera` 2.33.0's own facilitator code |
| `src/machines.ts` | a kit `Machine` with its real edges and a mock TEE; `AllowImage.s.sol`; route C admission |
| `src/skill.ts` | skill publication, status, admission; x402 payment; the split |
| `src/fleet.ts` | fleet host, fleet tools: plan, launch, swap, test vault, Sentinel, stop |
| `src/indexer.ts` | `services/api` on the local mirror node |
| `src/results.ts` | `out/results.json`, the raw material of `docs/rehearsal.md` |
