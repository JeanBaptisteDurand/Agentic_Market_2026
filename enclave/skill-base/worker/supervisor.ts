/**
 * The worker supervisor of a sealed skill machine (spec S5 § 3; docs/contracts/skill-machine.md).
 *
 * It is the ENTRYPOINT of the worker image (the creator's image plus this one file), in the
 * container without network (`network_mode: none`, I3) that sees `/in` read-only, `/out` and `/ctl`.
 * The gate cannot start a container (no Docker socket in a machine, I14), so the worker container
 * stays up and this loop runs one command per request the gate writes:
 *
 * 1. the gate writes the inputs in `/in`, then `/in/.skill-base/run.json` = `{ v: 1, id, mode }`;
 * 2. the supervisor runs the command of that mode (from `SKILL_WORKER_COMMANDS`, baked in the
 *    image) **under its own user** (`COMMAND_UID`, 10001, no capability), with a minimal
 *    environment, its output discarded (never logged), and kills it at the time limit (120 s), or
 *    as soon as the gate gives up on the call: the gate then writes `/in/.skill-base/cancel.json` =
 *    `{ v: 1, id }`, which the supervisor reads every poll while the command runs (the report then
 *    says `cancelled: true`);
 * 3. it kills every process left in the container, then a cleaner (this file, `--clean`, under the
 *    command's user) empties `/tmp`, `/dev/shm` and `/dev/mqueue` and removes the System V IPC
 *    objects of that user; then the supervisor writes `/ctl/done-<id>.json` =
 *    `{ v: 1, id, mode, exitCode, signal, timedOut, ms }`. `/out` keeps the outputs for the gate,
 *    and is emptied (with the rest, again) by the cleaner before the next command.
 *
 * In a container the supervisor is root with three capabilities only (KILL, SETUID, SETGID) and
 * `/ctl` is a volume owned by root: the command can neither write the done report nor signal the
 * supervisor. So the gate learns that a call is over only once nothing of it is left: no process,
 * no file in `/tmp`, `/out` or shared memory. A clean-up that fails stops the supervisor (the
 * container restarts, empty).
 *
 * This file imports Node's built-in modules only: it is copied alone into the worker image.
 * Erasable TypeScript only (Node runs it with type stripping).
 */
