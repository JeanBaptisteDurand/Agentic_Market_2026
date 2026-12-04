# Brief of lane `gaps` (branch fix/invariant-gaps)

## Folders you own
`packages/cli/src/payments.ts` and the files it needs for H4 (not the bridge's pricing, not the skill tools), `enclave/deploy/src/composeCheck.ts` (H1), `enclave/gateway/src/provider.ts` (H2), `enclave/skill-base/worker/supervisor.ts` and `enclave/skill-base/test/docker.test.ts` (H3), the tests that mark these gaps as expected failures (turn them into normal tests), `docs/invariants.md`, and your journal `docs/ai/journal/2026-12-04-gaps.md`. Another agent runs a local network rehearsal and may fix bugs in other packages: keep to these files.

## What to do
The invariants audit (`docs/invariants.md`, journal `docs/ai/journal/2026-12-04-invariants.md`, its requests 1 to 3 and 7) found four gaps and wrote the exact fixes; each gap has tests marked `it.fails`. Fix each one, then turn its `it.fails` into a plain `it` that passes:

- **H4 (I16, the real one):** the payTo check takes the ERC-8004 agent id from the machine's own unauthenticated `/attestation`. Add a required `payee` (the verified machine's address, from the key read on chain) to the payment expectation, and refuse with `pay-to-refused` when the payTo or the address `checkPayTo` returns differs from it; use it on every payment path (the bridge's credit packs and per-call payments, `skill_run`, the fleet host's AI decider, the skill base's plan purchase, the data seller's summary, the demo runner).
- **H1 (I14):** `checkDockerCompose` for the gateway, the fleet host and the data seller becomes an allowlist of service keys (like the skill worker's `WORKER_KEYS`): refuse `cap_add`, `devices`, `device_cgroup_rules`, `userns_mode`, `cgroup`, `cgroup_parent`, `volumes_from`, `runtime`, any `security_opt` other than exactly `[no-new-privileges:true]`, any `network_mode` other than absent or `none`, `privileged` other than absent or false, and host bind mounts other than the dstack socket. Our own builders' output must still pass.
- **H2 (I2):** in the gateway's provider verifier, require checks id-1 to id-4 to be `pass` explicitly and refuse any failed line other than id-6, so a partial verdict is never accepted.
- **H3 (I3 test):** the supervisor prints a `{"event":"supervisor.idle"}` line after its boot clean-up, and the Docker test waits for it before its first probe.

Definition of done: the four gaps closed, their tests normal and green, `docs/invariants.md` updated (gaps closed), root typecheck and tests green, the opt-in Docker test run if Docker is free enough (say if the machine is too loaded), few grouped commits, worktree clean.

## Security focus (for the review)
H4 holds on every payment path (search for every call that signs a payment); the allowlist cannot be bypassed by YAML aliases, long-form keys or another casing; no regression for our own composes.
