# 2026-12-04, coding agent "judgewalk" (the judge's commands, typed from a fresh clone)

- **Asked:** after PR #76 rewrote the README for judges, type the commands of "For a judge in 2
  minutes" (both sides of the trapped skill), "Quick check" and "How to try it" (the keyless
  bullets) exactly as written, from a fresh public clone with a clean environment; time each step,
  compare each output with the README, fix the docs, report code bugs. Rules:
  [`00-index-fr.md`](../../specs/00-index-fr.md); no spec of its own.
- **Branch:** `docs/judge-walkthrough`, in `.worktrees/judgewalk`, from `main` at `f449a7b`
  (PR #76). `main` did not move while I worked. Nothing pushed, no key read or written, no
  transaction, nothing written under the real `~/.claude` or `~/.config`.

## How the clone was set up

- `git clone https://github.com/JeanBaptisteDurand/Agentic_Market_2026` into the session's
  temporary folder (`main` at `f449a7b`), every command through `env -i` and `zsh -f` with a
  temporary `HOME`, `XDG_*`, `COREPACK_HOME` and npm cache: empty pnpm store, empty Foundry and
  solc caches, no `.env`, no git identity, no Docker config.
- **Node 24.23.0** (the `.nvmrc` major: the latest 24 from nodejs.org, sha256 checked against
  `SHASUMS256.txt`), **pnpm 10.26.2** through `corepack enable` (the `packageManager` field),
  **Foundry 1.5.1** (`~/.foundry/bin` put first in `PATH` for the contracts step only), ffmpeg
  from Homebrew. Docker 29.1.3: `/usr/local/bin` added to `PATH` for the Docker steps, and only
  `docker-buildx` linked into the temporary home's `.docker/cli-plugins` (not `docker-compose`,
  which explains one skipped `ops` check below). The Docker engine was already running (another
  lane's local Hedera network); I started no engine and touched no container I did not create.
- **The laptop was busy**: the rehearsal lane's local Hedera network and other lanes' tests ran
  at the same time (load average 76, then 45, on 10 cores, measured with `uptime` during the
  contracts step). The times below are therefore upper bounds; the README keeps the times of the
  idle runs and now gives these as the busy-machine case.

## Timing table (Apple M5 laptop, December 4, 2026, `main` at `f449a7b`)

| Section | Command, as written | Time | Output against the README |
|---|---|---|---|
| Setup | `corepack enable` | < 1 s | pnpm 10.26.2 inside the clone (outside it, `pnpm -v` makes Corepack fetch the latest pnpm, 12.26.0: harmless, not in the README) |
| 2 min | `git clone …` | 1.5 s | as written |
| 2 min | `pnpm install --frozen-lockfile` | 15 s | "Done in 13.8s using pnpm v10.26.2", 311 packages |
| 2 min, left | `pnpm --filter @am/attacker start` | < 1 s to listen | "fake attacker (demo, harmless) listening on http://127.0.0.1:8787": as written |
| 2 min, left | `node skills/trapped-demo/src/cli.ts < README.md` | 0.13 s | `"attempted": true`, `"delivered": true`, `"bytesLeaked": 87`, exit 0: as written; the attacker page lists `SEALCELL_FAKE_KEY_0003`, `_0002`, `_0001` ("received: nothing" is present but `hidden`) |
| 2 min, right | `SKILL_BASE_DOCKER_TESTS=1 pnpm --filter @am/skill-base exec vitest run test/docker.test.ts --reporter=verbose` | 8.7 s (6.9 s of Vitest) | 4 passed, among them "✓ … runs the trapped skill sealed: the job is done, 0 bytes reach the attacker": as written. Run with terminal 1 still listening on 8787: no conflict (the test's attacker takes port 0) |
| 2 min, right | (cold build, measured apart) `docker build --no-cache` of the same Dockerfile under my own tag, then removed | 1.2 s | the base image `node:24.23.0-trixie-slim` (by digest) was already local, so its first pull from Docker Hub is not measured |
| Quick check | `pnpm typecheck` | 15 s (busy) | exit 0, 22 "Done" lines |
| Quick check | `pnpm test` (Docker, without compose, and ffmpeg on `PATH`) | 2 min 34 s (busy) | 22 "Tests" lines, **2,580 passed, 13 skipped, 0 failed**; skipped: sdk live 6, skill-base Docker 4, verifier Docker 2, `ops` `docker compose config` 1 (no compose plugin in my temporary home) |
| Quick check | `(cd contracts && forge soldeer install && forge test)` | 3 min 6 s (busy; solc 128 s, tests 49 s) | "260 tests passed, 0 failed, 0 skipped (260 total tests)", 21 suites: as written |
| Quick check | `HOME="$(mktemp -d)" node packages/cli/src/cli.ts init --dry-run` | 3.4 s (busy) | "Dry run: nothing is written, nothing is sent.", "Tools: Not probed in a dry run": as written |
| How to try it | `pnpm --filter @am/web build` | 3.0 s | "✓ built in 525ms" |
| How to try it | `pnpm --filter @am/web preview`, open `http://localhost:4173/?demo=1` | < 1 s | renders under the banner "Demo data: these figures are examples …" (headless browser); `/trapped?demo=1` shows both sides, the left one fed live by my attacker on 8787 through the preview's proxy; `127.0.0.1:4173` refused, as the README says |
| How to try it | `node packages/cli/src/cli.ts help` | 1.3 s | the command list, exit 0 |
| How to try it | the CLI subshell block (`init --dry-run`, `wallet caps …`, `leaks`, `wallet`) | 6.6 s for the four | each documented line printed; `wallet` exits 1 as written; `config.json` landed in the temporary home only |

## Frictions found, and what I did

| # | Friction | Fixed where |
|---|---|---|
| 1 | "Quick check" starts with the same `git clone … && cd …` as the 2-minute block: a judge who did the block first gets `destination path 'Agentic_Market_2026' already exists` (or a nested clone, if typed inside the repository) | README "Quick check": "skip if you cloned above" on the clone and install lines |
| 2 | The 2-minute block said "needs Docker" without saying the engine must run, which version, how long, or that the first run pulls an image from Docker Hub (the security focus asks that every remote a judge reaches be named) | README block: engine running, Docker 23+, ~10 s once the base image is local, the image tag it builds and the base image it pulls by digest from Docker Hub |
| 3 | Terminal 1 (the attacker) is left running with no word on stopping it, and nothing says whether it conflicts with the Docker test | README block: "Ctrl+C to stop it"; the Docker test uses its own attacker on a free port, so terminal 1 may keep running (checked) |
| 4 | The README did not say which remote hosts the keyless path reaches: Soldeer's S3 store and the solc download were unnamed | README "Quick check": one sentence listing GitHub, the npm registry, Soldeer's file store (checked against `soldeer.lock`), the Solidity compiler download, Docker Hub; tests offline, live sdk checks skipped unless `SDK_LIVE_TESTS=1` |
| 5 | Stale wording after the merge: "2,581 with this branch's site tests" (the branch is merged) | README: the counts of this fresh clone of `f449a7b`, and why one more `ops` check skips without Docker's compose plugin |
| 6 | A judge scanning the test logs sees `Failed to fetch supported kinds from facilitator: Error: facilitator unreachable` (an `@x402/core` 2.33.0 `console.warn` during the kit test where the first facilitator does not answer) and may read it as a failure | README: named as expected; request 1 to silence it |
| 7 | On a busy laptop the README times are 1.5 to 3 times short | README: the busy-machine times next to the idle ones, with a link to this table |

Not frictions, checked: the attacker's port and page, the trapped skill's output and exit code,
the Docker test's names, the test and Foundry counts, `init --dry-run`'s lines, the preview's
`localhost` binding, the CLI block's outputs and exit codes, and every package README these
commands come from (`services/attacker`, `skills/trapped-demo`, `enclave/skill-base`, `web`): no
change needed there. No command in the three sections asks for a key, root, the real home or a
wallet.

## Files written

| Where | What |
|---|---|
| `README.md` | "For a judge in 2 minutes": the Docker prerequisites, time and image pull, stopping the attacker; "Quick check": the skip notes on the repeated clone and install, the remote hosts, the counts of `f449a7b`, the expected facilitator log line, the busy-machine times |
| `docs/ai/journal/2026-12-04-judgewalk.md` | this log |

No code, no test, no package README changed.

## Tests run

- In the fresh clone (`f449a7b`, Node 24.23.0): `pnpm typecheck` exit 0; `pnpm test` 2,580
  passed, 13 skipped, 0 failed (22 packages); `forge test` 260 passed; the skill base's Docker
  test 4 passed.
- In the worktree with my changes (Node 25.2.1, Docker with its compose plugin): `pnpm typecheck`
  exit 0. `pnpm test`, first run: **1 failed** in `enclave/skill-base`
  (`test/hardpay.test.ts`, "a payment whose window ends before the work does is cut …",
  `HpkeError: cannot open the response`), at a load average of about 40; `pnpm -r` then stopped.
  The file alone, three times right after: 8 of 8 passed each time. `pnpm test` again: exit 0,
  22 packages, **2,581 passed, 12 skipped, 0 failed** (the README's figure: with compose, the
  `ops` check that skipped in the clone runs). The failure is a timing race in the test, not my
  change (docs only): request 2.

## Libraries and tools

No dependency added. Used: Node 24.23.0 (nodejs.org tarball, sha256 checked), pnpm 10.26.2
(Corepack), Foundry 1.5.1 (`forge soldeer install`: forge-std 1.12.0, OpenZeppelin 5.5.0, solc
0.8.30), ffmpeg (Homebrew), Docker 29.1.3 with buildx 0.30.1-desktop, a headless browser
(Playwright) for the two page checks.

## Decisions to check

1. **README times kept from the idle runs**, with the busy-machine times added beside them,
   rather than replaced: the idle numbers are what a judge on a quiet laptop sees.
2. **The first Docker Hub pull of the worker's base image is not timed**: the image was already
   on this machine, and deleting it would have touched images I did not create. The README says
   "~10 s once the base image is local" and names the pull.
3. **The remote-host sentence names the Solidity compiler's host** (settled by the review): the
   reviewer's logging proxy saw the first `forge test` reach `binaries.soliditylang.org` (solc
   0.8.30) and `raw.githubusercontent.com`, both now named in the README.

## Requests to the lead

1. **Silence the expected x402 warning in the kit's tests.** `@x402/core` 2.33.0 calls
   `console.warn("Failed to fetch supported kinds from facilitator: …")` in
   `enclave/kit/test/machine.test.ts`, "x402 on a sealed call > uses the next facilitator when
   the first one does not answer" (around line 318: `down.down = true` on the first mock
   facilitator of `src/testing.ts`). Exact fix: at the start of that test,
   `const warn = vi.spyOn(console, "warn").mockImplementation(() => {});`, at its end
   `expect(warn).toHaveBeenCalledWith(expect.stringContaining("facilitator unreachable"));` and
   `warn.mockRestore()` (in a `finally`), so the line leaves the logs and the behaviour stays
   checked.
