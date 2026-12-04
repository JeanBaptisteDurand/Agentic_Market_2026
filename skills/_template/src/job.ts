/**
 * The worker's side of the sealed machine (docs/contracts/skill-machine.md § 2): what it reads in
 * `/in` and how it writes to `/out`. Keep this file as it is unless your inputs change.
 *
 * The gate writes the call's files in `/in` under its own names (`document-1.txt`) and
 * `/in/job.json`, which names them by the manifest's inputs:
 *   { "document": ["document-1.txt"], "lookup": "sealed network" }
 * A text input the caller left out is absent; a files input left out is an empty list.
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
/** The manifest's `maxTotalBytes` of `document` (the gate checks it too, before any payment). */
export const MAX_DOCUMENT_BYTES = 1_048_576;
/** The manifest's `maxLength` of `lookup`. */
export const MAX_LOOKUP_CHARS = 200;
/** The name of the output file: the gate config's `outputs.report.file`. */
export const REPORT_FILE = "report.json";

/** A file name the gate can give: no folder, no hidden file, no `..`. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type Job = { document: string; lookup: string | undefined };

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
  const { document, lookup } = json as Record<string, unknown>;
  if (!Array.isArray(document) || document.length !== 1) throw new JobRefused("document: exactly one file is needed");
  const name = document[0];
  if (typeof name !== "string" || !SAFE_NAME.test(name) || name === JOB_FILE) throw new JobRefused("document: bad file name");
  if (lookup !== undefined && (typeof lookup !== "string" || Array.from(lookup).length > MAX_LOOKUP_CHARS)) throw new JobRefused(`lookup: a text of ${MAX_LOOKUP_CHARS} characters at most`);
  return { document: name, lookup: lookup as string | undefined };
}

/** The text of the job's document. */
export async function readDocument(inDir: string, job: Job): Promise<string> {
  return utf8(await readPlainFile(inDir, job.document, MAX_DOCUMENT_BYTES), "document");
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
