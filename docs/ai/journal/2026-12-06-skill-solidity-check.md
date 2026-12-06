# 2026-12-06, coding agent "skill-solidity-check" (a sealed Solidity pre-audit skill)

- **Asked:** JB (6/12, 01:35), through the lead: three small, useful, deterministic sealed skills
  published by the team (same creator as `video-cut`), verified by our verifier, made from the
  template with the generic driver (`enclave/skill-base/src/drivers/single.ts`), no gate change.
  This one: `solidity-check`, a security pre-audit of Solidity code (up to 50 sources, about 4 MB),
  deterministic checks with id, severity, file and line, a one-line explanation and the usual fix;
  a light tokenizer (comments and strings removed first), not regular expressions on raw text;
  `report.json`; "a pre-audit, not a professional audit" said plainly; 0.03 USDC. Rules:
  `docs/creators.md` § 3, § 5, § 6; `skills/_template/README.md`.
- **Mid-task change (the lead, 6/12):** the files input declares `mediaTypes: ["text/*"]` (a platform
  lane adds `.sol` and other code types to the sdk's table and the gate, in the `text/` family,
  folders in `skill_run`, and the mapping of the gate's names `files-<n><ext>` back to the real
  paths, done by the CLI); findings name the gate's file and the line; any text file that parses
  as Solidity is a source, the others are skipped with a note; still `verified` with today's table.
- **Branch:** `feat/skill-solidity-check`, from `main` at `d910164`. One commit. Not pushed, nothing
  published, signed or deployed; the official dry run (with the push), the publication, the status
  and the machine are the lead's.

## What it is

`skills/solidity-check/` (made with `node skills/_template/scripts/new-skill.ts solidity-check`):

