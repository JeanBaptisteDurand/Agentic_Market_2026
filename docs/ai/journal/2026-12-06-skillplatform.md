# 2026-12-06 — lane "skillplatform": skills take code, CSV and config files, and whole folders

**Asked:** let sealed skills take code, data and config files (`.ts`, `.sol`, `.csv`, `.env`,
`Dockerfile`…) and let `skill_run` / `skill run` take a whole folder, with a local mapping from the
gate's file names to the person's paths (brief of the lead, 6/12, for the four new skills
`secret-scan`, `pii-redact`, `trade-pnl`, `solidity-check`; spec S5 § 1 and § 2, S3 § 3; I4).

## Files written

- `packages/sdk/src/contracts/skillManifest.ts`: 45 extensions added to `SKILL_FILE_MEDIA_TYPES`
  (all `text/...`), `SKILL_FILE_NAME_MEDIA_TYPES` (`.env`, `Dockerfile`, `Containerfile`,
  `Makefile`, `GNUmakefile`), `SKILL_FILE_NAME_PREFIX_MEDIA_TYPES` (`.env.`, `Dockerfile.`),
  `skillFileMediaType(baseName)` and `skillFileExtension(mediaType)` (the first extension listed: the
  gate's). Every existing entry kept, in place.
- `packages/sdk/test/skillFileTypes.test.ts` (new, 5 tests).
- `enclave/skill-base/src/inputs.ts`: the gate's `EXTENSIONS` gets the 31 new media types; the
  lookup uses `Object.hasOwn` (a prototype key can never pass). Decoding, sizes and naming
  (`<input>-<n><ext>`) unchanged.
- `enclave/skill-base/test/textInputs.test.ts` (new, 7 tests): every old type kept, every new type
  gets its extension, the gate's table agrees with the sdk's for every type, `text/plain` alone still
  refuses `text/x-python`.
- `packages/cli/src/mcp/skills.ts`: `mediaTypeOfFile` (extension or whole name), folder expansion in
  `collectRunInputs` (`walkFolder`, `SKIPPED_FOLDERS`, `FOLDER_LIMITS`, `leftOutNote`), the result's
  `sent` mapping and `leftOut` notes, one sentence in the message. Files given by their path are
  checked exactly as before.
- `packages/cli/test/skills.test.ts`: one new `describe` (10 tests) at the end; two imports widened.
- `docs/creators.md` § 5 (the full table, the gate's extensions, folders), `docs/contracts/skill-machine.md`
  (the gate's naming, what `skill_run` sends for a folder, the mapping).

## Tests

- `pnpm typecheck` (root, every package): exit 0.
- `packages/sdk`: 52 files passed, 1 skipped; 440 tests passed, 6 skipped.
- `enclave/skill-base`: 19 files passed, 1 skipped; 142 tests passed, 5 skipped.
- `packages/cli`: 48 files, 477 tests passed.
- `services/verifier`: 7 files passed, 1 skipped; 85 tests passed, 2 skipped.
- Note: run **at the same time**, skill-base and the verifier had 3 timing / Docker failures each
  (`plan.test.ts`, `videoCut.test.ts`; `reuse`, `units`, `verify`); each file passes alone and both
  suites pass in full when run one after the other. Not touched by this lane.

No new library.

## Decisions to check

1. **Gate extensions of the name-known files:** `text/x-dotenv` → `.env` (brief), `text/x-dockerfile`
   → `.dockerfile`, `text/x-makefile` → `.mk` (the brief gave none). The sdk table lists `.env`,
   `.dockerfile`, `.mk` as extensions too, so `prod.env`, `api.dockerfile` and `rules.mk` are known.
2. **Order of the lookup:** the whole name first (case ignored), then the extension, then the
   prefixes `.env.` and `Dockerfile.`: `.env.local` is `text/x-dotenv`, `.env.json` is JSON. Beyond the
   brief: `Containerfile`, `GNUmakefile`, `Dockerfile.*`, `*.env`, `*.dockerfile`, `*.mk`.
3. **`.env` files of a folder go only to a skill whose manifest names `text/x-dotenv` itself**
   (`text/*` is not enough: they hold secrets, and a folder is easy to give without thinking). A
   `.env` given by its own path goes to any skill that accepts its type (`text/*` included).
4. **Caps:** `maxCount` stops the folder; for bytes, a file that does not fit is left out and the walk
   goes on (a smaller file after it still goes), so one big generated file does not hide a whole repo.
   The global `permissions.maxInputBytes` is respected too. Files given by their path get the room
   first (and are refused as before when they do not fit); folders fill what is left, in the order
   given; the same real file is never sent twice from folders.
5. **Binary test** (NUL byte in the first 8 KB) only for text types (`text/*`, JSON, SRT): a folder of
   clips for video-cut still works.
6. **Names sent:** a file from a folder is sent under the gate's own name (`<input>-<n><ext>`): no
   path and no file name of the person leaves the workstation. A file given by its path still sends
   its base name, as before (the gate ignores it; the existing tests pin it). Could switch to the
   gate's name too.
7. **The mapping and I4:** `sent` shows the gate's name with the manifest's input name only when that
   name is one of our plain words (`files`, `file`, `inputs`, `input`, `documents`, `docs`, `data`,
   `code`, `sources`); otherwise `<input>-3.ts`. The existing I4 test (no creator word in any result)
   holds by construction. The local paths are the ones the person gave, joined with the folder's
   relative paths.
8. **Walk bounds:** 20 000 entries and 32 levels per folder input; links never followed (counted);
   the config folder never entered (a folder that is, or is inside, the config folder is refused as
   before). Skipped folders: `.git .hg .svn .worktrees node_modules bower_components vendor Pods dist
   build out target coverage DerivedData .next .nuxt .svelte-kit .output .vercel .turbo .cache
   .parcel-cache .gradle .terraform __pycache__ .venv venv .tox .mypy_cache .pytest_cache .ruff_cache
   .idea`.

## Requests to the lead

1. **Rebuild the gate image** (the new `EXTENSIONS`) and **republish the CLI** (dotfiles, folders,
   mapping): an old gate answers `400 media type … is not supported by the gate` (not charged); an old
   CLI refuses `.ts` locally ("is not one of").
2. `packages/cli/src/mcp/server.ts` (not this lane): say folders are welcome, e.g. `files`: "Paths of
   files or folders for the skill's first files input (file_1 in its SKILL.md); a folder is expanded
   here, without .git, node_modules, builds and binary files"; and in `packages/cli/src/main.ts` the
   usage `run <id> --file <path or folder>`. In the tool description, one sentence: "The result's
   `sent` maps the names the skill saw (files-3.ts) to your paths."
3. `packages/cli/src/mcp/neutralNames.ts` `extensionOf` (output file names, and the output line of
   `SKILL.md`) takes the **last** extension listed for a media type: an output declared
   `text/x-typescript` would be written `.cts`, `text/x-c` `.h`, `text/yaml` `.yml`,
   `text/x-shellscript` `.zsh`. Switching it to the sdk's `skillFileExtension` (first listed) fixes
   that, but turns a JPEG output from `.jpeg` to `.jpg` and so changes the `SKILL.md` of a skill with a
   JPEG output (reinstall asked). None of the four new skills should output code, so not urgent.
4. **Verifier, `services/verifier/src/rules.ts:69` (`dotenv-file`)** flags any quoted string ending in
   `.env` (`".env"`, `'.env.local'`). A skill that takes `text/x-dotenv` and recognises its
   `/in/files-<n>.env` with such a literal (secret-scan) will be **flagged** ("reads a .env file").
   Either the rule exempts a bare extension literal / names under `/in`, or secret-scan is told.
5. `docs/contracts/README.md:75` says the table is "the extensions `skill_run` can upload": now also
   whole names (`.env`, `Dockerfile`, `Makefile`).

## For the four skill builders (manifests)

- `secret-scan`: `"mediaTypes": ["text/*", "text/x-dotenv", "application/json"]` (`text/x-dotenv`
  named so `.env` files of a folder are sent; JSON is not in `text/*`). Mind request 4.
- `pii-redact`: `["text/*"]` (+ `"application/json"` for JSON); `.env` files of a folder are not sent
  to it unless it names `text/x-dotenv`.
- `trade-pnl`: `["text/csv", "text/tab-separated-values"]` (or `["text/*"]`).
- `solidity-check`: `["text/x-solidity"]`.
- Name the files input `files` (or `code`, `data`, `documents`…) so the person's mapping reads
  `files-3.ts`; `maxCount` ≤ 20, `maxTotalBytes` and `permissions.maxInputBytes` ≤ 100 MB.
- In `/in`, the extension is the first one listed for the type: `.ts` (for `.tsx .mts .cts` too),
  `.js` (`.jsx .mjs .cjs`), `.c` (`.h`), `.cpp` (`.cc .hpp`), `.sh` (`.bash .zsh`), `.yaml` (`.yml`),
  `.ini` (`.cfg .conf`), `.html` (`.htm`), `.env` (every dotenv), `.dockerfile`, `.mk`.

## Blockers

None.