import { spawn, spawnSync } from "node:child_process";
import { constants, existsSync, readFileSync } from "node:fs";
import { lstat, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** The folder of the gate's run request inside `/in`. */
export const CONTROL_DIR = ".skill-base";
/** The user of the creator's command inside the worker container (owner of `/out`). */
export const COMMAND_UID = 10001;
/** The supervisor's user inside the worker container (owner of `/ctl`). */
export const SUPERVISOR_UID = 0;
export const RUN_FILE = "run.json";
/** The gate's cancel request, next to the run request: `{ v: 1, id }` of the run to stop now. */
export const CANCEL_FILE = "cancel.json";
export const doneFileName = (id: string): string => `done-${id}.json`;
const RUN_FILE_MAX_BYTES = 1024;
const ID_PATTERN = /^[0-9a-f]{32}$/;
const MODE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export type RunRequest = { v: 1; id: string; mode: string };
export type DoneReport = { v: 1; id: string; mode: string; exitCode: number | null; signal: string | null; timedOut: boolean; ms: number; cancelled?: boolean; error?: string };

export type SupervisorOptions = {
  inDir: string;
  outDir: string;
  /** The supervisor's own folder (`/ctl`): the done reports; the command cannot write it. */
  ctlDir: string;
  /** Emptied after each command; null: left alone (tests on a workstation). */
  tmpDir: string | null;
  /** Other folders the command may write and that are emptied after it (`/dev/shm`, `/dev/mqueue`). */
  scratchDirs: string[];
  /** The command's user; null: the supervisor's own (tests on a workstation). */
  runAs: { uid: number; gid: number } | null;
  /** Remove the System V IPC objects of the command's user after each command. */
  sysvIpc: boolean;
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
  /**
   * Called once, when the boot clean-up (the sweep, `/out`, the old reports) is over and the loop
   * waits for its first request: the container prints `{"event":"supervisor.idle"}`, which the
   * Docker test waits for before its probes (the sweep would kill them otherwise).
   */
  onIdle?: () => void;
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

/** The id of the run the gate asked to stop (`/in/.skill-base/cancel.json`), or null; read as the run request is. */
export async function readCancelId(inDir: string): Promise<string | null> {
  const text = await readControlFile(path.join(inDir, CONTROL_DIR, CANCEL_FILE));
  if (text === null) return null;
  try {
    const json = JSON.parse(text) as { v?: unknown; id?: unknown };
    return json.v === 1 && typeof json.id === "string" && ID_PATTERN.test(json.id) ? json.id : null;
  } catch {
    return null;
  }
}

/** A control file the gate wrote in `/in/.skill-base`: a plain file (never through a link), 1 KB at most; null otherwise. */
async function readControlFile(file: string): Promise<string | null> {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > RUN_FILE_MAX_BYTES) return null;
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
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

/** Empties a folder and checks it is empty (a missing folder is fine); throws otherwise. */
async function emptyDirChecked(dir: string): Promise<void> {
  await emptyDir(dir);
  let left: string[];
  try {
    left = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (left.length > 0) throw new Error(`${dir} could not be emptied`);
}

const SYSV_KINDS = [
  { file: "shm", flag: "-m" },
  { file: "msg", flag: "-q" },
  { file: "sem", flag: "-s" },
] as const;

/** The System V IPC objects of `uid` in this IPC namespace (`/proc/sysvipc`), by kind. */
export function sysvObjectsOf(uid: number, read: (kind: string) => string | null = readSysv): Array<{ flag: string; id: string }> {
  const found: Array<{ flag: string; id: string }> = [];
  for (const { file, flag } of SYSV_KINDS) {
    const text = read(file);
    if (text === null) continue;
    const [header, ...rows] = text.split("\n").filter((line) => line.trim() !== "");
    const columns = (header ?? "").trim().split(/\s+/);
    const uidAt = columns.indexOf("uid");
    if (uidAt < 0) throw new Error(`/proc/sysvipc/${file} has no uid column`);
    for (const row of rows) {
      const cells = row.trim().split(/\s+/);
      // the second column is the object's id (shmid, msqid, semid)
      if (cells[uidAt] === String(uid) && cells[1] !== undefined && /^\d+$/.test(cells[1])) found.push({ flag, id: cells[1] });
    }
  }
  return found;
}

function readSysv(kind: string): string | null {
  try {
    return readFileSync(`/proc/sysvipc/${kind}`, "utf8");
  } catch {
    return null;
  }
}

/** Removes the System V IPC objects of this process's user (with util-linux's `ipcrm`); throws if any is left. */
function removeOwnSysvObjects(): void {
  const uid = process.getuid?.() ?? -1;
  for (const { flag, id } of sysvObjectsOf(uid)) spawnSync("ipcrm", [flag, id], { stdio: "ignore", timeout: 5_000 });
  if (sysvObjectsOf(uid).length > 0) throw new Error("System V IPC objects are left");
}

/** What the cleaner does (in this process, or in a child under the command's user). */
export type CleanJob = { dirs: string[]; sysvIpc: boolean; sweep: boolean };

/** The clean-up between two calls: kill what is left, empty the folders, remove shared memory. Throws on failure. */
export async function cleanUp(job: CleanJob): Promise<void> {
  if (job.sweep) killAllOthers();
  for (const dir of job.dirs) await emptyDirChecked(dir);
  if (job.sysvIpc) removeOwnSysvObjects();
}

const CLEAN_ENV = "SKILL_BASE_CLEAN_JOB";
/** The time limit of one clean-up (a slower one fails: the supervisor stops, no report). */
export const CLEAN_TIMEOUT_MS = 10_000;
/** The supervisor's poll of `/in` in a container (ms). */
export const POLL_MS = 100;

/** Runs the clean-up under the command's user (its files are its own), with a time limit. */
function cleanAs(runAs: { uid: number; gid: number }, job: CleanJob): Promise<void> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(process.execPath, [import.meta.filename, "--clean"], {
        cwd: "/",
        env: { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", [CLEAN_ENV]: JSON.stringify(job) },
        stdio: "ignore",
        uid: runAs.uid,
        gid: runAs.gid,
      });
    } catch (error) {
      reject(error as Error);
      return;
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), CLEAN_TIMEOUT_MS);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`the clean-up failed (${String(code)})`));
    });
  });
}

