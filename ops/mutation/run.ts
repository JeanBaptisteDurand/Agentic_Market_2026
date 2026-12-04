/**
 * The mutation runner (opt-in, never part of `pnpm test`). For each mutant of the catalogue
 * (`mutants.ts`): apply it to the product file, run only its package's tests (with a time
 * limit), record killed or survived, put the file back byte for byte, and check it (the bytes'
 * hash, and `git diff --exit-code` when the file was clean before). Then write the table.
 *
 *   node ops/mutation/run.ts --check                 # every mutant applies exactly once, nothing run
 *   node ops/mutation/run.ts                         # every mutant
 *   node ops/mutation/run.ts --only G07,M031         # some guards or mutants
 *   node ops/mutation/run.ts --suite enclave/kit     # the mutants of one package (or `contracts`)
 *   node ops/mutation/run.ts --out ops/mutation/results-before.json
 *
 * Run it from the repository root, on a clean worktree, after `pnpm install` (and, for the
 * Solidity mutants, `forge soldeer install` in `contracts/`). See README.md.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GUARDS } from "./guards.ts";
import { MUTANTS } from "./mutants.ts";
import type { Mutant, Outcome, Result, Suite } from "./types.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HERE = join(ROOT, "ops/mutation");
const FORGE = process.env.FORGE ?? "/Users/beorlor/.foundry/bin/forge";

type Options = { check: boolean; list: boolean; only: string[]; suite: string | null; timeoutS: number; out: string; baseline: boolean };

function parseArgs(argv: string[]): Options {
  const options: Options = { check: false, list: false, only: [], suite: null, timeoutS: 300, out: join(HERE, "results.json"), baseline: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      i += 1;
      return v;
    };
    if (arg === "--check") options.check = true;
    else if (arg === "--list") options.list = true;
    else if (arg === "--only") options.only = value().split(",").filter((s) => s !== "");
    else if (arg === "--suite") options.suite = value();
    else if (arg === "--timeout") options.timeoutS = Number(value());
    else if (arg === "--out") options.out = resolve(value());
    else if (arg === "--no-baseline") options.baseline = false;
    else throw new Error(`unknown option ${arg}`);
  }
  return options;
}

const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const occurrences = (text: string, find: string): number => text.split(find).length - 1;
const suiteDir = (suite: Suite): string => (suite.kind === "forge" ? "contracts" : suite.dir);
const suiteKey = (suite: Suite): string => JSON.stringify(suite);

/** Runs a command in its own process group; kills the whole group at the time limit. */
function runCommand(cmd: string, args: string[], cwd: string, timeoutS: number): Promise<{ code: number | null; timedOut: boolean; output: string; seconds: number }> {
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, detached: true, env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" } });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }, timeoutS * 1000);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, timedOut, output, seconds: Math.round((Date.now() - started) / 100) / 10 });
    });
  });
}

/** The command that runs a mutant's new test file (`killedBy`, repository-relative) alone. */
function newTestCommand(m: Mutant): { cmd: string; args: string[]; cwd: string } | null {
  if (m.killedBy === undefined) return null;
  if (m.suite.kind === "vitest") {
    const prefix = `${m.suite.dir}/`;
    if (!m.killedBy.startsWith(prefix)) return null;
    return { cmd: "pnpm", args: ["run", "--silent", "test", m.killedBy.slice(prefix.length)], cwd: join(ROOT, m.suite.dir) };
  }
  if (!m.killedBy.startsWith("contracts/")) return null;
  return { cmd: FORGE, args: ["test", "--match-path", m.killedBy.slice("contracts/".length)], cwd: join(ROOT, "contracts") };
}

/** True when a failing test's line (vitest `×`/`FAIL`, forge `[FAIL`) names the mutant's id. */
function failsOnItsTest(output: string, id: string): boolean {
  const named = new RegExp(`(^|[^0-9A-Za-z])${id}([^0-9]|$)`);
  return output.split("\n").some((l) => /^\s*(FAIL|×|✗|\[FAIL)/.test(l) && named.test(l));
}

function commandOf(suite: Suite): { cmd: string; args: string[]; cwd: string } {
  if (suite.kind === "vitest") {
    // the package's own `test` script (its flags and config), restricted to the given files
    return { cmd: "pnpm", args: ["run", "--silent", "test", ...(suite.tests ?? [])], cwd: join(ROOT, suite.dir) };
  }
  const args = ["test", "--no-match-path", "test/invariant/*"];
  if (suite.matchPath !== undefined) args.push("--match-path", suite.matchPath);
  if (suite.matchContract !== undefined) args.push("--match-contract", suite.matchContract);
  return { cmd: FORGE, args, cwd: join(ROOT, "contracts") };
}

/** A load or compile failure is not a kill: the mutant must be valid code. */
function looksBroken(output: string): boolean {
  return /SyntaxError|Failed to load url|Transform failed|Failed to parse source|Compiler run failed|Error \(\d+\): /.test(output);
}

function firstFailure(output: string): string {
  const lines = output.split("\n");
  const vitest = lines.find((l) => /^\s*(FAIL|×|✗)\s/.test(l));
  if (vitest !== undefined) return vitest.trim().replace(/\s+/g, " ").slice(0, 200);
  const forge = lines.find((l) => /^\[FAIL/.test(l.trim()));
  if (forge !== undefined) return forge.trim().slice(0, 200);
  return "";
}

let restoreCurrent: (() => void) | null = null;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    restoreCurrent?.();
    process.exit(130);
  });
}

