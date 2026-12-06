/**
 * The worker's side of the sealed machine (docs/contracts/skill-machine.md § 2): what it reads in
 * `/in` and how it writes to `/out`.
 *
 * The gate writes the call's files in `/in` under its own names, `files-<n><ext>` in the order
 * given, the extension from the file's media type (`files-1.ts`, `files-2.yaml`, `files-3.json`), and
 * `/in/job.json`, which names them by the manifest's inputs:
 *   { "files": ["files-1.ts", "files-2.yaml"], "scope": "skip the tests" }
 * The report names a file by that name: the person's CLI maps it back to the real path.
 * A text input the caller left out is absent; `skill_run` always sends the first text input
 * (`scope`, the person's request), empty when there is none.
 *
 * Every read is of a plain file directly inside `/in`, opened without following a link, under a
 * size limit; every write is a new plain file directly inside `/out`. Errors name the field,
 * never the content of a file.
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { InputFile } from "./bundle.ts";

/** A refused job: the worker exits 2 and writes nothing (the call is not charged). */
export class JobRefused extends Error {
  override name = "JobRefused";
}

export const JOB_FILE = "job.json";
export const MAX_JOB_BYTES = 64 * 1024;
/** The manifest's `maxCount` of `files`. */
export const MAX_INPUT_FILES = 20;
/** The manifest's `maxTotalBytes` of `files` (and its `permissions.maxInputBytes`; the gate checks both before any payment). */
export const MAX_INPUT_BYTES = 8_000_000;
/** The manifest's `maxLength` of `scope`. */
export const MAX_SCOPE_CHARS = 300;
/** The name of the output file: the gate config's `outputs.report.file`. */
export const REPORT_FILE = "report.json";

/** A file name the gate can give: no folder, no hidden file, no `..`. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type Job = { files: string[]; scope: string | undefined };

/** Reads a plain file directly inside `dir`, at most `maxBytes`, without following a link. */
export async function readPlainFile(dir: string, name: string, maxBytes: number): Promise<Uint8Array> {
  if (!SAFE_NAME.test(name)) throw new JobRefused("an input file has a bad name");
  let handle;
  try {
    handle = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new JobRefused(`${name === JOB_FILE ? "the job" : "an input file"} is missing or not a plain file`);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new JobRefused("an input is not a plain file");
    if (info.size > maxBytes) throw new JobRefused(`the inputs are larger than ${MAX_INPUT_BYTES} bytes`);
    // one byte more than the file's size: a file that grew while read fills it and is refused
    const bytes = new Uint8Array(info.size + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (bytesRead === 0 || total + bytesRead === bytes.length) {
        total += bytesRead;
        break;
      }
      total += bytesRead;
    }
    if (total > info.size || total > maxBytes) throw new JobRefused(`the inputs are larger than ${MAX_INPUT_BYTES} bytes`);
    return bytes.subarray(0, total);
  } finally {
    await handle.close();
  }
}

/** Reads and checks `/in/job.json`. */
export async function readJob(inDir: string): Promise<Job> {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readPlainFile(inDir, JOB_FILE, MAX_JOB_BYTES)));
  } catch (error) {
    if (error instanceof JobRefused) throw error;
    throw new JobRefused("the job is not UTF-8 JSON");
  }
  if (json === null || typeof json !== "object" || Array.isArray(json)) throw new JobRefused("the job is not an object");
  const { files, scope } = json as Record<string, unknown>;
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_INPUT_FILES) throw new JobRefused(`files: 1 to ${MAX_INPUT_FILES} files are needed`);
  for (const name of files) if (typeof name !== "string" || !SAFE_NAME.test(name) || name === JOB_FILE) throw new JobRefused("files: bad file name");
  if (new Set(files).size !== files.length) throw new JobRefused("files: a file is named twice");
  if (scope !== undefined && (typeof scope !== "string" || Array.from(scope).length > MAX_SCOPE_CHARS)) throw new JobRefused(`scope: a text of ${MAX_SCOPE_CHARS} characters at most`);
  return { files: files as string[], scope: scope as string | undefined };
}

/** The job's input files, in its order, `MAX_INPUT_BYTES` in all at most. */
export async function readInputs(inDir: string, job: Job): Promise<InputFile[]> {
  const files: InputFile[] = [];
  let left = MAX_INPUT_BYTES;
  for (const name of job.files) {
    const bytes = await readPlainFile(inDir, name, left);
    left -= bytes.length;
    files.push({ name, bytes });
  }
  return files;
}

/** Writes a new plain file directly inside `/out` (never through a link, never over a file). */
export async function writeOutput(outDir: string, name: string, text: string): Promise<void> {
  if (!SAFE_NAME.test(name)) throw new Error("bad output name");
  const handle = await open(join(outDir, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try {
    await handle.writeFile(text, "utf8");
  } finally {
    await handle.close();
  }
}
