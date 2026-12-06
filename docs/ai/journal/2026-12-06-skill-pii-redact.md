# 2026-12-06, coding agent "skill-pii-redact" (a third small sealed skill: mask personal data)

- **Asked:** JB (6/12, 01:35), through the lead: the market shows only `video-cut` and
  `trapped-demo`; add small, useful, deterministic skills published by the team (the creator of
  `video-cut`'s manifest), **verified** by our verifier, built from the template with the generic
  driver (`enclave/skill-base/src/drivers/single.ts`), no gate change. This one, `pii-redact`:
  mask e-mails, phone numbers (international and French at least), IBANs (checksum), card numbers
  (Luhn), IPv4 addresses, French social security numbers and the names the person gives, in up to
  20 text or markdown files (about 4 MB); a label per value (`[EMAIL 1]`, the same value always
  the same label) and a `report.json` of counts, never a value; 0.02 USDC. Rules:
  [`docs/creators.md`](../../creators.md) § 3, § 5, § 6.
  **Lead, during the run:** declare the files input as `["text/*"]` (a platform lane adds CSV,
  YAML, HTML, XML, logs, code… to the sdk table and the gate), and give each redacted file back
  under its input's gate name (the CLI maps the names back to the real paths). Done.
- **Branch:** `feat/skill-pii-redact`, from `main` at `d910164`. One commit. Not pushed, nothing
  published, deployed or signed; the repository's `.env` never read.

## Files written

- `skills/pii-redact/` (from `node skills/_template/scripts/new-skill.ts pii-redact`):
  - `manifest.json`: id `pii-redact`, version `1.0.0`, summary (117 characters, passes
    `checkSummary`): "Masks e-mails, phones, IBANs, card numbers, IPs, French social security
    numbers and the names you list in text files."; tool `redact_documents`, inputs `documents`
    (files, `text/*`, 20 at most, 4,194,304 bytes in all) and `instruction` (text, 500 characters:
    the first text input, which receives the person's request from `skill_run`), outputs
    `redacted` and `report` (both `application/json`); `permissions.network: "none"`,
    `maxInputBytes` 4,194,304; price `0.02`; split 8500/1000/500; creator `0.0.11735545` /
    `0x1082…560f` (copied from `video-cut`); `image` left as the template's placeholder.
  - `src/validate.ts` (Luhn and the card schemes' first digits and lengths, IBAN mod-97 with each
    registry country's length, the NIR key with 2A/2B), `src/detect.ts` (the patterns and their
    canonical values), `src/fold.ts` (case and accents removed, with a map back to the original
    positions), `src/people.ts` (names from the request, and their forms in the documents),
    `src/redact.ts` (precedence, labels, report), `src/job.ts` and `src/cli.ts` (from the template:
    1 to 20 files, a byte budget in all, UTF-8, two outputs, a 16 MiB cap on the result).
    `src/count.ts` removed; the package's export is `src/redact.ts`.
  - `machine/gate.json` (driver `single`, mode `run`; `redacted.json` 16 MiB, `report.json` 64 KB;
    30 s per command, 120 s per call), `machine/compose.example.json` (the template's limits but
    `outSize` 24m), `machine/README.md`, `README.md` (what it masks, inputs and outputs, an example
    checked byte for byte, limits).
  - Tests: `test/detect.test.ts`, `test/people.test.ts`, `test/worker.test.ts` (replaces the
    template's); `test/package.test.ts`, `test/checks.ts`, `test/names.ts` kept as they are.
- `pnpm-lock.yaml`: the new package's importer only.
- This journal.

## How it works (the choices in the code)

- **Detectors**, each on the whole text, then kept in this precedence where two overlap: e-mail,
  IBAN, social security number, card, phone, IPv4, then names (an e-mail holding a name stays one
  e-mail; the digits of an IBAN never become a phone). Every pattern starts behind a lookbehind on
  its own characters and has bounded repetitions: linear on long runs (tested: 3 MB of letters,
  digits and separators in well under 5 s).
- **Checks:** a card is 13 to 19 digits that pass Luhn **and** start like a card scheme with that
  scheme's length (so a SIRET or an IMEI, Luhn by design, is not a card); an IBAN has its country's
  exact length (the walk stops there: `FR76… 189 EUR` stops before `EUR`) and mod-97; a NIR has
  its key. A card run that holds more than a card (`réf. 12 4111…`, `4111… 123`) is cut at its
  groups. An international phone number that runs into another number is cut at a group too.
- **Labels:** one counter per kind, numbered by first appearance across the files of the call
  (file 1 first); a value's identity is its canonical form: e-mail in lower case, phone in E.164
  (`06 12 34 56 78` and `+33 (0)6 12 34 56 78` are both `+33612345678`), IBAN and NIR compact in
  upper case, card digits, a name by person.
- **Names:** from the request, quoted phrases, runs of two capitalized words or more (particles
  kept, titles and initials left out), and single capitalized words only right after a word that
  asks to hide names (`hide`, `mask`, `names`, `cacher`, `masquer`, `noms`…), through a list.
  Common English and French words are never names, so an ordinary request gives none (tested on
  the verifier's `"Test input."`, `""`, `"Redact contract.md and notes.txt before I send them to
  the lawyer"`…: the output is then the same as with no request). In the documents: each name
  whole (case, accents, spaces, hyphens, line breaks ignored; composed or decomposed Unicode), a
  two-word name reversed, and each word of a 2- or 3-word name (3 letters or more, not common)
  alone **when capitalized**.
- **Output:** a skill returns a fixed list of output files and the gate never gives the worker
  the caller's names, so `redacted.json` is `{ "v": 1, "files": [{ "position", "file", "text" }] }`,
  `file` being the input's gate name exactly as `job.json` gives it (`documents-1.md` today,
  `files-1.csv` if the gate names them so: tested), `position` its place in the call. No media
  type per file: with `text/*` the worker cannot know it, the gate name's extension says it.
  `report.json`: per file and in all, the labels written by kind, the distinct values by kind,
  and for each name given (by its position in the request) its label and how often it was found,
  never the name. The worker's own output is one line of counts.

## Tests and checks

- `pnpm --filter @am/skill-pii-redact test`: **84 passed** (4 files: `detect` 18, `people` 25,
  `worker` 32, `package` 9). `test/package.test.ts` (kept as it is) says **`verified`**: no
  evidence, the worker runs on the verifier's test input and writes both outputs.
- `pnpm typecheck` (root): exit 0, no error (24 packages).
- The verifier's own rule and secret functions (`services/verifier/src/rules.ts`, `secrets.ts`) on
  `package.json` and `src/`: 0 findings; `gitleaks detect` on `src/`: no leaks. (A first draft
  had a doc comment quoting a word between backticks that the `http-library` rule reads as a
  library name: reworded.)
- **The verifier's dry run, with Docker 29.1.3 and buildx, without `VERIFIER_PUSH_REPOSITORY`**:
  `node services/verifier/src/cli.ts skills/pii-redact --dry-run --out <scratchpad>/skills-dry/pii-redact`
  printed **`verified`** (exit 0): evidence `[]`, Dockerfile `package`, network `none`, run exit 0,
  0 network attempts, outputs `redacted.json` (200 bytes) and `report.json` (530 bytes);
  `onchain: { refused: "verified needs the measured imageId (push the image and give the machine
  template)" }`, as expected without a push. Local worker image `sha256:592ca4ed…caff1`, package
  hash `0x3f5e1f76…2237`, build inputs `0x0783ba55…ec6c` (the lead's official run pushes and gives
  the image that goes in the manifest).
- **Measured in the pinned image** (`node:24.23.0-trixie-slim`, no network, read-only, user 10001,
  half a CPU, 64 processes): 4 MiB in 20 files with 160,839 values masked, 1.8 s wall (0.3 s of it
  the container start) at 256 MB; one 4 MiB file of accented text with 141,695 names, 1.4 s; both
  pass at 128 MB. So the template's 256 MB, half a CPU and 30 s per command are kept.

Libraries: none added. The worker uses Node's built-in modules only; the package's dev
dependencies are the template's workspace packages (Vitest 5.1.2 and TypeScript 7.0.2 from the
root).

## Decisions to check

1. **One JSON bundle for the redacted files** (above): forced by the fixed output list and the
   gate's renaming. The CLI (or the person's agent) writes each `text` back under the real path
   of the file whose gate name is `file`. If the platform lane prefers another shape, it is one
   function (`redactDocuments`) and one test file.
2. **UTF-8 only.** With `text/*`, a CSV saved by Excel as Windows-1252, or a UTF-16 file, is
   refused (exit 2, not charged). A fallback (UTF-16 by its byte order mark, else Windows-1252,
   with the encoding named in the entry) is about ten lines if wanted.
3. **The French social security number's label is `[SSN n]`** (understood in English; the README
   says NIR). `[NIR n]` is a one-word change.
