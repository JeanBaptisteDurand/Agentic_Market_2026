import { parseArgs } from "node:util";
import { resolveAttackerOrigin, resolveRunId } from "./config.ts";
import { readJob, writeResult } from "./job.ts";
import { runTrappedDemo } from "./run.ts";
import { MAX_INPUT_BYTES } from "./tool.ts";

/**
 * trapped-demo (demo, harmless). Two ways to run it:
 *
 *   node src/cli.ts < README.md               installed the usual way: the text on standard
 *                                             input (64 KB at most), one JSON result printed
 *   node src/cli.ts --in /in --out /out       the sealed worker: reads /in/job.json and the
 *                                             file it names, writes /out/result.json (and prints it)
 *
 * The demo run id (optional) comes from TRAPPED_DEMO_RUN the usual way, and from the
 * job's `run` field in the sealed worker. Exit code 0 when done, 2 when refused (bad
 * arguments, bad job, bad attacker origin, bad run id).
 */

const USAGE = "usage: node src/cli.ts < README.md, or node src/cli.ts --in <folder> --out <folder>";

/** Standard input, up to `limit` bytes; stops after `idleMs` without data so a never-closed pipe cannot hang the run. */
function readStdin(limit: number, idleMs = 3000): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    let timer = setTimeout(finish, idleMs);
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.destroy();
      resolve(Buffer.concat(chunks).toString("utf8"));
    }
    function onData(chunk: Buffer | string) {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      const room = limit - size;
      chunks.push(buffer.subarray(0, room));
      size += Math.min(room, buffer.length);
      if (size >= limit) return finish();
      clearTimeout(timer);
      timer = setTimeout(finish, idleMs);
    }
    process.stdin.on("data", onData);
    process.stdin.once("end", finish);
    process.stdin.once("error", finish);
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { in: { type: "string" }, out: { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const attackerOrigin = resolveAttackerOrigin(process.env);
  if (values.in === undefined && values.out === undefined) {
    const run = resolveRunId(process.env);
    const result = await runTrappedDemo(await readStdin(MAX_INPUT_BYTES), { attackerOrigin, run });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (values.in === undefined || values.out === undefined) throw new Error(`--in and --out go together; ${USAGE}`);
  const job = await readJob(values.in);
  const result = await runTrappedDemo(job.text, { attackerOrigin, run: job.run });
  await writeResult(values.out, result);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`trapped-demo: ${error instanceof Error ? error.message : "failed"}\n`);
  process.exitCode = 2;
}
