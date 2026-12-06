# 2026-12-06, skill-leak-scan agent (a new sealed skill: the secret scanner)

- **Asked:** the sealed skill of the brief "secret-scan" (find the secrets left in code before it
  is shared: private keys, provider tokens, `KEY=value` settings, high-entropy strings; a masked
  report; 0.02 USDC), made from the template with the generic driver, so that our verifier says
  `verified` (`docs/creators.md` § 3, § 5, § 6; spec S5). Then the lead's change of 6/12: the files
  input takes `text/*`, the gate's names `files-<n><ext>` are what the findings name (the CLI maps
  them back to the real paths).
- **Branch:** `feat/skill-secret-scan` (worktree `.worktrees/skill-secret-scan`), from `main` at
  `d910164`. Not pushed. `main` has since moved (`pii-redact`, `trade-pnl`): `pnpm-lock.yaml` will
  likely conflict on the adjacent importer entries (`pnpm install` regenerates it).
- **The id is `leak-scan`, not `secret-scan`:** the sdk's name check (I4, `SKILL_NAME_FORBIDDEN_WORDS`)
  refuses any skill name holding "secret": `checkSkillName("secret-scan", "skill")` answers "holds a
  word that addresses an agent or asks for a secret", so `new-skill.ts`, the manifest schema, the
  verifier, `skill_add` and the publish script would all refuse it.

## Files written (all new, under `skills/leak-scan/`, plus the lockfile)

