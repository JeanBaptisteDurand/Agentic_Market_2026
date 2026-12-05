# `@am/verifier`: the mini verification of sealed skills

Spec S5 § 8 (and S1 § 2, ARCHITECTURE F5, invariant I13). Input: a skill package, a folder with
`manifest.json`, the worker's source and a `Dockerfile` written from our template (or none: the
verifier then uses its own template, `template/Dockerfile`, a Node worker that runs `src/cli.ts`).

```sh
node services/verifier/src/cli.ts skills/trapped-demo --dry-run --out /tmp/verify-reports
# flagged: reads a .env file, attempts network (demo, harmless)
node services/verifier/src/cli.ts skills/video-cut --dry-run --out /tmp/verify-reports
# verified
# the live run measures the image of the dry run (same --out), never a rebuild:
node services/verifier/src/cli.ts skills/video-cut --out /tmp/verify-reports --worker-image <repository>@sha256:<digest>
```

The dry run needs no key and writes nothing on chain (it pushes the image only when
`VERIFIER_PUSH_REPOSITORY` is set), but it really builds and runs the worker: it needs
**Docker 23 or later with buildx** (BuildKit), and **ffmpeg** on the `PATH` for video-cut's test
clips; gitleaks is used when it is on the `PATH`. Docker is checked first (a daemon that
answers, Engine 23+, `docker buildx version`): without it the verifier prints one line,
`verify: Docker 23+ with buildx not found (<reason>)`, and exits 2, with no report and nothing read
from or written to Hedera. Measured on December 4, 2026 (Docker 29.1.3): about 3 s for trapped-demo
and 47 s for video-cut with the base images already pulled. `--out` defaults to `verify-reports/`
in the current folder (git-ignored at the root).

## What it does, in order

1. **The manifest**, with the sdk's `SkillManifestSchema` (the validator of spec S5 § 1). Only
   sealed skills are verified here.
2. **Our copy of the package** (`src/context.ts`): regular files only, `node_modules` and `.git`
   skipped, limits (2 000 files, 20 MB per file, 50 MB in all, 12 levels). A symbolic link is
   never followed nor copied: the package is refused.
3. **The Dockerfile** (`src/template.ts`). It is parsed, checked, and **regenerated**: the
   verifier builds its own one-instruction-per-line copy (no comment, no directive), kept outside
   the build context, never the creator's text. Rules: every `FROM` is a base of
   `ALLOWED_BASE_IMAGES` (by digest and repository name) or an earlier stage; no parser directive
   (`# syntax=`, `# escape=`, `# check=`); no `ADD`, `SHELL`, `ONBUILD` or heredoc; no `RUN`
   option (`--mount`, `--security`, `--network`); `COPY --from` only from its own stages; a
   non-root `USER` at the end. **Every `RUN` is built with `--network=none`**, except one form: the
   first instruction of a stage on an allowed base made only of `apt-get update`, `apt-get install`
   of `ALLOWED_APT_PACKAGES` (today `ffmpeg`), `rm -rf /var/lib/apt/lists/*` and plain
   `groupadd`/`useradd`/`mkdir`/`chown`/`chmod`. The build's network is `none` unless that step is
   there.
