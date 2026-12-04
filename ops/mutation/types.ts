/**
 * The shapes of the mutation catalogue (`guards.ts`, `mutants.ts`) and of the runner's results.
 */

/** A guard: one check that matters (an invariant, a red team fix). */
export type Guard = {
  /** Short stable id, e.g. `G01`. */
  id: string;
  /** What the guard refuses, in one line. */
  name: string;
  /** The invariant or review item it serves (`I1`, `I16`, `goal 5 HP4`, …). */
  serves: string;
  /** The file and function that enforce it. */
  where: string;
};

/** Where a mutant's tests run: a pnpm package (vitest) or the Foundry project. */
export type Suite =
  | { kind: "vitest"; dir: string; tests?: string[] }
  | { kind: "forge"; matchPath?: string; matchContract?: string };

/**
 * One mutant: one small change to a guard. `find` must occur exactly once in `file`
 * (the runner refuses the mutant otherwise); `replace` must stay valid code, so that a
 * killed mutant is killed by a failing test, never by a syntax error.
 */
export type Mutant = {
  /** Stable id, e.g. `M001`. */
  id: string;
  guard: string;
  /** Repository-relative path of the product file. */
  file: string;
  find: string;
  replace: string;
  /** Further edits of the same mutant in the same file (one change made in two places), applied after the first. */
  more?: { find: string; replace: string }[];
  /** What the mutant does, in plain words. */
  what: string;
  suite: Suite;
  /**
   * Set when the mutant cannot change behavior (or cannot be observed by any test that runs
   * offline): the reason. Equivalent mutants are still run and reported, never counted.
   */
  equivalent?: string;
  /** Set when a new test (written by this lane) kills it: the test's file and name. */
  killedBy?: string;
};

export type Outcome = "killed" | "survived" | "timeout" | "error";

export type Result = {
  id: string;
  guard: string;
  outcome: Outcome;
  seconds: number;
  /** The first failing test's name when killed (best effort), or the error. */
  detail: string;
  /**
   * For a mutant with `killedBy`: true only when its new test file, run alone with the mutant
   * applied, fails on a test whose name carries the mutant's id. Only then is the kill credited
   * to the new test; otherwise it is credited to the test that failed (`detail`).
   */
  byNewTest?: boolean;
};