- **Manifest:** `solidity-check` 1.0.0, tool `check_solidity`; inputs `files` (files, `text/*`, 20 at
  most, 4 MiB in all) and `focus` (text, 500 characters: the person's request lands here); output
  `report` (`application/json`); `network: none`, `in/out`, `maxInputBytes` 4 MiB; price 0.03;
  split 8500/1000/500; creator `0.0.11735545` / `0x1082…560f` (`video-cut`'s); `image` left as the
  template has it. Summary (116 characters, passes `checkSummary`): "Pre-audits Solidity source files
  for common security flaws, each finding by file and line. Not a professional audit."
- **`src/solidity.ts`:** the tokenizer (comments and NatSpec removed, string literals kept as tokens
  without their text, `pragma … ;` read whole, multi-character operators, never throws on an
  unterminated comment or string) and the structural parser (contracts, abstract contracts,
  interfaces, libraries, bases, state variables, modifiers, functions with visibility, mutability,
  modifiers, parameters and body range, structs, enums, value types; old constructors and
  fallbacks); `maskLines` (comments blanked, strings shortened to `"…"`) for the quoted code.
- **`src/checks.ts`:** 17 check ids: `tx-origin-auth` (high), `tx-origin-eoa-only` (low),
  `reentrancy` (high for a low-level call or delegatecall, medium for a contract call, low for
  `transfer`/`send` of ether), `unchecked-call` (medium), `delegatecall-controlled` (high),
  `delegatecall-target` (info), `selfdestruct` (high when any caller reaches it, else medium),
  `missing-access-control` (medium, "to review"), `floating-pragma` (low), `old-compiler` (medium),
  `arithmetic-no-overflow-check` (medium, one per function, before 0.8), `unchecked-block` (low, info
  for a counter), `weak-randomness` (high), `uninitialized-storage` (high, before 0.5),
  `missing-event` (low, owner/admin/fee changes), `hardcoded-address` (info), `missing-pragma`
  (info). Per-function facts: locals and storage pointers, state writes (assignments, `++`/`--`,
  `delete`, `push`/`pop`, through storage pointers), external interactions with the base's type
  (state variable, parameter, local, cast, index), statements, calls; inheritance across the files
  of the call; the pragma read as a version range (lowest version allowed, floating or pinned;
  `>0.7.6` means 0.8.0).
- **`src/sources.ts`:** a file is one source (named by its gate name), a `// File: <path>.sol` bundle
  (Hardhat's `// File <path>` too), or a Solidity standard JSON input sent as text (Hardhat
  build-info too); paths cleaned (hidden characters removed); dependencies and tests are read for
  their names only: by path (`@…/`, `node_modules/`, `lib/`, `forge-std/`, `.deps/`, `*.t.sol`,
  `*.s.sol`, `test/`, `script/`) or, for a plain file, by content (imports `forge-std/` or `ds-test/`;
  the `// OpenZeppelin Contracts` header).
- **`src/audit.ts`:** the report: `v`, `kind: "solidity-pre-audit"`, `notice` (pre-audit, not a
  professional audit, limits, "no finding does not mean safe"), `counts`, `findings` (sorted by
  severity, then focus, file order, line; at most 1,000, `omitted`), `files.read` / `files.skipped`
  (300 listed, `skippedOmitted`), `focus`, `checks`. 50 sources checked per call. Deterministic.
  The request only marks and orders (`focus: true`), never removes a finding; naming a dependency or
  a test (path or contract) checks it.
- **`src/job.ts`, `src/cli.ts`:** `/in/job.json` `{ "files": [...], "focus": "…" }`, 1 to 20 plain
  files under one 4 MiB budget; a file that is not UTF-8 is skipped (exit 0); malformed job, a link,
  a folder, over the limits → exit 2 (not charged); never writes over a file in `/out` (exit 1).
- **`machine/gate.json`:** driver `single`, mode `run`, `report.json` up to 4 MiB, 30 s per command,
  120 s per call, net split. **`machine/compose.example.json`:** `sealcell-solidity-check`,
  `imageVersion` 1.0.0, limits memory 256m, 0.5 CPU, 64 processes, `/in` and `/out` 16m each, the
  template's TODOs (registries, gate image, worker image).
- **`README.md`** (what it does, inputs, the three file forms, output with an example, the checks,
  the limits, a local try, the machine size), `machine/README.md` updated.
- **Tests:** `test/solidity.test.ts` (tokenizer, masking, parser, pragma), `test/rules.test.ts`
  (each check on small realistic contracts, the safe form of each, commented and quoted code never
  flagged, the three fixtures exactly), `test/report.test.ts` (the input forms, gate names,
  dependencies and tests by path and by content, limits, focus, determinism, this repository's
  `contracts/` read-only), `test/worker.test.ts` (the command on real folders: gate names
  `files-<n>.sol`, a standard JSON input as text, the verifier's markdown sample, refusals);
  fixtures `test/fixtures/vulnerable/Vault.sol`, `vulnerable/OldToken.sol`, `safe/SafeVault.sol`.
  `test/checks.ts`, `test/names.ts`, `test/package.test.ts`, the `Dockerfile` and `.dockerignore`
  are the template's, unchanged.

## Results

- `pnpm --filter @am/skill-solidity-check test`: **93 passed** (5 files), offline, no key;
  `test/package.test.ts` says **verified** (manifest, `SKILL.md`, gate, compose I3/I13/I14,
  Dockerfile rules, the worker on the verifier's own inputs).
- Root `pnpm typecheck`: green.
- **Verifier dry run** (Docker 29.1.3, buildx 0.30.1; `VERIFIER_PUSH_REPOSITORY` unset; no `.env`):
  `node services/verifier/src/cli.ts skills/solidity-check --dry-run --out <scratchpad>` printed
  **`verified`**: build ok, template ok (`dockerfile: package`, `network: none`), run without network
  exit 0, 0 network attempts, `report.json` written, evidence `[]`. `packageHash`
  `0x819214083e68b5367ea6286e7cdaab8f03e918c6f2068e196b5c05e118f5d70a`; the only note:
  "imageId not computed: no machine template configured" (expected without the push and the
  machine template), and the on-chain step refused for the same reason.
- **This repository's contracts** (`contracts/src`, 17 files, plus `contracts/test` skipped as tests):
  0 high, 1 medium to review (`EnclaveRegistry.answerValidation`, documented "anyone can call it"),
  17 low (`^0.8.28` floating pragmas). The first runs gave 9 mediums; 8 were false alarms, fixed:
  calls to `view` functions (STATICCALL), a contract just created with `new`, signature/attestation
  checks (`Eip712.recover`, `verifyAndAttestOnChain`), and `_onlyActiveAgent()`.
- **Size:** 4 MiB inputs (628 sources, 50 checked; a JSON input and a bundle): 0.2 s on a laptop. In
  the built worker image (linux/amd64, network none): completes at 256m and 160m memory limits,
  killed at 128m. So the template's 256m is kept.

## Libraries and versions

None added: Node's built-in modules only (the image's Node 24.23.0; Node 25.2.1 locally). Vitest
5.1.2 and the workspace's TypeScript for the tests and the typecheck.

## Decisions to check

1. **Input name `files` and `text/*`** (the lead's message), so the gate's names are literally
   `files-<n><ext>`. `maxCount` is 20: the sdk schema's maximum, below the brief's "up to 50 files".
   More files travel in one text file: a `// File: <path>` bundle or a standard JSON input; 50
   sources at most are checked per call. A `.json` file is not accepted any more (`text/*` only):
   the standard JSON input works when sent as text.
2. **What is charged:** a call whose files hold no Solidity still answers (exit 0, a report listing
   them as skipped, so 0.03 USDC), because the verifier's own test input is a markdown text and must
   exit 0; only a malformed job is refused (exit 2, not charged).
3. **Report names:** plain files by their gate name (`findings[].file`, `files.read[].path` and
   `from`, `files.skipped[]`, `focus.files`), for the CLI's mapping; sources of a bundle or a JSON
   input by their own paths (the mapping must leave names it does not know unchanged).
4. **Severities and heuristics:** as in the table above and the README. Notably: a floating pragma is
   low; reentrancy through `transfer`/`send` is low; `missing-access-control` is medium and "to
   review"; using `msg.sender` (outside an `emit`) counts as per-caller logic for that check, while
   `selfdestruct`, the setter of a delegatecall target and modifiers need `msg.sender` in a
   condition; a signature or proof verification counts as an access check; project modifiers are
   judged by their body only (an empty `onlyOwner` protects nothing), unknown ones by their name.
5. **Dependencies and tests are not checked by default** (named in the request, they are); for plain
   files they are recognised by content (forge-std import, OpenZeppelin header).
6. **The request never removes findings**: it marks `focus` and orders within a severity; the file of
   a focused contract is focused too.
7. Caps: 1,000 findings and 300 skipped sources listed (counted beyond); `report.json` up to 4 MiB in
   `gate.json`; version 1.0.0 everywhere.

## Requests to the lead

1. The CLI's mapping of gate names: see decision 3 (the report's fields holding gate names).
2. `maxCount` is capped at 20 by `SkillToolInputSchema`: a folder of more than 20 `.sol` files will be
   refused by `skill_run`; either raise the cap in the sdk (and the gate's checks) or say "use a
   bundle" in the CLI's message.
3. Once the platform lane's `.sol` type lands, a call with `.sol` files needs no change here (the
   tests already use `files-<n>.sol` names); worth one end-to-end run.
4. The official dry run (with the push), the publication with the creator account, the status, the
   image allowance and the machine (compose fields as `machine/compose.example.json`, 256m worker).
5. The UBC repository's journal and research notes were not touched (outside this lane).

## Blockers

None.