function gitClean(file: string): boolean {
  return (
    spawnSyncStatus("git", ["diff", "--quiet", "--", file]) === 0 && spawnSyncStatus("git", ["diff", "--cached", "--quiet", "--", file]) === 0
  );
}

function spawnSyncStatus(cmd: string, args: string[]): number | null {
  return spawnSync(cmd, args, { cwd: ROOT, stdio: "ignore" }).status;
}

/** The catalogue's shape (all mutants), then each selected mutant against its file as it is now. */
function validate(mutants: Mutant[], selected: Mutant[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const guardIds = new Set(GUARDS.map((g) => g.id));
  for (const m of mutants) {
    if (ids.has(m.id)) problems.push(`${m.id}: duplicated id`);
    ids.add(m.id);
    if (!guardIds.has(m.guard)) problems.push(`${m.id}: unknown guard ${m.guard}`);
  }
  for (const m of selected) {
    if (m.find === m.replace) problems.push(`${m.id}: replace equals find`);
    const path = join(ROOT, m.file);
    if (!existsSync(path)) {
      problems.push(`${m.id}: no file ${m.file}`);
      continue;
    }
    let text = readFileSync(path, "utf8");
    for (const edit of [{ find: m.find, replace: m.replace }, ...(m.more ?? [])]) {
      const n = occurrences(text, edit.find);
      if (n !== 1) problems.push(`${m.id}: the text to mutate occurs ${n} times in ${m.file} (must be once): ${JSON.stringify(edit.find.slice(0, 60))}`);
      else text = text.replace(edit.find, () => edit.replace);
    }
    if (m.suite.kind === "vitest") {
      for (const t of m.suite.tests ?? []) if (!existsSync(join(ROOT, m.suite.dir, t))) problems.push(`${m.id}: no test file ${m.suite.dir}/${t}`);
    }
  }
  return problems;
}

async function runMutant(m: Mutant, timeoutS: number, logDir: string): Promise<Result> {
  const path = join(ROOT, m.file);
  const original = readFileSync(path);
  const originalHash = sha(original);
  const wasClean = gitClean(m.file);
  let mutated = original.toString("utf8");
  for (const edit of [{ find: m.find, replace: m.replace }, ...(m.more ?? [])]) {
    if (occurrences(mutated, edit.find) !== 1) return { id: m.id, guard: m.guard, outcome: "error", seconds: 0, detail: "the text to mutate is not found exactly once" };
    mutated = mutated.replace(edit.find, () => edit.replace);
  }
  const restore = () => writeFileSync(path, original);
  restoreCurrent = restore;
  let run: Awaited<ReturnType<typeof runCommand>>;
  let alone: Awaited<ReturnType<typeof runCommand>> | null = null;
  try {
    writeFileSync(path, mutated);
    const { cmd, args, cwd } = commandOf(m.suite);
    run = await runCommand(cmd, args, cwd, timeoutS);
    // a kill is credited to the new test only if that test, alone, fails on this mutant
    const own = newTestCommand(m);
    if (own !== null && run.code !== 0 && !run.timedOut) alone = await runCommand(own.cmd, own.args, own.cwd, timeoutS);
  } finally {
    restore();
    restoreCurrent = null;
  }
  // the file must be exactly as before: never leave a mutant applied
  if (sha(readFileSync(path)) !== originalHash) throw new Error(`${m.file} was not restored after ${m.id}: stop`);
  if (wasClean && !gitClean(m.file)) throw new Error(`${m.file} differs from git after ${m.id}: stop`);
  writeFileSync(join(logDir, `${m.id}.log`), run.output);
  let outcome: Outcome;
  if (run.timedOut) outcome = "timeout";
  else if (run.code === 0) outcome = "survived";
  else if (looksBroken(run.output)) outcome = "error";
  else outcome = "killed";
  const detail = outcome === "killed" ? firstFailure(run.output) : outcome === "error" ? "the mutant does not load or compile (see its log)" : "";
  if (alone !== null) writeFileSync(join(logDir, `${m.id}.new-test.log`), alone.output);
  const result: Result = { id: m.id, guard: m.guard, outcome, seconds: run.seconds, detail };
  if (m.killedBy !== undefined) result.byNewTest = alone !== null && alone.code !== 0 && !alone.timedOut && failsOnItsTest(alone.output, m.id);
  return result;
}

function writeTable(results: Map<string, Result>, mdPath: string): void {
  const byId = new Map(MUTANTS.map((m) => [m.id, m]));
  const rows = [...results.values()].sort((a, b) => a.id.localeCompare(b.id));
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const lines = [
    "# Mutation results (written by `node ops/mutation/run.ts`)",
    "",
    "| Mutant | Guard | File | What | Outcome | Seconds | First failing test, or why equivalent |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const r of rows) {
    const m = byId.get(r.id);
    if (!m) continue;
    const outcome = m.equivalent !== undefined && r.outcome === "survived" ? "equivalent" : r.outcome;
    const detail =
      m.equivalent !== undefined && r.outcome === "survived"
        ? m.equivalent
        : m.killedBy !== undefined && r.outcome === "killed" && r.byNewTest === true
          ? `new test: ${m.killedBy}`
          : m.killedBy !== undefined && r.outcome === "killed"
            ? `${r.detail} (NOT by its new test ${m.killedBy})`
            : r.detail;
    lines.push(`| ${r.id} | ${r.guard} | \`${m.file}\` | ${cell(m.what)} | ${outcome} | ${r.seconds} | ${cell(detail)} |`);
  }
  writeFileSync(mdPath, `${lines.join("\n")}\n`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  let selected = MUTANTS;
  if (options.only.length > 0) selected = selected.filter((m) => options.only.includes(m.id) || options.only.includes(m.guard));
  if (options.suite !== null) selected = selected.filter((m) => suiteDir(m.suite) === options.suite);
  const problems = validate(MUTANTS, selected);
  if (problems.length > 0) {
    for (const p of problems) console.error(`catalogue: ${p}`);
    process.exit(2);
  }
  if (options.list || options.check) {
    for (const m of selected) console.log(`${m.id}\t${m.guard}\t${m.file}\t${m.what}`);
    console.log(`${selected.length} mutants over ${new Set(selected.map((m) => m.guard)).size} guards: each applies exactly once`);
    return;
  }

  const logDir = join(HERE, ".logs");
  mkdirSync(logDir, { recursive: true });
  // a red suite would "kill" every mutant: each suite must be green unmutated first
  if (options.baseline) {
    const suites = new Map<string, Suite>();
    for (const m of selected) suites.set(suiteKey(m.suite), m.suite);
    for (const suite of suites.values()) {
      const { cmd, args, cwd } = commandOf(suite);
      const run = await runCommand(cmd, args, cwd, options.timeoutS);
      if (run.code !== 0 || run.timedOut) {
        writeFileSync(join(logDir, "baseline.log"), run.output);
        console.error(`baseline red, nothing mutated: ${suiteKey(suite)} (see ops/mutation/.logs/baseline.log)`);
        process.exit(1);
      }
      console.log(`baseline green in ${run.seconds}s: ${suiteKey(suite)}`);
    }
  }

  const results = new Map<string, Result>();
  if (existsSync(options.out)) for (const r of JSON.parse(readFileSync(options.out, "utf8")) as Result[]) results.set(r.id, r);
  for (const m of selected) {
    const r = await runMutant(m, options.timeoutS, logDir);
    results.set(m.id, r);
    const tag = m.equivalent !== undefined ? " (listed as equivalent)" : "";
    console.log(`${m.id} ${m.guard} ${r.outcome}${tag} ${r.seconds}s ${r.detail}`);
    writeFileSync(options.out, `${JSON.stringify([...results.values()].sort((a, b) => a.id.localeCompare(b.id)), null, 2)}\n`);
  }
  writeTable(results, options.out.replace(/\.json$/, ".md"));

  const ran = selected.map((m) => ({ m, r: results.get(m.id)! }));
  const count = (o: Outcome) => ran.filter(({ m, r }) => r.outcome === o && m.equivalent === undefined).length;
  const equivalent = ran.filter(({ m }) => m.equivalent !== undefined).length;
  const killed = count("killed") + count("timeout");
  const counted = ran.length - equivalent - count("error");
  console.log(`\n${ran.length} mutants: ${killed} killed, ${count("survived")} survived, ${equivalent} equivalent, ${count("error")} invalid; score ${counted === 0 ? "n/a" : ((100 * killed) / counted).toFixed(1)}%`);
  const survivors = ran.filter(({ m, r }) => r.outcome === "survived" && m.equivalent === undefined);
  for (const { m } of survivors) console.log(`SURVIVED ${m.id} ${m.guard} ${m.file}: ${m.what}`);
  // a new test credited with a kill must fail, alone, on its mutant
  const miscredited = ran.filter(({ m, r }) => m.killedBy !== undefined && r.outcome === "killed" && r.byNewTest !== true);
  for (const { m } of miscredited) console.log(`NOT KILLED BY ITS NEW TEST ${m.id} ${m.guard}: ${m.killedBy}`);
  if (count("error") > 0) process.exitCode = 2;
  else if (survivors.length > 0 || miscredited.length > 0) process.exitCode = 1;
}

await main();