/**
 * The clean-up, under the command's user in a container, in this process otherwise. Before a
 * command (and at boot) it empties `/out` too; after a command it keeps `/out` (the gate reads the
 * outputs there; no process is left to change them, and the next call empties it first).
 */
export async function cleanWorker(options: SupervisorOptions, when: "before" | "after"): Promise<void> {
  const job: CleanJob = {
    dirs: [...(when === "before" ? [options.outDir] : []), ...(options.tmpDir === null ? [] : [options.tmpDir]), ...options.scratchDirs],
    sysvIpc: options.sysvIpc,
    sweep: options.sweep && options.runAs !== null,
  };
  if (options.runAs !== null) await cleanAs(options.runAs, job);
  else await cleanUp(job);
}

/** Writes a file atomically (a temporary name, then a rename in the same folder). */
async function writeAtomic(file: string, text: string): Promise<void> {
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, text, { mode: 0o644, flag: "w" });
  await rename(temp, file);
}

type CommandResult = { exitCode: number | null; signal: string | null; timedOut: boolean; cancelled?: boolean };

/**
 * Runs one command in its own process group, killed at the time limit, or as soon as `cancelled()`
 * says the gate gave up on the call (checked every `pollMs`): a call the gate no longer waits for
 * does not keep the machine's only worker busy (security review 2, goal 6, "What remains").
 */
function runCommand(argv: string[], options: SupervisorOptions, cancelled: () => Promise<boolean> = async () => false): Promise<CommandResult> {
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
      child = spawn(command, args, { cwd: "/", env, stdio: "ignore", detached: true, ...(options.runAs ? { uid: options.runAs.uid, gid: options.runAs.gid } : {}) });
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
    let stopped = false;
    let checking = false;
    const watch = setInterval(() => {
      if (checking || stopped) return;
      checking = true;
      void cancelled()
        .then((yes) => {
          if (yes && !stopped) {
            stopped = true;
            killGroup();
          }
        }, () => {})
        .finally(() => (checking = false));
    }, Math.max(10, options.pollMs));
    const done = () => {
      clearTimeout(timer);
      clearInterval(watch);
    };
    child.once("error", () => {
      done();
      resolve({ exitCode: null, signal: null, timedOut, ...(stopped ? { cancelled: true } : {}) });
    });
    child.once("exit", (code, signal) => {
      done();
      killGroup();
      resolve({ exitCode: code, signal, timedOut, ...(stopped ? { cancelled: true } : {}) });
    });
  });
}

/** Kills every process this one may signal, but itself and PID 1 (only inside a container). */
function killAllOthers(): void {
  if (!canSweep()) return;
  try {
    // one system call: the kernel signals them all at once, a fork cannot slip between
    process.kill(-1, "SIGKILL");
  } catch {
    // nothing left
  }
}

function sweepContainer(options: SupervisorOptions): void {
  if (options.sweep) killAllOthers();
}

/** Removes the done reports of earlier calls from `/ctl` (the supervisor's own files). */
async function clearReports(ctlDir: string): Promise<void> {
  const names = await readdir(ctlDir).catch(() => [] as string[]);
  await Promise.all(names.filter((n) => n.startsWith("done-")).map((n) => rm(path.join(ctlDir, n), { force: true }).catch(() => {})));
}

/**
 * Runs one request: the clean-up before, the command, the sweep, the clean-up after, the done report. Rejects when the
 * clean-up fails (the caller then stops: no report is written, the gate times out).
 */