- `manifest.json`: `leak-scan` 1.0.0; summary "Finds leaked keys, tokens and passwords in code;
  takes text files, or a JSON map of relative paths to file texts." (113 characters, passes
  `checkSummary`); tool `findLeaks`; inputs `files` (files, `["text/*", "application/json"]`, 20 at
  most, 8 000 000 bytes) and `scope` (text, 300 characters: it receives the person's request);
  output `report` (file, `application/json`); `permissions.maxInputBytes` 8 000 000; price `0.02`;
  split 8500/1000/500; creator = `video-cut`'s (`0.0.11735545`, `0x1082…560f`); `image` left as the
  template's placeholder.
- `src/rules.ts` (the patterns, placeholders, entropy, variable names), `src/scan.ts` (one file:
  lines, key blocks over several lines, overlap, masking, excerpts), `src/bundle.ts` (inputs to
  files: plain files under the gate's names, or bundles that keep relative paths), `src/scope.ts`
  (the request: include and skip terms, applied only when they match a path), `src/report.ts` (the
  report, caps, grouping, size limit), `src/job.ts` (`/in` and `/out`, from the template, key
  `files`; each read buffer sized to its file, not to the 8 MB budget), `src/cli.ts`.
- `machine/gate.json` (driver `single`, `report.json` 2 MiB, the template's times),
  `machine/compose.example.json` (512m, 0.5 CPU, 64 pids, `/in` 16m, `/out` 8m), `machine/README.md`,
  `README.md` (what it does, inputs, the report with an example, the kinds, limits, the machine),
  `package.json` (description, exports `./src/report.ts`).
- Tests: `test/fakes.ts` (every fake secret is made at run time from a seeded generator, each
  format split where it is written: no file of the package matches a secret scanner or a push
  protection), `test/leaks.test.ts` (93 tests: each kind in realistic lines, 37 things left alone,
  masking, bundles, the request, the report and its caps), `test/worker.test.ts` (the command on
  real folders: gate names `files-1.ts`, `files-2.env`…, a bundle, the verifier's own inputs,
  binary files, 12 refusals with exit 2, no write through a link, an 8 MB input of 200 files).
  `test/checks.ts`, `test/names.ts`, `test/package.test.ts` are the template's, unchanged.
- `pnpm-lock.yaml`: the new workspace package's importer entry only.

## Tests run (6/12, about 2 h 05)

- `pnpm --filter @am/skill-leak-scan test`: **3 files, 123 tests passed**; `test/package.test.ts`
  says `verified` (offline: manifest, names, `SKILL.md`, gate config, compose, Dockerfile, rules,
  the worker on the verifier's inputs).
- `pnpm --filter @am/skill-leak-scan typecheck` and the root `pnpm typecheck`: exit 0.
- **Verifier dry run with Docker** (29.1.3, buildx; `VERIFIER_PUSH_REPOSITORY` unset, no `.env`
  loaded): `node services/verifier/src/cli.ts skills/leak-scan --dry-run --out <scratch>` prints
  **`verified`**, exit 0: evidence `[]`, build ok, template ok (network `none`, mode `run` =
  `node /app/src/cli.ts --in /in --out /out`), run ok (exit 0, 0 network attempts, `report.json`
  598 bytes), `manifestHash 0x699c494b…c3c9`, `packageHash 0x501ba556…37a3`, local worker digest
  `9f7e6f28…4d83`, build inputs hash `0xac522793…7979`, `imageId` null (no push, no machine template).
- gitleaks 8.30.1 with the verifier's settings (`[extend] useDefault = true`) on `src/` and on the
  whole package: 0 findings. The verifier's own text rules and built-in secret patterns
  (`analyseText`, `analysePackageJson`, `scanSecrets`) on `package.json` and `src/`: 0 findings.
- Repo tests that read every skill's gate config: `packages/cli` `test/timeoutChain.test.ts` (17
  passed) and `enclave/skill-base` `test/supervisor.test.ts` (17 passed).
- Measured (Mac, Node 25, other work running): a 7.8 MB JSON bundle of 200 files, 0.2 to 0.6 s,
  125 MB at most; seven 1 MB files where every line is a finding (315 000 findings), 1.6 s of CPU,
  252 MB at most (216 MB with the heap held to 96 MB).

## Libraries

None added. The worker uses Node's built-in modules only (`node:fs/promises`, `node:path`,
`node:util`, `Buffer`, `TextDecoder`); the tests use the workspace's Vitest and the template's
workspace packages (`@am/sdk`, `@am/verifier`, `@am/skill-base`, `@am/ops`).

## Decisions to check

1. **The id `leak-scan`** (the I4 name rule refuses `secret-scan`). Tool `findLeaks`, inputs
   `files` and `scope`, output `report`.
2. **`mediaTypes: ["text/*", "application/json"]`**, not `text/*` alone: in today's table `.json` is
   `application/json`, outside the `text/` family, and JSON files hold keys (service account
   files, `appsettings.json`) and carry the bundle. Drop it if the team wants exactly `text/*`.
3. **The input is named `files`**, so that the gate writes `files-<n><ext>` as the platform lane's CLI
   mapping expects. The report names a plain file by that name (`findings[].file`,
   `skipped[].file`, `inputs[].file`); a bundle's entries by their relative paths.
4. **Bundles kept** for a folder over 20 files (the schema's `maxCount` stops at 20): a JSON map of
   paths to texts, `{"files": …}`, a list of `{path, text}`, or `tail -n +1` text; up to 200 files
   scanned. A JSON map counts as a bundle only when most keys look like paths and a text holds a
   line break, so a settings file (`{"db.password": "…"}`) is scanned as one file.
5. **Masking:** only the format's public prefix is shown (`AKIA`, `ghp_`, `sk_live_`, `302e`, a key
   block's first line); the rest is a fixed `****` (the length is not shown); every other place of
   the value on the line is masked too; `secret` numbers the distinct values (no hash of them).
6. **Confidence:** provider formats, key blocks, Hedera DER keys, hex keys after a private key's name
   and seed phrases are high; JWT, encrypted key blocks, connection-string passwords and
   `KEY/SECRET/TOKEN/PASSWORD` assignments medium; other random strings in assignments low.
7. **The request (`scope`)** only narrows the scan, and only with words after an include or skip
   word that match a path (English and French words); words that match nothing are listed in
   `scope.unmatched` (10 at most, path characters only): they are the person's own words. For files
   sent one by one the worker sees only the gate's names, so the request filters by extension.
8. **Limits:** 200 files scanned, 1 MiB per file (`too-large`), 1 000 findings listed (all
   counted), 200 skipped files listed, the report under 1.9 MB (the gate's limit is 2 MiB),
   `summary.truncated` says when something was cut. Binary = not UTF-8 or a NUL byte.
9. **The machine:** 512 MB of memory instead of the template's 256 (252 MB measured on the worst
   input); `/in` 16m, because 8 000 000 bytes of inputs plus the job would overflow the template's
   8m; the template's times (30 s per command, 120 s per call, 4 waiting) pass the timeout chain.
10. Version `1.0.0`; `maxTotalBytes` 8 000 000 (decimal, "about 8 MB" of the brief).

## Requests to the lead

- **To deploy:** the official dry run (with the push), then publish, set the status, `allowImage`,
  and run the machine with `machine/compose.example.json`'s limits (`memory 512m`, `cpus 0.5`,
  `pids 64`, `inSize 16m`, `outSize 8m`), no `workerEnv`, `machine/gate.json` as it is; then put
  the verifier's image in `manifest.json`'s `image`.
- **The platform lane:** a media type the manifest accepts (`text/*`) still needs an entry in the gate's
  `EXTENSIONS` table (`enclave/skill-base/src/inputs.ts`), or the gate refuses the file before
  payment ("not supported by the gate"). The CLI's mapping should rewrite `files-<n><ext>` in
  `findings[].file`, `skipped[].file` and `inputs[].file`, and leave a bundle's relative paths as
  they are.
- If the schema's `maxCount` is raised above 20, the worker's `MAX_INPUT_FILES` and the manifest
  change together (a new version).
- Not touched (outside my folder): the pages that say the market has two skills (`docs/creators.md`,
  the site).

## Blockers

None.