4. **The build context = what the rules read.** The package's `.dockerignore` (or our template's)
   is applied by the verifier itself: ignored files are deleted from our copy, and so are every
   `*.dockerignore`, `Dockerfile`, `.gitleaks.toml` and `.gitleaksignore`, and the package's
   registry and machine documents, `manifest.json` and `machine/` (the manifest names the image
   and the machine's compose pins it: an image holding them could never match them). Docker then
   reads no ignore file at all.
5. **The rules** (`src/rules.ts`, `src/secrets.ts`) on every file of that context and on the
   regenerated Dockerfile: network calls (HTTP libraries, `fetch`, sockets, `curl`, `wget`, URLs),
   reads outside `/in` (a `.env` path, the home folder, `/etc`, `.ssh`…), obfuscated code (`eval`,
   `new Function`, large Base64 or escaped blobs, install scripts, binary bytes outside a real media
   file, a file over 2 MB), secrets (built-in patterns, and gitleaks when installed, with **our**
   config `[extend] useDefault = true` and our empty ignore folder). Files with no known data
   extension (`.md`, `.txt`, `.json`…) are read as code. The demo's marked fake values
   (`SEALCELL_FAKE_KEY_` and four digits) are not secrets. A secret is never copied into the report.
   **The worker's final stage** must leave our supervisor and its `node` untouched: it starts
   directly `FROM` an allowed base, its only `RUN` is the system step, before every `COPY` (apt of
   allowed packages; `groupadd`, `useradd` with listed options and `--no-create-home` (never a home
   made from a skeleton), `mkdir`, `chmod` (no setuid, setgid or sticky bit) and `chown` on `/app`,
   `/in`, `/out`, `/tmp` only; anything else is built in an earlier stage and copied in), `COPY` and
   `WORKDIR` stay under `/app` (one `COPY --from` at most, after every other `COPY`), `ENV` only `NODE_ENV`, `LANG`, `LC_ALL`, `TZ`, no `ARG`; stage names
   `sealcell-*` are ours.
6. **The build from source, as the skill machine runs it** (`src/docker.ts`, I13): the regenerated
   Dockerfile, then **our wrapper stage** (`workerWrapperStage`): `FROM <the creator's final stage>`,
   `USER 0:0`, `/skill-base` and `/ctl` removed and made afresh (whatever the creator's stage left
   there), the skill base's supervisor (`@am/skill-base/worker/supervisor`, from a build
   context of ours holding that file alone, `--build-context sealcell-supervisor=…`) as entry point
   with the base image's `/usr/local/bin/node` (both checked to be plain files, not links or
   folders, in the build), and `SKILL_WORKER_COMMANDS` = the commands per mode
   (ours: `plans/<id>.json` `modes`; else the package's exec-form `ENTRYPOINT` + `CMD` as mode `run`).
   The supervisor runs each command as 10001. `docker build --pull --no-cache --network <none unless
   the apt step>` on our copy, with a tag of ours; then, if `VERIFIER_PUSH_REPOSITORY` is set, a push
   and the pinned `repo@sha256:…` read back. **This final image is the one that runs**: the skill
   compose pins it (`workerImage`) and the manifest's `image` names it; the CLI writes it to
   `<out>/<id>-<version>.worker-image.json` (with its compose hash, `imageId` and **build
   inputs**: the sha256 of the Dockerfile built, of the context's files, of the supervisor, and
   the build's network; the image carries their hash in the label `<brand>.verifier.build-inputs`).
   A creator's prebuilt image is never pulled or run. Needs BuildKit (Docker 23 and later) for
   `RUN --network=none` and `--build-context`.
   **Measured once (`--worker-image`).** A Docker build is not reproducible (dates, the apt step),
   so the live run does not rebuild: it takes `--worker-image <VERIFIER_PUSH_REPOSITORY>@sha256:<digest>`,
   the image its own dry run pushed, and reuses it only if the dry run's record (same `--out`, or
   `--worker-record <file>`) names exactly that image, for this skill and version, with the **same
   build inputs** as the package now, and the image pinned by that digest carries the same hash in
   our label. Anything else (a file, the Dockerfile or the supervisor changed, another digest or
   repository, a record edited, an image without our label) stops the verifier before any status
   (exit 1, nothing on chain). The proof stays: the verifier built that image from source. The
   rules and the network-less run are done again on the reused image.
7. **The run without network** (`src/testRun.ts`): our own test inputs (`plans/<skill>.json`, or
   derived from the manifest's tool), the test mode's command run directly in the final image
   (`--entrypoint`, as the supervisor would run it), `docker run --network none --read-only --cap-drop ALL
   --security-opt no-new-privileges --user 10001:10001 --ulimit fsize=256 MB`, limits on processes,
   memory, CPU and time, `/in` read-only and `/out` as the only mounts; `/out` is watched during the
   run and the container is killed past 512 MB or 1 000 files. Connection attempts are read from the
   worker's output (they all fail).
8. **The fingerprints**: `packageHash` (the manifest and the CLI's generated `SKILL.md`),
   `imageId` = `keccak256(MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ composeHash)` with the skill machine's
   compose naming the image built here (`--machine-template`), compared with what the creator
   published in `SkillRegistry` (or `--published-image-id` / `--published-package-hash`).
9. **The status** (spec S5 § 8.5): `rejected` (manifest refused, package or Dockerfile refused,
   build or run failed, a fingerprint different from the published one: I13), `flagged` (a
   finding, but the build and the run pass), `verified` (nothing found, the run passes).
10. **The report**: JSON and one line; written to `--out` as the exact canonical bytes whose
   sha256 is `reportHash`. No clock, no path, no build log in it: the same package gives the
   same hash.
11. **On chain** (`src/onchain.ts`, skipped with `--dry-run`): `SkillRegistry.setStatus` (the
    verifier key), then a `verify-report` message on the `verify` topic citing that transaction.
    For `verified` and `flagged`, the platform runs `allowImage` with the verifier's measurements:
    the command prints the exact `AllowImage.s.sol` environment line (the verifier never holds the
    platform key). The CLI refuses `verified` or `flagged` without a measured `imageId` and matching
    published fingerprints, before any fee (the contract refuses them too).

What we never say: that the verification catches everything. **The real protection is the box
without network**, not the detection.

## Settings (environment)

| Variable | Default | Meaning |
|---|---|---|
| `VERIFIER_PUSH_REPOSITORY` | none | registry repository for built images (`ghcr.io/<org>/<name>-skills`); without it the image stays local and no `imageId` is computed |
| `VERIFIER_MACHINE_TEMPLATE` | none | JSON file `{mrtd, rtmr0, rtmr1, rtmr2, appCompose}`: the skill machine's registers and app-compose with the worker image written `{{WORKER_IMAGE}}` (also `--machine-template`) |
| `VERIFIER_REPORT_BASE_URL` | none | https base where `--out` is served (the `reportUrl` of the `verify` message); required to publish |
| `VERIFIER_BUILD_TIMEOUT_MS` | 900000 (15 min) | the Docker build's limit; an emulated `linux/amd64` build on an Apple Silicon Mac needs more (`video-cut`'s ffmpeg layer went past 15 min on 5/12: 5400000) |
| `VERIFIER_DEMO_SKILLS` | `trapped-demo` | our skills that are demos on purpose: their summary ends with "(demo, harmless)" |
| `VERIFIER_DEPLOYMENTS_FILE` | `deployments/hedera-testnet.json` | `SkillRegistry` and the `verify` topic |
| `HEDERA_JSON_RPC_BACKUP_URL` | none | keyed backup relay, server side only (Hashio first, thirdweb last) |
| `VERIFIER_ACCOUNT_ID` | none | live only: the verifier's Hedera account (`0.0.x`) |
| `VERIFIER_PRIVATE_KEY` | none | live only: its ECDSA key (hex), whose EVM address is `SkillRegistry.verifier`; never printed |
| `DOCKER_BINARY`, `GITLEAKS_BINARY`, `FFMPEG_BINARY` | on PATH | tools |

Run it on a machine of ours whose Docker daemon serves nothing else: only the allowed apt step of
the build has network (Debian packages of the allow-list, from the base image's own sources); no
other build step and no run ever does.

**The machine template** (`VERIFIER_MACHINE_TEMPLATE`): `{ mrtd, rtmr0, rtmr1, rtmr2, appCompose }`,
where `appCompose` is the app-compose the skill's deployed machine serves in `GET /attestation`,
with the worker image written `{{WORKER_IMAGE}}` exactly once, and the registers are that machine's
(the admission dry run prints them; RTMR0 depends on the VM size). Phala rebuilds the app-compose it
measures around our docker compose file, so the builder's `--worker-template` output
(`app-compose.template.json`) does not give the machine's compose hash; the served one does
(`docs/runbook-testnet.md` step 8, done this way for both skills on December 5).

## Tests

`pnpm --filter @am/verifier test` (offline: Docker, gitleaks and the chain are fakes; the rules run
on the real `skills/video-cut` and `skills/trapped-demo`; `test/i13.test.ts`: the digest measured
is the one the skill compose pins, with the same compose hash). `VERIFIER_DOCKER_TESTS=1` adds a
real Docker build of trapped-demo's worker (the pinned Node base must be present locally; no pull):
entry point the supervisor, `USER 0:0`, `/ctl`, the supervisor file root-owned `0444`, the run passes.
