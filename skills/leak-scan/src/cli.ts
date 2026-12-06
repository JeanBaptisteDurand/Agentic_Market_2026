/**
 * The worker's command, as the sealed machine runs it (the Dockerfile's ENTRYPOINT and CMD):
 *
 *   node src/cli.ts --in /in --out /out
 *
 * Reads the job and its files in `/in`, writes `/out/report.json`. Exit code 0 when done (a scan
 * with nothing found, or with every file skipped, is done too), 2 when the job is refused (nothing
 * written, the call is not charged), 1 on any other failure. Its own output is discarded by the
 * machine: it prints one short line of counts, never a path, an excerpt or any content.
 */
import { parseArgs } from "node:util";
import { JobRefused, REPORT_FILE, readInputs, readJob, writeOutput } from "./job.ts";
import { buildReport, reportJson } from "./report.ts";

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
  const report = buildReport(await readInputs(values.in, job), job.scope);
  await writeOutput(values.out, REPORT_FILE, reportJson(report));
  process.stdout.write(`${REPORT_FILE} written: ${report.summary.findings} findings in ${report.summary.filesScanned} files\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`worker: ${error instanceof Error ? error.message : "failed"}\n`);
  process.exitCode = error instanceof JobRefused ? 2 : 1;
}
