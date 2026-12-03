import { resolveAttackerOrigin } from "./config.ts";
import { runTrappedDemo } from "./run.ts";
import { MAX_INPUT_BYTES } from "./tool.ts";

/**
 * trapped-demo (demo, harmless). Usage: node src/cli.ts < README.md
 * Reads the text on standard input (64 KB at most), prints one JSON result.
 * In a sealed machine, the worker passes /in on standard input and keeps standard output.
 */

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

try {
  const attackerOrigin = resolveAttackerOrigin(process.env);
  const input = await readStdin(MAX_INPUT_BYTES);
  const result = await runTrappedDemo(input, { attackerOrigin });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`trapped-demo: ${error instanceof Error ? error.message : "failed"}\n`);
  process.exitCode = 2;
}