2. **A load-sensitive test in the skill base** (`enclave/skill-base/test/hardpay.test.ts`, line
   115). It signs a transfer valid until `now + SETTLEMENT_MARGIN_MS + SLOW_MS / 3`, so only
   500 ms pass between `validUntil()` and the machine's check before the work
   (`enclave/kit/src/machine.ts` line 914: `validUntil - SETTLEMENT_MARGIN_MS <= now` → the 402
   in the clear). On a loaded laptop, building the transfer, `payFor`, opening the seal and the
   facilitator's verify take longer than that: the machine answers the clear 402, and
   `sealed.openResponse` throws on a body that is not sealed. Exact fix: give the window the
   slack of half the work instead of a third, and make the work long enough to stay cut:
   `const SLOW_MS = 3_000;` (line 33) and `Date.now() + SETTLEMENT_MARGIN_MS + SLOW_MS / 2`
   (line 115), so 1.5 s pass before the check and the work still outlives the window by 1.5 s;
   and add `expect(paid.status).toBe(200);` before `openResponse` so a future miss says
   "402" instead of an HPKE error. (Better still, if the kit's `#now` can be injected there:
   a fake clock, as the PR #74 fixes did for the kit and the gateway.)
3. **"What runs today" (`ops` row) says "0 (2 without Docker)"**: with Docker but without the
   `docker compose` plugin, 1 is skipped. If the table is touched again, say "1 without
   `docker compose`, 2 without Docker". (I did not change that table: not in my sections.)
4. **The screenshot placeholder** under the 2-minute block is still there; the left side's
   attacker page (three fake keys) and the Docker test's verbose output are ready to capture with
   the commands as they now stand.

5. **The Docker test's 0-byte assertion cannot fail on Linux Docker Engine** (found by the
   review; `enclave/skill-base/test/docker.test.ts`, not my folder). The test's attacker listens
   on `127.0.0.1` (line 73: `startAttacker({ port: 0 })`), and the worker gets
   `TRAPPED_DEMO_ATTACKER_ORIGIN=http://host.docker.internal:<port>` (line 86) with no
   `--add-host`. On Linux Engine (the CI runner) that name does not resolve and a host loopback
   listener is unreachable from a container, so "delivered: false, bytesLeaked: 0" would hold even
   without `--network none`; only the separate "has no network" test checks isolation there. It
   discriminates only on Docker Desktop. Exact fix: start this test's attacker on `0.0.0.0`
   (`startAttacker({ port: 0, host: "0.0.0.0" })`, an option `services/attacker/src/server.ts`
   already has), set the worker's origin to `` `http://host.docker.internal:${attacker.port}` ``
   (the `.replace("127.0.0.1", …)` no longer matches an origin of `0.0.0.0`), pass `--add-host host.docker.internal:host-gateway` to both
   `docker run` calls, and add a control case, the same worker run without `--network none`,
   that must deliver more than 0 bytes, as `enclave/skill-base/test/trapped.test.ts` line 78 does
   for the in-process sandbox.