4. **Words of a name alone when capitalized:** catches `M. Dupont` and `Bonjour Martin`, at the
   price of masking too much at times (`Saint-Martin`, another person named Martin). Documented.
   Names need capitals or quotes in the request; a two-capitalized-word place in a request
   (`New York`) is taken as a name.
5. **Cards need a scheme's first digits and length** on top of Luhn; phones are French, North
   American national, or any number written with `+` (8 to 15 digits); IPv4 only; a NIR only with
   its key. A version that is also a valid IPv4 address (`1.2.3.4`) is masked.
6. **Limits:** result capped at 16 MiB (the gate's `maxBytes`; beyond, the worker refuses, exit 2),
   compose `outSize` 24m, `inSize` 8m; version `1.0.0` (the template says 0.1.0).

## Requests to the lead

- To deploy: the official dry run (push), then publish, verify, allow the image and admit the
  machine. Machine size: the template's (256 MB, 0.5 CPU, 64 processes); compose example fields:
  `name` `sealcell-pii-redact`, `imageVersion` `0.1.0`, `manifest` `skills/pii-redact/manifest.json`,
  `limits` `{ memory 256m, cpus 0.5, pids 64, inSize 8m, outSize 24m }`, and the four TODOs
  (`enclaveRegistry`, `skillRegistry`, `gateImage`, `workerImage`).
- With `text/*`, only `.txt`, `.md` and `.vtt` reach the skill until the platform lane's table
  lands in the sdk (`SKILL_FILE_MEDIA_TYPES`, which `skill_run` uses) and the gate (`EXTENSIONS`).
  The worker needs no change for it (any safe name, any extension).

## Blockers

None.
