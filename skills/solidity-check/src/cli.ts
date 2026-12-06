/**
 * The worker's command, as the sealed machine runs it (the Dockerfile's ENTRYPOINT and CMD):
 *
 *   node src/cli.ts --in /in --out /out
 *
 * Reads the job and its Solidity sources in `/in`, writes `/out/report.json`. Exit code 0 when
 * done, 2 when the job is refused (nothing written, the call is not charged), 1 on any other
 * failure. Its own output is discarded by the machine: it prints one short line, never the code.
 */
import { parseArgs } from "node:util";
import { audit } from "./audit.ts";
import { JobRefused, REPORT_FILE, readJob, readSources, writeOutput } from "./job.ts";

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
  const report = audit(await readSources(values.in, job), job.focus);
  await writeOutput(values.out, REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${REPORT_FILE} written: ${report.files.read.length} sources, ${report.counts.total} findings\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`worker: ${error instanceof Error ? error.message : "failed"}\n`);
  process.exitCode = error instanceof JobRefused ? 2 : 1;
}
