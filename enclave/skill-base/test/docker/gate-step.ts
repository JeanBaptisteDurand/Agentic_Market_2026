/**
 * One call of the gate's side of the worker channel, run inside a stand-in gate container by
 * `docker.test.ts` (user 1000, `/in` writable, `/out` and `/ctl` read-only, as in our compose).
 * Argument: `{ mode, files: { <name>: <text> }, read: [<output name>], timeoutMs }`.
 * Prints `{ exit, outputs: { <name>: <text> | null } }`.
 */
import { FileWorker, readOutputFile, writeInputFile } from "../../src/worker.ts";

type Step = { mode: string; files: Record<string, string>; read: string[]; timeoutMs: number };

// the worker's polling timers do not hold the process (as in the gate, whose server does)
const keepAlive = setInterval(() => {}, 1_000);
const step = JSON.parse(process.argv[2] ?? "{}") as Step;
const worker = new FileWorker({ inDir: "/in", outDir: "/out", ctlDir: "/ctl", timeoutMs: step.timeoutMs, graceMs: 15_000 });
await worker.clear();
for (const [name, text] of Object.entries(step.files)) await writeInputFile("/in", name, new TextEncoder().encode(text));
const exit = await worker.run(step.mode);
const outputs: Record<string, string | null> = {};
for (const name of step.read) outputs[name] = await readOutputFile("/out", name, 1 << 20).then((b) => b.toString("utf8"), () => null);
process.stdout.write(`${JSON.stringify({ exit, outputs })}\n`);
clearInterval(keepAlive);
