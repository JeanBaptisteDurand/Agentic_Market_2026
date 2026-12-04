# `@am/skill-base`: the sealed skill machine

Spec S5 § 3 and § 5; the contract is [`docs/contracts/skill-machine.md`](../../docs/contracts/skill-machine.md).
A skill machine is two containers in one compose: the **gate** (this package, on the enclave kit,
role `skill:<id>`) and the **worker** (the creator's image built by the verifier, plus our
**supervisor**), with no network (I3), sharing only `/in`, `/out` and `/ctl` (the supervisor's done
reports, which the creator's command, run as 10001, cannot write).

| Where | What |
|---|---|
| `src/gate.ts` | the sealed route `/run`: chain check (I5), inputs before payment, price from `SkillRegistry`, one call at a time, the split hook, `GET /skill` |
| `src/inputs.ts` | the `/run` body against the manifest; the gate renames every file |
| `src/config.ts` | the gate config and the manifest, checked together; the machine's sealed body limit from the manifest (`sealedBodyLimit`, video-cut ≈ 42 MB) |
| `src/worker.ts` | the file channel to the supervisor, safe reads and writes, the worker slot |
| `worker/supervisor.ts` | the worker's entry point (root, three capabilities): one command per request as 10001, time limit, kill and clean-up between calls (`/out`, `/tmp`, shared memory, System V IPC), done report in `/ctl` (Node built-ins only) |
| `src/drivers/` | `single` (one command) and `video-cut` (analyze, plan purchase, render) |
| `src/plan.ts` | the gate buys for the worker: sealed x402 call to the gateway, I1, I16, exact price, daily cap |
| `src/split.ts`, `src/hederaTransfers.ts` | one atomic USDC transfer per settled payment (the kit's `settled` hook of `/run`), recipients and parts from the chain, one ledger line |
| `src/runtime.ts`, `src/main.ts` | the real wiring: the kit's `createMachineFromEnv` with the skill's sealed body limit, then the gate |
| `src/compose.ts`, `src/cli/compose.ts` | the skill machine compose and its allowlist checks (operator side, `@am/skill-base/compose`) |

```sh
pnpm --filter @am/skill-base test                                   # offline
SKILL_BASE_DOCKER_TESTS=1 pnpm --filter @am/skill-base test         # plus I3 and the clean-up with real containers (Docker)
node enclave/skill-base/src/cli/compose.ts --skill video-cut --config skills/video-cut/machine/compose.json --out out/video-cut
```

The last command reads `skills/video-cut/machine/compose.json`, which is not committed: copy
`compose.example.json` next to it and fill its `TODO`s first (the worker image digest from the
verifier, `EnclaveRegistry` from `deployments/hedera-testnet.json`). With a `TODO` left it stops
and names the first one.

The gate image: `docker buildx build -f enclave/deploy/docker/machine.Dockerfile --build-arg PACKAGE=@am/skill-base --build-arg ENTRY=enclave/skill-base/src/main.ts …`
The drivers load on demand (`loadDriver`): a gate whose driver is `single` (trapped-demo) starts
without `skills/`; only video-cut's gate image needs `skills/video-cut` kept by that Dockerfile
(see the journal's requests).
