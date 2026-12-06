/**
 * The worker's command, as the sealed machine runs it (the Dockerfile's ENTRYPOINT and CMD):
 *
 *   node src/cli.ts --in /in --out /out
 *
 * Reads the job and its trade history in `/in`, writes `/out/report.json`. Exit code 0 when done,
 * 2 when the job is refused (nothing written, the call is not charged), 1 on any other failure.
 * Its own output is discarded by the machine: it prints one short line, never the content.
 */
import { parseArgs } from "node:util";
import { NotText } from "./csv.ts";
import { JobRefused, MAX_REPORT_BYTES, readJob, readTradesFile, REPORT_FILE, writeOutput } from "./job.ts";
import { tradePnl } from "./pnl.ts";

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
  const bytes = await readTradesFile(values.in, job);
  let report;
  try {
    report = tradePnl(bytes, job.options);
  } catch (error) {
    if (error instanceof NotText) throw new JobRefused(error.message);
    throw error;
  }
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (Buffer.byteLength(text, "utf8") > MAX_REPORT_BYTES) throw new Error(`the report would be larger than ${MAX_REPORT_BYTES} bytes`);
  await writeOutput(values.out, REPORT_FILE, text);
  process.stdout.write(`${REPORT_FILE} written: ${report.trades} trades\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`worker: ${error instanceof Error ? error.message : "failed"}\n`);
  process.exitCode = error instanceof JobRefused ? 2 : 1;
}