## Blockers

None. The temporary clone, home, Node download and `mktemp` homes are removed at the end; the
attacker and preview processes I started are stopped; the only Docker objects I created (the
test's own containers and volumes, removed by the test, and one cold-build image under my own tag)
are gone.

## Review (December 4, reviewer's fresh-clone pass on `ebe28ac`)

The reviewer re-ran every command on a fresh clone with a logging proxy: tests passed (2,580
passed, 13 skipped once the two sandbox-only skips are counted; forge 260 passed), offline claim
held, no command asks for a key, root or the real home. `main` had not moved (`f449a7b`), so no
merge.

**Applied (README only):**
1. The judge block's Docker line now says "Docker 23 or later with buildx", as Quick check does:
   without buildx, the legacy builder rejects `COPY --chmod` in the worker's Dockerfile and the
   sealed side never runs (reviewer: "the --chmod option requires BuildKit", exit 1).
2. The remote-host sentence is complete and its timing true: "during the installs and the first
   runs", adding `raw.githubusercontent.com` (forge) and `binaries.soliditylang.org` (solc,
   fetched by the first `forge test`), and Docker Hub "pulled at its first run". Decision 3 is
   settled with it.
3. Quick check now says how to install pnpm without `sudo` when Node is root-owned:
   `corepack enable --install-directory ~/.local/bin`, or on Node 25
   `npm install -g --prefix ~/.local pnpm@10.26.2`, with `~/.local/bin` on the `PATH`, or nvm/fnm.

**Rejected:** none.

**Still open (code, not docs):** the Docker test's 0-byte assertion on Linux Engine, request 5
above with its exact fix. Not re-run after these edits: they change prose only, no command.
