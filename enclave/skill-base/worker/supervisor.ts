/**
 * The worker supervisor of a sealed skill machine (spec S5 § 3; docs/contracts/skill-machine.md).
 *
 * It is the ENTRYPOINT of the worker image (the creator's image plus this one file), in the
 * container without network (`network_mode: none`, I3) that sees `/in` read-only and `/out`.
 * The gate cannot start a container (no Docker socket in a machine, I14), so the worker container
 * stays up and this loop runs one command per request the gate writes:
 *
 * 1. the gate writes the inputs in `/in`, then `/in/.skill-base/run.json` = `{ v: 1, id, mode }`;
 * 2. the supervisor empties `/out`, runs the command of that mode (from `SKILL_WORKER_COMMANDS`,
 *    baked in the image), with a minimal environment, its output discarded (never logged), and
 *    kills its whole process group at the time limit (120 s by default);
 * 3. it kills every process left in the container (when it may: see `canSweep`), empties `/tmp`,
 *    then writes `/out/.skill-base/done-<id>.json` = `{ v: 1, id, mode, exitCode, signal, timedOut, ms }`.
 *
 * So nothing of one call survives into the next one: no process, no file in `/tmp` or `/out`.
 *
 * This file imports Node's built-in modules only: it is copied alone into the worker image.
 * Erasable TypeScript only (Node runs it with type stripping).
 */
import { spawn } from "node:child_process";
import { constants, existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** The folder of the control files inside `/in` (the gate's) and `/out` (the supervisor's). */
export const CONTROL_DIR = ".skill-base";
export const RUN_FILE = "run.json";
export const doneFileName = (id: string): string => `done-${id}.json`;
const RUN_FILE_MAX_BYTES = 1024;
const ID_PATTERN = /^[0-9a-f]{32}$/;
const MODE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export type RunRequest = { v: 1; id: string; mode: string };
export type DoneReport = { v: 1; id: string; mode: string; exitCode: number | null; signal: string | null; timedOut: boolean; ms: number; error?: string };

export type SupervisorOptions = {
  inDir: string;
  outDir: string;
  /** Emptied after each command; null: left alone (tests on a workstation). */
  tmpDir: string | null;
  /** The command of each mode, as an argument array (no shell). */
  commands: Record<string, string[]>;
  timeoutMs: number;
  pollMs: number;
  /** Extra environment of the command (non-secret settings of the skill). */
  env: Record<string, string>;
  /** Kill every other process of the container after each command (only inside a container). */
  sweep: boolean;
  /** Stops the loop (tests). */
  signal?: AbortSignal;
};

/**
 * True only inside a container's own process namespace: the supervisor is its PID 1, or PID 1 is
 * Docker's init (`init: true`). On a workstation or a Linux host, PID 1 is launchd or systemd, and
 * sending a signal to "every process" would hit the user's other programs: never there.
 */
export function canSweep(pid: number = process.pid, readInitName: () => string | null = readInitComm): boolean {
  if (pid === 1) return true;
  const name = readInitName();
  return name === "docker-init" || name === "tini";
}

function readInitComm(): string | null {
  try {
    return readFileSync("/proc/1/comm", "utf8").trim();
  } catch {
    return null;
  }
}

/** Parses the gate's request; null when malformed (it is then ignored). */
export function parseRunRequest(text: string): RunRequest | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null) return null;
  const { v, id, mode } = json as Record<string, unknown>;
  if (v !== 1 || typeof id !== "string" || !ID_PATTERN.test(id) || typeof mode !== "string" || !MODE_PATTERN.test(mode)) return null;
  return { v: 1, id, mode };
}

/** Reads `/in/.skill-base/run.json`: a plain file (never through a link), 1 KB at most. */
async function readRunRequest(inDir: string): Promise<RunRequest | null> {
  const file = path.join(inDir, CONTROL_DIR, RUN_FILE);
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > RUN_FILE_MAX_BYTES) return null;
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      return parseRunRequest(await handle.readFile("utf8"));
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** Removes everything inside a folder (links are removed, never followed). */
export async function emptyDir(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(names.map((name) => rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {})));
}

/** Writes a file atomically (a temporary name, then a rename in the same folder). */
async function writeAtomic(file: string, text: string): Promise<void> {
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, text, { mode: 0o644, flag: "w" });
  await rename(temp, file);
}

function runCommand(argv: string[], options: SupervisorOptions): Promise<{ exitCode: number | null; signal: string | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    const [command, ...args] = argv;
    if (!command) {
      resolve({ exitCode: null, signal: null, timedOut: false });
      return;
    }
    const env: Record<string, string> = {
      PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: options.tmpDir ?? "/nonexistent",
      LANG: "C.UTF-8",
      NODE_ENV: "production",
      ...options.env,
    };
    let timedOut = false;
    let child: ReturnType<typeof spawn>;
    try {
      // Its own process group, so the whole group can be killed at the time limit; its output is
      // discarded: a worker may print what it read, and the machine's logs never hold content.
      child = spawn(command, args, { cwd: "/", env, stdio: "ignore", detached: true });
    } catch {
      resolve({ exitCode: null, signal: null, timedOut: false });
      return;
    }
    const killGroup = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, options.timeoutMs);
    child.once("error", () => {
      clearTimeout(timer);
      resolve({ exitCode: null, signal: null, timedOut });
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      killGroup();
      resolve({ exitCode: code, signal, timedOut });
    });
  });
}

