/**
 * Entry point of the sealed worker image (no network; sees /in read-only and /out).
 *
 *   node src/worker/main.ts [render|analyze] [--in DIR] [--out DIR]
 *
 * Exit code: 0 done, 2 job refused, 1 processing failed. It prints one line of JSON
 * (status, sizes, durations, codes), never the content of a file.
 */
import { runWorker, type WorkerMode } from "./run.ts";

const REFUSALS = new Set([
  "INVALID_JOB",
  "BAD_CLIP_NAME",
  "TOO_MANY_CLIPS",
  "UNKNOWN_CLIP",
  "BAD_TIMES",
  "BAD_TARGET",
  "BAD_SUBTITLES",
  "BAD_CAPTION",
  "CLIP_NOT_FOUND",
  "CLIP_NOT_FILE",
  "UNSUPPORTED_FORMAT",
  "INPUT_TOO_LARGE",
]);

function parseArgs(argv: string[]): { mode: WorkerMode; inDir: string; outDir: string } {
  let mode: WorkerMode = "render";
  let inDir = "/in";
  let outDir = "/out";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "render" || arg === "analyze") mode = arg;
    else if (arg === "--in") inDir = argv[++i] ?? inDir;
    else if (arg === "--out") outDir = argv[++i] ?? outDir;
    else throw new Error(`unknown argument; usage: main.ts [render|analyze] [--in DIR] [--out DIR]`);
  }
  return { mode, inDir, outDir };
}

async function main(): Promise<number> {
  const { mode, inDir, outDir } = parseArgs(process.argv.slice(2));
  const started = Date.now();
  const outcome = await runWorker(mode, { inDir, outDir });
  const elapsedMs = Date.now() - started;
  if (outcome.ok && outcome.mode === "render") {
    const { bytes, durationSeconds, sha256, segments } = outcome.report;
    console.log(JSON.stringify({ ok: true, mode, bytes, durationSeconds, segments: segments.length, sha256, elapsedMs }));
    return 0;
  }
  if (outcome.ok) {
    console.log(JSON.stringify({ ok: true, mode, clips: outcome.report.clips.length, elapsedMs }));
    return 0;
  }
  const { code } = outcome.report.error;
  console.log(JSON.stringify({ ok: false, mode, code, elapsedMs }));
  return REFUSALS.has(code) ? 2 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : "worker failed");
    process.exitCode = 1;
  },
);
