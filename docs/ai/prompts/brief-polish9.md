# Brief of lane `polish9` (branch fix/polish-9)

## Folders you own
`enclave/skill-base/test/`, `enclave/kit/test/`, `README.md` (only the `ops` row of "What runs today" and the counts it changes), and your journal `docs/ai/journal/2026-12-04-polish9.md`. Two lanes may still be running: the final regression (`ops/rehearsal`, `docs/rehearsal.md`) and the second red team (fixes in any package, `docs/security-review-2.md`): merge main often, keep changes small.

## What to do
Requests left by the judge walkthrough (journal `2026-12-04-judgewalk.md`, requests 1 to 5):
1. **The sealed side's headline test must be able to fail on Linux** (`enclave/skill-base/test/docker.test.ts`): the worker is sent to `http://host.docker.internal:<port>` while the test's attacker listens on 127.0.0.1, and Linux Docker Engine (the CI runner) defines no `host.docker.internal` without `--add-host` and cannot reach a host's 127.0.0.1 listener; so "0 bytes reach the attacker" would hold even without `--network none`. Start the attacker on `0.0.0.0` (port 0), build the worker's origin from its port, add `--add-host host.docker.internal:host-gateway` to the test's `docker run` calls, and add the control case: the same worker without `--network none` delivers more than 0 bytes (as `skills/trapped-demo/test/trapped.test.ts` does around line 78). Run it with `SKILL_BASE_DOCKER_TESTS=1` here (Docker Desktop) and say what CI's Linux runner will do; never start the Docker engine yourself, never touch containers you did not create.
2. **A load-sensitive payment-window test** (`enclave/skill-base/test/hardpay.test.ts`, "a payment whose window ends before the work does is cut..."): it leaves only about 500 ms before the machine's check and then fails with HpkeError on a clear 402; give it the machine's injected clock, as PR 74 did for the kit, or the exact fix in the journal; loop it under load before and after.
3. **The expected x402 warning in the kit's tests** (`enclave/kit/test/machine.test.ts`, "uses the next facilitator when the first one does not answer"): spy on `console.warn`, assert the facilitator-unreachable warning, restore it.
4. **README "What runs today"**: the `ops` row says "0 (2 without Docker)"; with Docker but no compose plugin, 1 is skipped: say "1 without docker compose, 2 without Docker".

Tests for each behavior; root typecheck and tests green; few grouped commits; worktree clean.

## Security focus (for the review)
The new control case proves that removing `--network none` makes the worker leak (so the sealed assertion can fail); no assertion weakened.
