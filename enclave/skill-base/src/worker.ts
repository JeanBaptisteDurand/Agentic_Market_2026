/**
 * The gate's side of the worker (docs/contracts/skill-machine.md, "The worker channel"): files
 * in the three volumes the containers share, and nothing else (no socket, no network between them).
 *
 * - `/in` (the gate writes, the worker reads): the inputs of one call, `job.json`, and the run
 *   request `/in/.skill-base/run.json`;
 * - `/out` (the creator's command writes, the gate reads): the outputs;
 * - `/ctl` (the supervisor writes, as root; the gate and the command only read): the done report
 *   `/ctl/done-<id>.json`. The command cannot write it, so a report there means the supervisor saw
 *   the command end, killed what was left and cleaned up.
 *
 * One call at a time on the whole machine (`WorkerSlot`): `/in` holds one payer's files only, and
 * the slot is held until the supervisor has reported (or the time is over), even when the caller
 * stopped waiting, so the next call never meets the previous one's files or processes.
 */
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { CANCEL_FILE, CLEAN_TIMEOUT_MS, CONTROL_DIR, doneFileName, POLL_MS, RUN_FILE, type DoneReport } from "../worker/supervisor.ts";

export { CANCEL_FILE, CONTROL_DIR, RUN_FILE, doneFileName };

/** A file name the gate writes or reads: one plain name, no folder, no `..`, no hidden file. */
export const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export type WorkerExit =
  | { ok: true; exitCode: number | null; signal: string | null; timedOut: boolean; ms: number; cancelled?: boolean }
  | { ok: false; reason: "no-answer" };

export class OutputError extends Error {
  override name = "OutputError";
}

/**
 * How long after the time limit the gate still waits for the done report, by default. The gate's
 * clock starts when it writes the request; the supervisor's time limit starts later, and its report
 * comes after more bounded steps: its poll, the clean-up before the command and the clean-up after
 * it (each at most `CLEAN_TIMEOUT_MS`, a slower one stops the supervisor without a report). So a
 * worker killed at its time limit is reported at most ≈ 20.1 s after it; 5 s more for the files
 * and the scheduling. (It was 15 s: two slow clean-ups, such as a `/tmp` full of a render's
 * frames, turned a worker that ran out of time into a no-answer, and freed the slot while the
 * supervisor was still cleaning up.)
 */
export const DEFAULT_GRACE_MS = POLL_MS + 2 * CLEAN_TIMEOUT_MS + 5_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

/** Removes everything inside a folder (links are removed, never followed); errors are ignored. */
export async function emptyDir(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(names.map((name) => rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {})));
}

