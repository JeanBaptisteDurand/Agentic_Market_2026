/**
 * The worker's side of the sealed machine (docs/contracts/skill-machine.md § 2): what it reads in
 * `/in` and how it writes to `/out`. Keep this file as it is unless your inputs change.
 *
 * The gate writes the call's files in `/in` under its own names (`files-1.sol`, `files-2.txt`: the
 * input's name, the position, the extension of the media type) and `/in/job.json`, which names
 * them by the manifest's inputs:
 *   { "files": ["files-1.sol", "files-2.txt"], "focus": "focus on the vault" }
 * A text input the caller left out is absent; a files input left out is an empty list. The
 * caller's own file names never reach `/in`: the report names each file by its gate name, and
 * `skill_run` maps it back to the caller's path (a bundle may carry its own paths: src/sources.ts).
 *
 * Every read is of a plain file directly inside `/in`, opened without following a link, under a
 * size limit; every write is a new plain file directly inside `/out`. Errors name the field,
 * never the content of a file.
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

/** A refused job: the worker exits 2 and writes nothing (the call is not charged). */
export class JobRefused extends Error {
  override name = "JobRefused";
}

export const JOB_FILE = "job.json";
export const MAX_JOB_BYTES = 64 * 1024;
/** The manifest's `maxCount` of `files` (the gate checks it too, before any payment). */
export const MAX_FILES = 20;
/** The manifest's `maxTotalBytes` of `files`: all files together (the gate checks it too). */
export const MAX_SOURCES_BYTES = 4_194_304;
/** The manifest's `maxLength` of `focus`. */
export const MAX_FOCUS_CHARS = 500;
/** The name of the output file: the gate config's `outputs.report.file`. */
export const REPORT_FILE = "report.json";

/** A file name the gate can give: no folder, no hidden file, no `..`. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type Job = { files: string[]; focus: string | undefined };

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
    if (info.size > maxBytes) throw new JobRefused(`an input is larger than ${maxBytes} bytes`);
    const bytes = new Uint8Array(maxBytes + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) throw new JobRefused(`an input is larger than ${maxBytes} bytes`);
    }
    return bytes.slice(0, total);
  } finally {
    await handle.close();
  }
}

function utf8(bytes: Uint8Array, what: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new JobRefused(`${what} is not UTF-8 text`);
  }
}

/** Reads and checks `/in/job.json`. */
export async function readJob(inDir: string): Promise<Job> {
  let json: unknown;
  try {
    json = JSON.parse(utf8(await readPlainFile(inDir, JOB_FILE, MAX_JOB_BYTES), "the job"));
  } catch (error) {
    if (error instanceof JobRefused) throw error;
    throw new JobRefused("the job is not JSON");
  }
  if (json === null || typeof json !== "object" || Array.isArray(json)) throw new JobRefused("the job is not an object");
  const { files, focus } = json as Record<string, unknown>;
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) throw new JobRefused(`files: 1 to ${MAX_FILES} files are needed`);
  for (const name of files) if (typeof name !== "string" || !SAFE_NAME.test(name) || name === JOB_FILE) throw new JobRefused("files: bad file name");
  if (new Set(files).size !== files.length) throw new JobRefused("files: a file is named twice");
  if (focus !== undefined && (typeof focus !== "string" || Array.from(focus).length > MAX_FOCUS_CHARS)) throw new JobRefused(`focus: a text of ${MAX_FOCUS_CHARS} characters at most`);
  return { files: files as string[], focus: focus as string | undefined };
}

/**
 * The job's files, in order, under one budget of `MAX_SOURCES_BYTES` for all of them. A file that
 * is not UTF-8 is kept with `text: null`: the report lists it as skipped (the call still answers).
 */
export async function readSources(inDir: string, job: Job): Promise<Array<{ name: string; text: string | null }>> {
  const files: Array<{ name: string; text: string | null }> = [];
  let left = MAX_SOURCES_BYTES;
  for (const name of job.files) {
    const bytes = await readPlainFile(inDir, name, left);
    left -= bytes.length;
    let text: string | null;
    try {
      text = utf8(bytes, "a source");
    } catch {
      text = null;
    }
    files.push({ name, text });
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
