# 2026-12-05, coding agent "installerfix" (the hosted installer, spotless)

- **Asked:** JB (5/12, 23 h): "speed and a spotless result". Check and fix each of the 9 findings on the
  hosted installer (`front/public/install.sh`), which no skeptic had checked yet. Keep the art, the question
  (OpenCode by default), the per-user OpenCode install, the terminal's own device, the start folder, the system
  detection and POSIX sh. Specs: spec S3 (`docs/specs/S3-*.md`) § 1 (init). Earlier lane:
  `2026-12-05-oneshot.md`.
- **Branch:** `fix/installer-review`, from `main` at `96e09c1` (PR #124). Not pushed.

## Files written

- `front/public/install.sh`: the fixes below.
- `packages/cli/test/oneShot.test.ts`: the installer is now run for real, offline. Its PATH holds stub git,
  npx, node and assistants plus links to the few system tools it uses, so no real git, node, npm or assistant
  is ever reached and nothing is downloaded. The cases:
  - with no terminal (a detached session);
  - in a terminal made by script(1), fed through a shell pipe that stays open.
- `README.md` ("How to try it") and `packages/cli/README.md` ("One line, from a fresh clone"): the OpenCode
  wording, the Node versions, the two launchers, the PATH line, and what happens with no terminal.

## The findings, checked against the script first

All 9 are real. Each was checked by reading the script, and most were also run with stubs.

1. **No terminal: the default (OpenCode) could never start** (major). Real: `term=/dev/tty` and then
   `exec … <"$term"` fails with no controlling terminal. Fixed:
   - the terminal is detected once, before any download (`(exec </dev/tty)`);
   - with no assistant named, the line installs only (`CLIENT=none`, no OpenCode auto-install) and says so;
   - with one named, it installs, then ends with exit 0 and "run '…/sealy opencode' in a terminal";
   - the ending never `exec`s on a device that does not open.
2. **A failed dependency install had no message** (major). Real: `pnpm --help` says the silent reporter
   prints "not even fatal errors". Fixed:
   - `--loglevel=error`;
   - `|| die "installing the dependencies failed (see above): run this line again"`;
   - also `--config.confirm-modules-purge=false`, so a later run on an old `node_modules` does not abort
     for lack of a terminal (pnpm 10.26.2 accepts it, checked offline).
3. **Only `sealy` existed, but the CLI prints `sealcell`** (major). Real: init's "Next" block, the cap hint
   and the bridge's refusal all name `sealcell`. Fixed:
   - the same launcher is also written as `~/.local/bin/sealcell`;
   - when `~/.local/bin` is not on PATH, the installer prints the full path and the `export PATH=…` line,
     and its later messages use the full path.
4. **The device with stderr sent away, and a device that does not open** (minor). Real, by reading. Fixed as
   proposed, in this order:
   1. the device from stderr, else from stdout (kept as fd 3), else from `ps -o tty= -p $$`;
   2. the same filter on the name;
   3. if that device does not open for reading, `/dev/tty`;
   4. if `/dev/tty` does not open either, the no-terminal ending.
   Checked on macOS (script(1)) and in a Linux container (dash, `/dev/pts/0`), with stderr, and with both
   stderr and stdout, sent to `/dev/null`. The `su` case (the device does not open) was not reproduced: root
   in the container bypasses the mode. The code path is the one-line `(exec <"$term") || term=/dev/tty`.
5. **The tests could not fail on the question** (minor). Real: the question went only to `/dev/tty`, and the
   old test ran with no terminal. Fixed by the script(1) cases:
   - the question appears only when no assistant is named;
   - "2" starts Claude Code, in the start folder (whose name has a space), with stdin on
     `/dev/ttys*` or `/dev/pts/*`;
   - the same with `2>/dev/null` and with `>/dev/null 2>&1`.
   Mutations checked by hand, each caught:
   - the answer ignored;
   - the question always asked;
   - the ps fallback removed;
   - `cd "$HERE"` removed;
   - the `sealcell` launcher left empty.
6. **init failing ended with no message of the installer's own** (minor). Real (`set -e`). Fixed:
   `|| die "your Hedera account is not ready yet (see above): get HBAR as shown, then run this same line again; nothing is lost"`.
7. **Node 23.0 to 23.5 passed the check** (minor). Real. The check is now done in the shell from
   `node --version` (22.18+, or 23.6+ in the 23 line), so the test can give a stub version. The message says
   "Node.js 22.18 or later (23.6 or later in the 23 line)".
8. **The launcher ran whatever `node` is on PATH** (minor). Real. The launcher now pins the absolute path
   of the node checked at install, and falls back to `node` on PATH only if that file is gone.
9. **"OpenCode talks only to the sealed bridge"** (minor). Real (rehearsal C4). The installer's question
   and both READMEs now say "open source; its model calls go only to the sealed bridge". The READMEs add
   that OpenCode itself may still check the npm registry and its model list, with no prompt in them. A
   test keeps the three in step.

One more, found while fixing: under `curl | sh` a child that reads its input would eat the rest of the
script. git, npm, npx/pnpm, `node --version` and `init` now get `</dev/null`; none of them needs input.

## Tests run

- `pnpm --filter @am/cli typecheck`: clean.
- `packages/cli`: `vitest run`, **46 files, 458 tests passed**. Among them, `test/oneShot.test.ts` has 13
  tests: 5 about the text, 8 that run the installer (2 of them in a terminal).
- `ops`: `vitest run test/supplyChain.test.ts`, **9 passed**.
- `sh -n` and `dash -n` on the installer: clean. The installer was also run in `node:24-bookworm` with
  `--network none` and stubs: the 4 terminal cases and the 2 no-terminal cases behave as on macOS.

No new library. script(1) is the system's: BSD on macOS, util-linux on Linux. The terminal tests are skipped
when it is missing.

## Decisions to check

- With no terminal and no assistant named, the line installs only, instead of choosing OpenCode. A line
  that names an assistant with no terminal still installs everything, then says to start it in a terminal
  (exit 0).
- The launcher pins the node checked at install. After `nvm uninstall` of that version it falls back to
  `node` on PATH, which may be too old: the CLI then fails on the `.ts` file, as before.
- `--config.confirm-modules-purge=false`: pnpm then replaces an incompatible `node_modules` in `~/.sealy/app`
  without asking. That folder is ours.

## Requests to the lead

- Optional (not in this lane's files): set `OPENCODE_DISABLE_AUTOUPDATE=1` and
  `OPENCODE_DISABLE_MODELS_FETCH=1` in `openCodeEnv` (`packages/cli/src/commands/opencode.ts`). OpenCode
  would then stop checking npm and its model catalogue, and the READMEs could drop their caveat.
- The site serves `front/public/install.sh`: redeploy the front after the merge, so that the live
  `/install.sh` is this one.

## Blockers

None.
