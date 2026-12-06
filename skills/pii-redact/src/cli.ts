/**
 * The worker's command, as the sealed machine runs it (the Dockerfile's ENTRYPOINT and CMD):
 *
 *   node src/cli.ts --in /in --out /out
 *
 * Reads the job and its documents in `/in`, writes `/out/redacted.json` (the documents, masked)
 * and `/out/report.json` (the counts). Exit code 0 when done, 2 when the job is refused (the call
 * is not charged), 1 on any other failure. Its own output is discarded by the machine: it prints
 * one short line of counts, never a word of the documents.
 */
import { parseArgs } from "node:util";
import { JobRefused, MAX_REDACTED_BYTES, readDocuments, readJob, REDACTED_FILE, REPORT_FILE, writeOutput } from "./job.ts";
import { redactDocuments } from "./redact.ts";

const USAGE = "usage: node src/cli.ts --in <folder> --out <folder>";

async function main(): Promise<void> {
  let values;
  try {
    ({ values } = parseArgs({ options: { in: { type: "string" }, out: { type: "string" } }, strict: true, allowPositionals: false }));
  } catch {
    throw new JobRefused(USAGE);
  }
  if (values.in === undefined || values.out === undefined) throw new JobRefused(USAGE);
  const job = await readJob(values.in);
  const documents = await readDocuments(values.in, job);
  const { redacted, report } = redactDocuments(documents, job.instruction);
  const redactedText = `${JSON.stringify(redacted, null, 2)}\n`;
  if (Buffer.byteLength(redactedText, "utf8") > MAX_REDACTED_BYTES) throw new JobRefused(`the redacted files would be larger than ${MAX_REDACTED_BYTES} bytes`);
  await writeOutput(values.out, REDACTED_FILE, redactedText);
  await writeOutput(values.out, REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
  const total = report.files.reduce((sum, file) => sum + file.total, 0);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  process.stdout.write(`${REDACTED_FILE} and ${REPORT_FILE} written: ${plural(documents.length, "file")}, ${plural(total, "value")} masked\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`worker: ${error instanceof Error ? error.message : "failed"}\n`);
  process.exitCode = error instanceof JobRefused ? 2 : 1;
}
