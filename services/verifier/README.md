# `@am/verifier`: the mini verification of sealed skills

Spec S5 § 8 (and S1 § 2, ARCHITECTURE F5, invariant I13). Input: a skill package, a folder with
`manifest.json`, the worker's source and a `Dockerfile` written from our template (or none: the
verifier then uses its own template, `template/Dockerfile`, a Node worker that runs `src/cli.ts`).

```sh
node services/verifier/src/cli.ts skills/trapped-demo --dry-run
# flagged: reads a .env file, attempts network (demo, harmless)
node services/verifier/src/cli.ts skills/video-cut --dry-run
# verified
```

## What it does, in order

1. **The manifest**, with the sdk's `SkillManifestSchema` (the validator of spec S5 § 1). Only
   sealed skills are verified here.
2. **Our copy of the package** (`src/context.ts`): regular files only, `node_modules` and `.git`
   skipped, limits (2 000 files, 20 MB per file, 50 MB in all, 12 levels). A symbolic link is
   never followed nor copied: the package is refused.
3. **The Dockerfile** (`src/template.ts`): every `FROM` pinned by sha256, no remote `ADD`, no
   build secret or SSH agent, no host network, no `ONBUILD`, `COPY --from` only from its own stages,
   a non-root `USER` at the end.
4. **The rules** (`src/rules.ts`, `src/secrets.ts`) on the files the build can see (the context
   after its `.dockerignore`): network calls (HTTP libraries, `fetch`, sockets, `curl`, `wget`,
   URLs), reads outside `/in` (a `.env` path, the home folder, `/etc`, `.ssh`…), obfuscated code
   (`eval`, `new Function`, large Base64 or escaped blobs, install scripts), secrets (built-in
   patterns, and gitleaks when installed). The demo's marked fake values (`SEALCELL_FAKE_KEY_` and
   four digits) are not secrets. A secret is never copied into the report.
5. **The build from source** (`src/docker.ts`): `docker build --pull --no-cache` on our copy, with
   a tag of ours; then, if `VERIFIER_PUSH_REPOSITORY` is set, a push and the pinned
   `repo@sha256:…` read back. **This image is the one that runs** (I13); a creator's prebuilt
   image is never pulled or run.
6. **The run without network** (`src/testRun.ts`): our own test inputs (`plans/<skill>.json`, or
   derived from the manifest's tool), `docker run --network none --read-only --cap-drop ALL
   --security-opt no-new-privileges`, limits on processes, memory, CPU and time, `/in` read-only and
   `/out` as the only mounts. Connection attempts are read from the worker's output (they all fail).
7. **The fingerprints**: `packageHash` (the manifest and the CLI's generated `SKILL.md`),
   `imageId` = `keccak256(MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ composeHash)` with the skill machine's
   compose naming the image built here (`--machine-template`), compared with what the creator
   published in `SkillRegistry` (or `--published-image-id` / `--published-package-hash`).
8. **The status** (spec S5 § 8.5): `rejected` (manifest refused, package or Dockerfile refused,
   build or run failed, a fingerprint different from the published one: I13), `flagged` (a
   finding, but the build and the run pass), `verified` (nothing found, the run passes).
9. **The report**: JSON and one line; written to `--out` as the exact canonical bytes whose
   sha256 is `reportHash`. No clock, no path, no build log in it: the same package gives the
   same hash.
10. **On chain** (`src/onchain.ts`, skipped with `--dry-run`): `SkillRegistry.setStatus` (the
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
| `VERIFIER_DEMO_SKILLS` | `trapped-demo` | our skills that are demos on purpose: their summary ends with "(demo, harmless)" |
| `VERIFIER_DEPLOYMENTS_FILE` | `deployments/hedera-testnet.json` | `SkillRegistry` and the `verify` topic |
| `VERIFIER_BUILD_NETWORK` | `default` | `none` to build without network (a Dockerfile that installs packages then fails) |
| `HEDERA_JSON_RPC_BACKUP_URL` | none | keyed backup relay, server side only (Hashio first, thirdweb last) |
| `VERIFIER_ACCOUNT_ID` | none | live only: the verifier's Hedera account (`0.0.x`) |
| `VERIFIER_PRIVATE_KEY` | none | live only: its ECDSA key (hex), whose EVM address is `SkillRegistry.verifier`; never printed |
| `DOCKER_BINARY`, `GITLEAKS_BINARY`, `FFMPEG_BINARY` | on PATH | tools |

Run it on a machine of ours whose Docker daemon serves nothing else: the build has network (it
installs packages), the run never does.

## Tests

`pnpm --filter @am/verifier test` (offline: Docker, gitleaks and the chain are fakes; the rules run
on the real `skills/video-cut` and `skills/trapped-demo`).
