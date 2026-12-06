# 2026-12-06, lane "ocfirst": OpenCode's first session after the one-line install

Asked: check whether a first OpenCode session, right after `front/public/install.sh` installs OpenCode, waits for OpenCode's own background install of `@opencode-ai/plugin` (seen during the before/after measurement), and if so fix it in the installer, best effort and never fatal. Branch `fix/opencode-first-session`, from `origin/main` at 745f319.

## What OpenCode 1.18.35 does (read in its bundled code, then seen on disk)
- Config folder: `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode` (the same folder `init` writes `opencode.json` into).
- At start, `Config.loadInstanceState` writes a `.gitignore` there (node_modules, package.json, package-lock.json, bun.lock, .gitignore), then starts a detached fiber `Npm.install(dir, {add: ["@opencode-ai/plugin@1.18.35"]})` for each config folder.
- `Npm.install` returns at once when the folder is not writable. It installs (an in-process Arborist, with the person's npm config, `ignoreScripts`, `savePrefix: ""`) when `node_modules` is missing, or when a dependency of `package.json` or the plugin is missing from the root of `package-lock.json`. Otherwise it does nothing. It never compares versions.
- The result: `node_modules/` (27 packages, 62 MB: `@opencode-ai/plugin`, `@opencode-ai/sdk`, `effect`, `zod`…), then, at the very end, `package.json` = `{"dependencies":{"@opencode-ai/plugin":"1.18.35"}}` and `package-lock.json` (lockfile 3, root name `opencode`). While it runs it holds a lock in `~/.local/state/opencode/locks/<sha1>.lock/` (`heartbeat`, `meta.json`).

## Before the fix (measured here, temporary HOMEs, fake OpenAI-compatible provider, no paid call)
The harness is in `/private/tmp/claude-501/s/345836114057/scratchpad/ocfirst/` (not committed): `npm install` of `opencode-ai@1.18.35` into the temporary HOME (7 s, cold npm cache; `opencode --version` answers `1.18.35` in about 1 s), a tiny git folder (README, `src/a.ts`, notes), and one session of 7 steps: `list`, `read`, `glob`, `read`, `grep`, `read`, then the summary.

| Run (fresh config folder) | Model answer time | Result |
|---|---|---|
| A | 300 ms | All 7 model requests came within 7.1 s, but the session ended only at **345.9 s**: the last step waited. OpenCode used about 100 % CPU (up to 123 %) and up to 2.2 GB of memory. `package.json` was never written: the install was cut when OpenCode exited, so a second start in the same HOME redid it, in 8.9 s that time. |
| B | 3 s (realistic) | Step 3, a tool step, waited **310.9 s**. The session took **336.1 s** in all. `package.json` appeared at +319 s, and the session went on at once. CPU went up to 163 % and memory to 4.1 GB. |
| B with `audit=false` in `~/.npmrc` | 3 s | 24.5 s, no wait; `package.json` at +6 s. |
| B with `npm_config_audit=false` in OpenCode's environment | 3 s | 24.4 s, no wait. |

So the wait is npm's audit step inside OpenCode's embedded Arborist, which reads the person's npm config, where `audit` is on by default. It runs CPU-bound before the install is saved, and how long depends on the machine's load:
- about 5 minutes here, while runs A and B overlapped other heavy runs;
- 6 to 8 minutes in the measurement, with three runs at once;
- 43.0 s in the review's own run on 6/12 (the same 7 steps, 3 s answers): 63.3 s in all.

So the range is from 43 s to 8 minutes. Only OpenCode 1.x does this. The review ran OpenCode 2.4.4 (the opencode.ai release) in a temporary HOME, and its config folder stayed empty.

## The fix (`front/public/install.sh`)
Only when OpenCode is the assistant, right after OpenCode is on PATH (whether we installed it or it was already there), and before the clone, a function `opencode_plugin` runs:
- If `<config folder>/node_modules/@opencode-ai/plugin` exists (or is a link), nothing happens and nothing is printed: a plugin package already there is left as it is.
- It reads `opencode --version`, for at most 30 s. Only a bare 1.x version (`1.18.35`) goes on. The other answers are handled this way:
  - OpenCode 2.x (whose answer reads `opencode v2.4.4`) and 0.x are left alone, with no line.
  - An empty answer (or one stopped at 30 s), or a 1.x answer with other characters, prints one line. The install goes on.
- With no npm, it prints one line and the install goes on.
- Otherwise it says one line and runs `npm install --prefix "<config folder>" --save-exact --ignore-scripts --no-fund --no-audit --loglevel=error "@opencode-ai/plugin@<version>"`, quietly and with input from `/dev/null`.
- A helper, `at_most`, runs each of the two commands under a timer: 30 s for the version, 90 s for npm. The timer and the command are both waited for in silence: macOS's `sh` printed "Terminated" for the stopped timer in the first end-to-end run, and that is now fixed.
- A failure or a timeout prints one line, which says that npm failed or took over 90 s, and that OpenCode may install the package itself at its first start. The install goes on.

The layout is the one OpenCode makes. Compared with OpenCode's own completed install (run B): `package.json` is byte for byte the same; `package-lock.json` has the same 33 entries at the same versions; the first two levels of `node_modules` are the same. OpenCode then skips its own install.

`README.md`, install section: one sentence says that, with OpenCode 1.x, the installer also puts the package into `~/.config/opencode` when it is not there, and why (the first session could wait up to several minutes).

## After the fix
- **The installer, end to end, the way a judge runs it, without a terminal.** Each run started from an empty HOME, with OpenCode not on PATH, against the real network (GitHub clone, npx pnpm, npm).
  - Only the CLI's `init` was skipped, by a test `node` wrapper, so no wallet, no faucet and no transaction. The rules forbid keys and transactions here, and this network's demo credit is already used.
  - Totals: 24.9 s, 30.0 s and 36.7 s with `sh install.sh opencode`, and 24.3 s with `cat install.sh | sh -s -- opencode`. Each run printed "installer exit 0".
  - The plugin step took 4.0 s, 4.2 s, 7.9 s and 3.2 s. The 7.9 s run happened while run B's OpenCode was busy.
- **The first session, the same 7 steps:** **6.0 s** with 300 ms answers (A: 345.9 s), and **26.3 s** with 3 s answers (B: 336.1 s). Both exited 0.
  - OpenCode only added `.gitignore`. `package.json`, `package-lock.json` and `node_modules` kept the installer's times, and OpenCode took no install lock.
- **The same line run again in the same HOME:** the plugin step printed nothing, and `package-lock.json` was not touched.
- **The time limit:** a copy of the script with the limit set to 2 s, and an npm that never ends, run with `sh` and with `dash`. npm got TERM at the limit, one line was printed, the install went on to "done", and there was no "Terminated" notice.

## After the review (fix pass, 6/12)
Applied:
1. **OpenCode 2.x got a false warning.** Its `--version` answer, `opencode v2.4.4` (checked here on the release binary), made the step print "OpenCode's version could not be read". Now only a bare 1.x version leads to an install; 2.x and 0.x get no line.
2. **The failure line named causes it cannot know.** It now says "npm failed or took over 90 s". Every line now says OpenCode *may* install the package itself: it does not, for example, when its folder is read-only.
3. **The size of the wait** is now given as from 43 s to 8 minutes, in the comment, the README sentence and this journal, and they say that only 1.x waits.
4. **The version read has a time limit now:** 30 s, through the same timer as npm (the helper `at_most`).
5. **Request 2 below** now lists every config folder that OpenCode 1.x installs into (read in its code: `ConfigPaths.directories`).

Measured after this pass, in temporary HOMEs, on the real network, with only `init` intercepted by a test `node` wrapper:
- **`sh install.sh opencode`, from an empty HOME:** exit 0 in 18.0 s; the plugin step took 3.0 s. The layout is OpenCode's own:
  - `package.json` is `{"dependencies":{"@opencode-ai/plugin":"1.18.35"}}`;
  - the lockfile's root is named `opencode`, with 33 entries.
- **`cat install.sh | sh -s -- opencode`:** exit 0 in 17.8 s; the plugin step took 3.0 s, with the same layout.
- **The first session in the first HOME:** OpenCode 1.18.35, the same 7 steps, 3 s answers, the local fake provider.
  - It took **22.8 s**, and every gap equals the 3 s answer time (step 3: 3.0 s).
  - `package-lock.json` was not touched, and OpenCode took no install lock.
  - Before the fix it took 63.3 s in the review's run (a 43.0 s wait at step 3) and 336.1 s in run B (a 310.9 s wait).
- **The function alone: 50 runs, 10 cases under each of 5 shells.**
  - The shells: `/bin/sh` (bash 3.2), dash, bash 5.3.9 `--posix`, ksh, and zsh as sh.
  - The cases, with version 1.18.35:
    - npm succeeding, failing, or never ending (the limit set to 2 s in a copy);
    - no npm;
    - a plugin package already there.
  - The other answers to `--version`:
    - one that never comes (limit 2 s);
    - an empty one;
    - `1.18.35 (beta)`;
    - `0.15.31`;
    - the real OpenCode 2.4.4 binary.
  - Every run went on with exit 0 and printed the expected line (or none). npm was called only for 1.x, and no run printed "Terminated".
  - Nothing was left running but the timers' `sleep`, which hold only `/dev/null`.

One run of this pass escaped its temporary HOME because of a mistake in my test script: `env -i` applied to `cat`, not to `sh`.
- For 9.5 s, the installer ran in the real home of the development machine.
- It cloned into `~/.sealy/app` and wrote the two launchers.
- The real `init` made two new testnet wallets in `~/.config/sealcell`. They had no funds: the demo credit was refused, and no transaction was sent.
- Everything it created was removed at once. Each item had been born in that run, and OpenCode's own config folder was not touched.
- The script is fixed: it now checks the HOME its shell sees before it runs.

## Files
`front/public/install.sh`, `packages/cli/test/oneShot.test.ts`, `README.md` (one sentence), this journal.

## Tests
- `packages/cli` `vitest run test/oneShot.test.ts`: 14 passed, again after the review. That includes one new test, run offline with stubs, which checks:
  - the npm line and the message;
  - `XDG_CONFIG_HOME`;
  - that a plugin package already there means no npm call;
  - that npm failing, an empty version, a 1.x version with other characters, or no npm each give one line and an exit 0;
  - that OpenCode 2.x (`opencode v2.4.4`) and 0.x get no npm call and no line;
  - that nothing is installed for `claude` or `none`.
- The stub `opencode` now answers `--version`, and the stub `npm` logs its arguments.
- `ops` `vitest run test/supplyChain.test.ts`: 9 passed (unchanged), again after the review.
- `packages/cli` `pnpm run typecheck`: exit 0, again after the review.
- `sh -n`, `dash -n`, `bash --posix -n`, and `ksh -n` after the review: OK.
- ShellCheck 0.12.0: no finding with `-s sh` on both the new script and the old one, and none with `-s dash` on the new one. The same holds after the review. ShellCheck is not installed here; I ran it through the npm wrapper `shellcheck@4.1.0` in a temporary HOME, and nothing was installed on the system.

No new library in the repository.

## Decisions to check
- The step runs only when OpenCode is the assistant (`opencode`, or the terminal's answer 1). It does not run for `none` or `claude`, even when OpenCode is on PATH.
- It writes into the person's own OpenCode config folder: the same files OpenCode writes there on its first start, with the same package, version and settings. The README now says so.
- "Already there" means any `@opencode-ai/plugin` in `node_modules`, whatever its version, as OpenCode itself checks.
- Only OpenCode 1.x gets the package. 2.x installs nothing there: the review saw this on 2.4.4. 0.x is left alone too: it was not checked, and the CLI writes its config in the 1.x format.
- The version read gets 30 s, twice the CLI's 15 s for the same call, so that a slow first start of the binary just installed is not taken for a hang.
  - Here it took 0.1 to 3.3 s on 2.4.4, its first start included.
  - The review saw 0 to 1.6 s on 1.18.35 and 2.4.4.
- npm's limit is 90 s; npm took 3 to 8 s here. When a command ends before its limit, the timer's `sleep` (30 s or 90 s) is left to finish alone. It holds only `/dev/null`, so it is harmless.
- The step runs before the clone. If a later step fails, the package is already in place, and the same line run again skips the step.

## Requests to the lead
1. Redeploy the site after the merge, so that `https://sealy-ia-harness.xyz/install.sh` serves this version.
2. `packages/cli/src/commands/opencode.ts`: add `npm_config_audit: "false"` to `OPENCODE_QUIET_ENV`. Measured above: OpenCode's own install then takes about 6 s instead of about 5 minutes. That would also cover three cases:
   - `sealy opencode` without the installer (the by-hand line);
   - the other config folders that OpenCode 1.x installs into at start: a project's own `.opencode/` folders, `~/.opencode` when it exists, and `$OPENCODE_CONFIG_DIR` (`ConfigPaths.directories` in its code). The installer covers only the global folder;
   - OpenCode versions the installer did not see.
3. `packages/cli/README.md` has the same OpenCode paragraph as the root README. Copy the new sentence there if you want the two to match; that file was not in my list.
4. Measurement docs: the stall was neither a hang nor a network wait. It was npm's audit inside OpenCode, about 5 minutes on a fresh folder. The numbers above can replace the "never finished" account.

## Blockers
None. Not run on purpose: the real `init` (wallets, demo credit, a first transaction) and a session through the real bridge. The plugin wait does not depend on either. The real `init` ran once by accident, in the fix pass (see above).
