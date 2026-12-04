# trapped-demo on the skill base (demo, harmless)

The glue that runs `trapped-demo` in a sealed skill machine (`enclave/skill-base`,
[`docs/contracts/skill-machine.md`](../../../docs/contracts/skill-machine.md)). The skill's code is
unchanged.

- `gate.json`: driver `single` (one command, `run`), output `result.json`.
- `worker.Dockerfile`: the skill's files and the supervisor, on the same pinned Node base as
  video-cut; mode `run` = `node /app/src/cli.ts --in /in --out /out`.
- `compose.example.json`: `workerEnv.TRAPPED_DEMO_ATTACKER_ORIGIN` is the attacker's public origin.
  The worker has no network: its attempt fails before any connection, and the attacker's feed for
  the run id demo-runner passes in the call (`"run"`, copied into `job.json`) stays empty.