/** Writes one input file in `dir` under a name the gate chose, never through a link, readable by the worker. */
export async function writeInputFile(dir: string, name: string, bytes: Uint8Array): Promise<void> {
  if (!SAFE_FILE_NAME.test(name)) throw new Error("unsafe input file name");
  // O_EXCL: the gate emptied the folder; a file already there is refused, links included
  const handle = await open(path.join(dir, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o644);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

/**
 * Reads one file the worker wrote: a plain file directly in `dir` (no link, no folder), at most
 * `maxBytes`, opened without following links and checked to be the file inspected.
 * Throws `OutputError` (missing, not a plain file, too large); its message names the file only.
 */
export async function readOutputFile(dir: string, name: string, maxBytes: number): Promise<Buffer> {
  if (!SAFE_FILE_NAME.test(name)) throw new OutputError("unsafe output file name");
  const file = path.join(dir, name);
  const info = await lstat(file).catch(() => null);
  if (info === null) throw new OutputError(`${name} is missing`);
  if (!info.isFile()) throw new OutputError(`${name} is not a plain file`);
  if (info.size > maxBytes) throw new OutputError(`${name} is larger than ${maxBytes} bytes`);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (handle === null) throw new OutputError(`${name} cannot be opened`);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev) throw new OutputError(`${name} changed while being read`);
    if (opened.size > maxBytes) throw new OutputError(`${name} is larger than ${maxBytes} bytes`);
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export type FileWorkerOptions = {
  inDir: string;
  outDir: string;
  /** The supervisor's folder of done reports (`/ctl`). */
  ctlDir: string;
  /** The supervisor's time limit for one command (ms); default 120 s. */
  timeoutMs?: number;
  /** How long after the time limit the gate still waits for the done report (ms); default `DEFAULT_GRACE_MS` (≈ 25 s). */
  graceMs?: number;
  pollMs?: number;
};

/** Runs commands in the worker container through the two shared folders. */
export class FileWorker {
  readonly inDir: string;
  readonly outDir: string;
  readonly ctlDir: string;
  readonly timeoutMs: number;
  /** How long after the time limit the gate still waits for the done report (ms). */
  readonly graceMs: number;
  readonly #pollMs: number;

  constructor(options: FileWorkerOptions) {
    this.inDir = options.inDir;
    this.outDir = options.outDir;
    this.ctlDir = options.ctlDir;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
    this.#pollMs = options.pollMs ?? 100;
  }

  /** Empties `/in` (the gate's own files; `/out` is the supervisor's to empty, before each command). */
  async clear(): Promise<void> {
    await emptyDir(this.inDir);
  }

  /**
   * Asks the supervisor to run `mode` on what is in `/in` now, and waits for its report. Never
   * throws for the worker's sake: a worker that never answers gives `no-answer` after the time
   * limit and the grace.
   *
   * When `signal` aborts (the kit cut the call: its deadline, or its payment's window), the gate
   * asks the supervisor to stop this run (`/in/.skill-base/cancel.json`): the command's process group
   * is killed at the supervisor's next poll, and the report comes as for any run, so the slot is
   * freed as soon as nothing of the call is left (security review 2, goal 6, "What remains": a cut
   * call's worker ran on to its own time limit and held the machine's only worker).
   */
  async run(mode: string, signal?: AbortSignal): Promise<WorkerExit> {
    const id = randomBytes(16).toString("hex");
    const control = path.join(this.inDir, CONTROL_DIR);
    await mkdir(control, { recursive: true, mode: 0o755 });
    await writeControlFile(control, RUN_FILE, JSON.stringify({ v: 1, id, mode }));
    let cancelling: Promise<void> | null = null;
    const cancel = () => {
      cancelling ??= writeControlFile(control, CANCEL_FILE, JSON.stringify({ v: 1, id })).catch(() => {});
    };
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    try {
      const deadline = Date.now() + this.timeoutMs + this.graceMs;
      while (Date.now() < deadline) {
        // only the supervisor's folder: a report the command wrote anywhere else is never read
        const report = await readOutputFile(this.ctlDir, doneFileName(id), 4096).catch(() => null);
        if (report !== null) {
          const done = parseDone(report.toString("utf8"), id);
          if (done !== null) return { ok: true, exitCode: done.exitCode, signal: done.signal, timedOut: done.timedOut, ms: done.ms, ...(done.cancelled ? { cancelled: true } : {}) };
        }
        await sleep(this.#pollMs);
      }
      return { ok: false, reason: "no-answer" };
    } finally {
      signal?.removeEventListener("abort", cancel);
      await cancelling;
    }
  }
}

/** Writes a control file in `/in/.skill-base` atomically (a temporary name, then a rename), readable by the worker. */
async function writeControlFile(control: string, name: string, text: string): Promise<void> {
  const temp = path.join(control, `${name}.tmp`);
  await rm(temp, { force: true });
  await writeFile(temp, text, { mode: 0o644, flag: "wx" });
  await rename(temp, path.join(control, name));
}

function parseDone(text: string, id: string): DoneReport | null {
  try {
    const json = JSON.parse(text) as Partial<DoneReport>;
    if (json.v !== 1 || json.id !== id) return null;
    return {
      v: 1,
      id,
      mode: String(json.mode ?? ""),
      exitCode: typeof json.exitCode === "number" ? json.exitCode : null,
      signal: typeof json.signal === "string" ? json.signal : null,
      timedOut: json.timedOut === true,
      ms: typeof json.ms === "number" && Number.isFinite(json.ms) ? json.ms : 0,
      ...(json.cancelled === true ? { cancelled: true } : {}),
    };
  } catch {
    return null;
  }
}

export class SlotBusyError extends Error {
  override name = "SlotBusyError";
}

/**
 * One call at a time on the machine, with a bounded queue. `use(work)` resolves with the work's
 * result; the slot is released only when `work` has settled, whatever the caller does meanwhile.
 */
export class WorkerSlot {
  #tail: Promise<void> = Promise.resolve();
  /** Calls not finished yet: the one running and those waiting. */
  #pending = 0;
  readonly #maxWaiting: number;

  constructor(options: { maxWaiting?: number } = {}) {
    this.#maxWaiting = options.maxWaiting ?? 4;
  }

  /** True while a call runs (a new one would wait). */
  get busy(): boolean {
    return this.#pending > 0;
  }

  /** Calls waiting behind the one running. */
  get waiting(): number {
    return Math.max(0, this.#pending - 1);
  }

  /** Throws `SlotBusyError` at once when the queue is full (one running plus `maxWaiting`). */
  use<T>(work: () => Promise<T>): Promise<T> {
    if (this.#pending > this.#maxWaiting) return Promise.reject(new SlotBusyError("the skill's worker is busy: try again in a minute"));
    this.#pending++;
    const previous = this.#tail;
    let release!: () => void;
    this.#tail = new Promise<void>((resolve) => (release = resolve));
    return previous.then(async () => {
      try {
        return await work();
      } finally {
        this.#pending--;
        release();
      }
    });
  }
}
