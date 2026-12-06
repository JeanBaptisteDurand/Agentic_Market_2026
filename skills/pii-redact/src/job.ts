/**
 * The worker's side of the sealed machine (docs/contracts/skill-machine.md § 2): what it reads in
 * `/in` and how it writes to `/out`.
 *
 * The gate writes the call's files in `/in` under its own names (`<input>-<n><ext>` today:
 * `documents-1.md`, `documents-2.csv`…, in the caller's order; never the caller's names), the
 * extension from the file's media type (any `text/*` type the gate knows), and `/in/job.json`,
 * which names them by the manifest's inputs:
 *   { "documents": ["documents-1.md", "documents-2.csv"], "instruction": "also hide Martin Dupont" }
 * The worker takes the names as `job.json` gives them (any safe name) and gives each redacted file
 * back under the same name. A text input the caller left out is absent; other keys (a demo run
 * id) are ignored.
 *
 * Every read is of a plain file directly inside `/in`, opened without following a link, under a
 * size limit; every write is a new plain file directly inside `/out`. Errors name the field,
 * never the content of a file.
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { InputDocument } from "./redact.ts";

/** A refused job: the worker exits 2 and writes nothing (the call is not charged). */
export class JobRefused extends Error {
  override name = "JobRefused";
}

export const JOB_FILE = "job.json";
export const MAX_JOB_BYTES = 64 * 1024;
/** The manifest's `maxCount` of `documents`. */
export const MAX_DOCUMENTS = 20;
/** The manifest's `maxTotalBytes` of `documents` (the gate checks it too, before any payment). */
export const MAX_DOCUMENTS_BYTES = 4 * 1024 * 1024;
/** The manifest's `maxLength` of `instruction`. */
export const MAX_INSTRUCTION_CHARS = 500;
/** The names of the output files: the gate config's `outputs.redacted.file` and `outputs.report.file`. */
export const REDACTED_FILE = "redacted.json";
export const REPORT_FILE = "report.json";
/** The gate config's `outputs.redacted.maxBytes`: a larger result is refused (exit 2, not charged). */
export const MAX_REDACTED_BYTES = 16 * 1024 * 1024;

/** A file name the gate can give: no folder, no hidden file, no `..`. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type Job = { documents: string[]; instruction: string };

/** Reads a plain file directly inside `dir`, at most `maxBytes`, without following a link. */
export async function readPlainFile(dir: string, name: string, maxBytes: number, tooLarge = `an input is larger than ${maxBytes} bytes`): Promise<Uint8Array> {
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
    if (info.size > maxBytes) throw new JobRefused(tooLarge);
    const bytes = new Uint8Array(maxBytes + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) throw new JobRefused(tooLarge);
    }
    return bytes.slice(0, total);
  } finally {
    await handle.close();
  }
}

/** UTF-8 text; a byte order mark is kept, so the redacted file starts like the original. */
function utf8(bytes: Uint8Array, what: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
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
  const { documents, instruction } = json as Record<string, unknown>;
  if (!Array.isArray(documents) || documents.length === 0 || documents.length > MAX_DOCUMENTS) throw new JobRefused(`documents: 1 to ${MAX_DOCUMENTS} files are needed`);
  const names: string[] = [];
  for (const name of documents) {
    if (typeof name !== "string" || !SAFE_NAME.test(name) || name === JOB_FILE) throw new JobRefused("documents: bad file name");
    if (names.includes(name)) throw new JobRefused("documents: a file is named twice");
    names.push(name);
  }
  if (instruction !== undefined && (typeof instruction !== "string" || Array.from(instruction).length > MAX_INSTRUCTION_CHARS)) {
    throw new JobRefused(`instruction: a text of ${MAX_INSTRUCTION_CHARS} characters at most`);
  }
  return { documents: names, instruction: (instruction as string | undefined) ?? "" };
}

/** The job's documents, in order, as text: `MAX_DOCUMENTS_BYTES` at most in all. */
export async function readDocuments(inDir: string, job: Job): Promise<InputDocument[]> {
  const documents: InputDocument[] = [];
  let left = MAX_DOCUMENTS_BYTES;
  const tooLarge = `documents: larger than ${MAX_DOCUMENTS_BYTES} bytes in all`;
  for (const name of job.documents) {
    const bytes = await readPlainFile(inDir, name, left, tooLarge);
    left -= bytes.length;
    documents.push({ file: name, text: utf8(bytes, "a document") });
  }
  return documents;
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