/** Kills every process the supervisor may signal, but itself and PID 1 (only inside a container). */
function sweepContainer(options: SupervisorOptions): void {
  if (!options.sweep || !canSweep()) return;
  try {
    process.kill(-1, "SIGKILL");
  } catch {
    // nothing left
  }
}

/** Runs one request: empty `/out`, the command, the sweep, empty `/tmp`, the done report. */
export async function runOnce(request: RunRequest, options: SupervisorOptions): Promise<DoneReport> {
  const started = Date.now();
  await emptyDir(options.outDir);
  const control = path.join(options.outDir, CONTROL_DIR);
  await mkdir(control, { recursive: true, mode: 0o755 });
  const argv = Object.hasOwn(options.commands, request.mode) ? options.commands[request.mode] : undefined;
  let report: DoneReport;
  if (argv === undefined) {
    report = { v: 1, id: request.id, mode: request.mode, exitCode: null, signal: null, timedOut: false, ms: 0, error: "unknown mode" };
  } else {
    const result = await runCommand(argv, options);
    report = { v: 1, id: request.id, mode: request.mode, ...result, ms: Date.now() - started };
  }
  sweepContainer(options);
  if (options.tmpDir !== null) await emptyDir(options.tmpDir);
  // the command may have removed or replaced the control folder: make it again, never through a link
  await rm(control, { recursive: true, force: true }).catch(() => {});
  await mkdir(control, { recursive: true, mode: 0o755 });
  await writeAtomic(path.join(control, doneFileName(request.id)), `${JSON.stringify(report)}\n`);
  return report;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

/**
 * The loop. A request seen at boot is not run (a restarted supervisor never runs an old request
 * again: the gate waiting for it times out instead).
 */
export async function supervise(options: SupervisorOptions): Promise<void> {
  let last = (await readRunRequest(options.inDir))?.id ?? null;
  while (!options.signal?.aborted) {
    const request = await readRunRequest(options.inDir);
    if (request !== null && request.id !== last) {
      last = request.id;
      await runOnce(request, options).catch(() => {});
      continue;
    }
    await sleep(options.pollMs, options.signal);
  }
}

/** The options from the environment of the worker container. */
export function optionsFromEnv(env: Record<string, string | undefined>): SupervisorOptions {
  const commands = JSON.parse(env["SKILL_WORKER_COMMANDS"] ?? "null") as unknown;
  if (typeof commands !== "object" || commands === null || Array.isArray(commands)) throw new Error("SKILL_WORKER_COMMANDS must be a JSON object of argument arrays");
  const checked: Record<string, string[]> = {};
  for (const [mode, argv] of Object.entries(commands)) {
    if (!MODE_PATTERN.test(mode) || !Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === "string")) {
      throw new Error("SKILL_WORKER_COMMANDS: each mode maps to a non-empty argument array");
    }
    checked[mode] = argv as string[];
  }
  const extra = JSON.parse(env["SKILL_WORKER_ENV"] ?? "{}") as unknown;
  if (typeof extra !== "object" || extra === null || Array.isArray(extra) || !Object.values(extra).every((v) => typeof v === "string")) {
    throw new Error("SKILL_WORKER_ENV must be a JSON object of strings");
  }
  const timeoutMs = Number(env["SKILL_WORKER_TIMEOUT_MS"] ?? 120_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 600_000) throw new Error("SKILL_WORKER_TIMEOUT_MS must be 1000 to 600000");
  const inContainer = canSweep();
  return {
    inDir: env["SKILL_WORKER_IN"] ?? "/in",
    outDir: env["SKILL_WORKER_OUT"] ?? "/out",
    // /tmp is emptied only inside a container, or when a folder is named on purpose
    tmpDir: env["SKILL_WORKER_TMP"] ?? (inContainer ? "/tmp" : null),
    commands: checked,
    timeoutMs,
    pollMs: 100,
    env: extra as Record<string, string>,
    sweep: inContainer && env["SKILL_WORKER_SWEEP"] !== "0",
  };
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename) {
  const options = optionsFromEnv(process.env);
  if (!existsSync(options.inDir) || !existsSync(options.outDir)) {
    process.stderr.write("supervisor: the input or output folder is missing\n");
    process.exit(1);
  }
  process.umask(0o022);
  process.stdout.write(`${JSON.stringify({ event: "supervisor.ready", modes: Object.keys(options.commands), sweep: options.sweep })}\n`);
  supervise(options).catch(() => process.exit(1));
}
