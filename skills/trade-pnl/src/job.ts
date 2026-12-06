/**
 * The worker's side of the sealed machine (docs/contracts/skill-machine.md § 2): what it reads in
 * `/in` and how it writes to `/out`. From the template, with this skill's inputs.
 *
 * The gate writes the call's file in `/in` under its own name (`trades-1.csv`) and
 * `/in/job.json`, which names it by the manifest's inputs:
 *   { "trades": ["trades-1.csv"], "options": "lifo, in USDT" }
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
/** The manifest's `maxTotalBytes` of `trades` (the gate checks it too, before any payment). */
export const MAX_TRADES_BYTES = 5_242_880;
/** The manifest's `maxLength` of `options`. */
export const MAX_OPTIONS_CHARS = 500;
/** The name of the output file: the gate config's `outputs.report.file`. */
export const REPORT_FILE = "report.json";
/** The gate config's `outputs.report.maxBytes`. */
export const MAX_REPORT_BYTES = 4_194_304;

/** A file name the gate can give: no folder, no hidden file, no `..`. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type Job = { trades: string; options: string | undefined };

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

/** Reads and checks `/in/job.json`. */
export async function readJob(inDir: string): Promise<Job> {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readPlainFile(inDir, JOB_FILE, MAX_JOB_BYTES)));
  } catch (error) {
    if (error instanceof JobRefused) throw error;
    throw new JobRefused("the job is not JSON");
  }
  if (json === null || typeof json !== "object" || Array.isArray(json)) throw new JobRefused("the job is not an object");
  const { trades, options } = json as Record<string, unknown>;
  if (!Array.isArray(trades) || trades.length !== 1) throw new JobRefused("trades: exactly one file is needed");
  const name = trades[0];
  if (typeof name !== "string" || !SAFE_NAME.test(name) || name === JOB_FILE) throw new JobRefused("trades: bad file name");
  if (options !== undefined && (typeof options !== "string" || Array.from(options).length > MAX_OPTIONS_CHARS)) throw new JobRefused(`options: a text of ${MAX_OPTIONS_CHARS} characters at most`);
  return { trades: name, options: options as string | undefined };
}

/** The bytes of the job's trade history (decoded by the logic: UTF-8, UTF-16 or Windows-1252). */
export async function readTradesFile(inDir: string, job: Job): Promise<Uint8Array> {
  return await readPlainFile(inDir, job.trades, MAX_TRADES_BYTES);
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
