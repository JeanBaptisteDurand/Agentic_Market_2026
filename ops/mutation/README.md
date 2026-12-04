# Mutation testing of the guards (opt-in)

Can the tests that guard our invariants fail? A **mutant** is one small change to a guard (a check
removed or inverted, a comparison loosened, a constant changed, a binding dropped). The runner
applies one mutant, runs that package's tests, records **killed** (a test failed) or **survived**
(every test passed), and puts the file back exactly. A survivor is a hole in the tests: either a
new test kills it, or it is shown to be **equivalent** (it cannot change behavior).

The report for a reader is [`docs/mutation.md`](../../docs/mutation.md). This folder holds the
tool and the catalogue:

| File | What |
|---|---|
| `guards.ts` | the guards (G01 to G63): what each refuses, the invariant it serves, where it is |
| `mutants.ts` | the mutants (M001 to M213): file, exact text, replacement, what it does, which tests run |
| `run.ts` | the runner |
| `types.ts` | the shapes |
| `results-before.json`, `results-before.md` | the first run, before the new tests |
| `results.json`, `results.md` | the last full run |

It is **not** part of `pnpm test` (it is not a workspace package; a full run takes about an hour:
191 TypeScript mutants at 4 to 35 s each, 22 Solidity mutants at about 45 s each, mostly the via-IR
compile).

**Run it alone.** It edits product files in place (and puts them back): another run, or another
test run in the same worktree, would see the mutant. The cli's, the kit's and the services' tests
import the sdk's source, so an sdk mutant fails their tests too.

## Run it

From the repository root, on a clean worktree, after `pnpm install` (and `forge soldeer install` in
`contracts/` for the Solidity mutants):

```sh
node ops/mutation/run.ts --check                    # every mutant applies exactly once; nothing is run
node ops/mutation/run.ts                            # everything (writes ops/mutation/results.json and .md)
node ops/mutation/run.ts --only G07,M031            # some guards or mutants
node ops/mutation/run.ts --suite enclave/kit        # one package (or --suite contracts)
node ops/mutation/run.ts --out /tmp/r.json          # another results file (merged by mutant id)
node_modules/.bin/tsc -p ops/mutation/tsconfig.json # the runner's own type check
```

Options: `--timeout <s>` per mutant (default 300; a time-out counts as killed and is listed as
such), `--no-baseline` (skip the unmutated run of each suite; by default a red suite stops
everything, since it would "kill" every mutant). `FORGE=<path>` picks the Foundry binary (default
`/Users/beorlor/.foundry/bin/forge`, 1.5.1). The exit code is 0 when no mutant survived, 1 when
one did, 2 when a mutant is invalid.

## What it guarantees

- **Never a mutant left in the code.** The file's bytes are kept before the change and written
  back in a `finally`, also on Ctrl-C (`SIGINT`, `SIGTERM`); then the runner checks the bytes'
  sha256 and, when the file was clean in git before, `git diff --exit-code` on it. Any difference
  stops the run.
- **A kill is a failing test.** A mutant must stay valid code: an output that shows a load or
  compile error (`SyntaxError`, `Compiler run failed`, …) is recorded as `error`, not `killed`.
- **Each mutant applies exactly once.** The text to change must occur once in its file (`--check`).
- **Only that package's tests.** A TypeScript mutant runs its package's own `test` script (its
  flags and config) and all its test files; a Solidity mutant runs `forge test` without the stateful
  fuzzing suites (`test/invariant/*`, which already have their own mutation table in
  `docs/invariants.md`), so a kill here is a unit test's.
- **A kill is credited to a new test only if that test fails on it alone.** For a mutant with
  `killedBy`, once its package's suite has failed, the runner runs that test file alone with the
  mutant still applied; the kill is written `new test: <file>` only when that run fails on a test
  whose name carries the mutant's id (`byNewTest` in the results). Otherwise the table names the
  test that did fail, adds `NOT by its new test`, and the run exits 1.

## Add a mutant

Append to `mutants.ts` (ids are given in order: append at the end of the file so the ids already
in the results do not move), give it a guard of `guards.ts`, run `--check`, then `--only <id>`. A
survivor gets a test that kills it (its name starts with the mutant's id; give its file in
`killedBy`), or an `equivalent` reason.