export async function runOnce(request: RunRequest, options: SupervisorOptions): Promise<DoneReport> {
  const started = Date.now();
  await clearReports(options.ctlDir);
  await cleanWorker(options, "before");
  const argv = Object.hasOwn(options.commands, request.mode) ? options.commands[request.mode] : undefined;
  let report: DoneReport;
  if (argv === undefined) {
    report = { v: 1, id: request.id, mode: request.mode, exitCode: null, signal: null, timedOut: false, ms: 0, error: "unknown mode" };
  } else if ((await readCancelId(options.inDir)) === request.id) {
    // the gate gave up on the call before its command started: it is not started
    report = { v: 1, id: request.id, mode: request.mode, exitCode: null, signal: null, timedOut: false, ms: Date.now() - started, cancelled: true };
  } else {
    const result = await runCommand(argv, options, async () => (await readCancelId(options.inDir)) === request.id);
    report = { v: 1, id: request.id, mode: request.mode, ...result, ms: Date.now() - started };
  }
  sweepContainer(options);
  await cleanWorker(options, "after");
  await writeAtomic(path.join(options.ctlDir, doneFileName(request.id)), `${JSON.stringify(report)}\n`);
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
 * The loop. It cleans first (what a previous container left in `/out`). A request seen at boot
 * is not run (a restarted supervisor never runs an old request again: the gate waiting for it
 * times out instead). Rejects when a clean-up fails: the supervisor then exits, and the container
 * restarts empty.
 */
export async function supervise(options: SupervisorOptions): Promise<void> {
  sweepContainer(options);
  await cleanWorker(options, "before");
  await clearReports(options.ctlDir);
  let last = (await readRunRequest(options.inDir))?.id ?? null;
  options.onIdle?.();
  while (!options.signal?.aborted) {
    const request = await readRunRequest(options.inDir);
    if (request !== null && request.id !== last) {
      last = request.id;
      await runOnce(request, options);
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
  for (const name of Object.keys(extra)) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name) || name.startsWith("SKILL_WORKER_") || name.startsWith("SKILL_BASE_")) throw new Error(`SKILL_WORKER_ENV: ${name} is not allowed`);
  }
  const common = { commands: checked, timeoutMs, pollMs: POLL_MS, env: extra as Record<string, string> };
  if (canSweep()) {
    // In a container, nothing of the clean-up can be moved or turned off by the environment, and
    // the command never runs as the supervisor's user.
    if (process.getuid?.() !== SUPERVISOR_UID) throw new Error("in a container the supervisor starts as root (capabilities KILL, SETUID, SETGID only) and runs the command as 10001");
    return {
      ...common,
      inDir: "/in",
      outDir: "/out",
      ctlDir: "/ctl",
      tmpDir: "/tmp",
      scratchDirs: ["/dev/shm", "/dev/mqueue"],
      runAs: { uid: COMMAND_UID, gid: COMMAND_UID },
      sysvIpc: true,
      sweep: true,
    };
  }
  // on a workstation (tests): the folders may be named, /tmp is emptied only when named, no sweep
  return {
    ...common,
    inDir: env["SKILL_WORKER_IN"] ?? "/in",
    outDir: env["SKILL_WORKER_OUT"] ?? "/out",
    ctlDir: env["SKILL_WORKER_CTL"] ?? "/ctl",
    tmpDir: env["SKILL_WORKER_TMP"] ?? null,
    scratchDirs: [],
    runAs: null,
    sysvIpc: false,
    sweep: false,
  };
}

/** The cleaner's entry (`--clean`): the job in its environment, exit 0 when all is clean. */
async function cleanerMain(): Promise<void> {
  try {
    const job = JSON.parse(process.env[CLEAN_ENV] ?? "null") as CleanJob | null;
    if (job === null || !Array.isArray(job.dirs) || !job.dirs.every((d) => typeof d === "string" && path.isAbsolute(d))) process.exit(2);
    await cleanUp({ dirs: job.dirs, sysvIpc: job.sysvIpc === true, sweep: job.sweep === true });
    process.exit(0);
  } catch {
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename) {
  if (process.argv[2] === "--clean") {
    await cleanerMain();
  } else {
    const options = optionsFromEnv(process.env);
    if (!existsSync(options.inDir) || !existsSync(options.outDir) || !existsSync(options.ctlDir)) {
      process.stderr.write("supervisor: the /in, /out or /ctl folder is missing\n");
      process.exit(1);
    }
    process.umask(0o022);
    process.stdout.write(`${JSON.stringify({ event: "supervisor.ready", modes: Object.keys(options.commands), sweep: options.sweep, commandUid: options.runAs?.uid ?? null })}\n`);
    const onIdle = () => void process.stdout.write(`${JSON.stringify({ event: "supervisor.idle" })}\n`);
    supervise({ ...options, onIdle }).catch(() => {
      process.stderr.write("supervisor: a clean-up failed, stopping (the container restarts)\n");
      process.exit(1);
    });
  }
}
