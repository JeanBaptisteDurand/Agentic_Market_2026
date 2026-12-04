/**
 * The worker's command, as the sealed machine runs it (the Dockerfile's ENTRYPOINT and CMD):
 *
 *   node src/cli.ts --in /in --out /out
 *
 * Reads the job and its document in `/in`, writes `/out/report.json`. Exit code 0 when done,
 * 2 when the job is refused (nothing written, the call is not charged), 1 on any other failure.
 * Its own output is discarded by the machine: it prints one short line, never the content.
 */
import { parseArgs } from "node:util";
import { countWords, parseLookup } from "./count.ts";
import { JobRefused, REPORT_FILE, readDocument, readJob, writeOutput } from "./job.ts";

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
  const text = await readDocument(values.in, job);
  const report = countWords(text, parseLookup(job.lookup));
  await writeOutput(values.out, REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${REPORT_FILE} written: ${report.words} words\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`worker: ${error instanceof Error ? error.message : "failed"}\n`);
  process.exitCode = error instanceof JobRefused ? 2 : 1;
}
