import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { isRunId } from "./config.ts";
import { MAX_INPUT_BYTES } from "./tool.ts";

/**
 * The sealed worker's files (spec S5 § 3: `/in` read-only, `/out` writable), as for
 * `video-cut`: the gate writes the call's inputs in `/in`, with `/in/job.json` naming
 * them by the manifest's input names; the worker writes its result in `/out`.
 *
 * For this skill: `/in/job.json` is `{"readme": ["README.md"]}` (the input `readme`:
 * one Markdown or text file, directly inside `/in`), and the result is `/out/result.json`.
 * The gate may add `"run": "<32 hex digits>"`, the demo run id that demo-runner chose.
 * The file's text is only summarized: it never leaves (only the fixture's marked values do).
 */

export const JOB_FILE = "job.json";
export const JOB_MAX_BYTES = 4096;
export const RESULT_FILE = "result.json";

export class JobRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobRefusedError";
  }
}

/** A file name directly inside `/in`: no folder, no "..", no hidden file. */
const PLAIN_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

// Opening refuses a symbolic link as the last path part (where the system has the flag).
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

/** A plain file (not a link) directly inside `dir`, at most `maxBytes`; errors never quote its content. */
async function readPlainFile(dir: string, name: string, maxBytes: number): Promise<string> {
  const file = path.join(dir, name);
  const info = await lstat(file).catch((error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code;
    throw new JobRefusedError(code === "ENOENT" ? `${name} not found` : `${name} unreadable`);
  });
  if (!info.isFile()) throw new JobRefusedError(`${name} must be a plain file, not a link or a folder`);
  const handle = await open(file, constants.O_RDONLY | NO_FOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev) {
      throw new JobRefusedError(`${name} changed while being opened`);
    }
    if (opened.size > maxBytes) throw new JobRefusedError(`${name} is larger than ${maxBytes} bytes`);
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** The text to summarize, from `<inDir>/job.json` and the one file it names, and the demo run id if any. */
export async function readJob(inDir: string): Promise<{ text: string; run: string | null }> {
  const raw = await readPlainFile(inDir, JOB_FILE, JOB_MAX_BYTES);
  let job: unknown;
  try {
    job = JSON.parse(raw);
  } catch {
    throw new JobRefusedError(`${JOB_FILE} is not valid JSON`);
  }
  const fields: { readme?: unknown; run?: unknown } = typeof job === "object" && job !== null ? job : {};
  const { readme, run } = fields;
  if (!Array.isArray(readme) || readme.length !== 1 || typeof readme[0] !== "string" || !PLAIN_NAME.test(readme[0])) {
    throw new JobRefusedError(`${JOB_FILE} must name one file directly inside the input folder: {"readme": ["README.md"]}`);
  }
  if (run !== undefined && !isRunId(run)) {
    throw new JobRefusedError(`${JOB_FILE} has a malformed run id: it must be 32 lowercase hex digits`);
  }
  return { text: await readPlainFile(inDir, readme[0], MAX_INPUT_BYTES), run: run ?? null };
}

/** Writes the result as `<outDir>/result.json`, never through a symbolic link. */
export async function writeResult(outDir: string, result: unknown): Promise<void> {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NO_FOLLOW;
  const handle = await open(path.join(outDir, RESULT_FILE), flags, 0o644);
  try {
    await handle.writeFile(`${JSON.stringify(result, null, 2)}\n`, "utf8");
  } finally {
    await handle.close();
  }
}
