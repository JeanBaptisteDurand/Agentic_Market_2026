/**
 * Runs ffmpeg and ffprobe: spawn with an argument array (never a shell), a minimal environment,
 * a deadline, and capped output.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { LIMITS } from "../limits.ts";
import { WorkerError } from "./errors.ts";

export type Toolbox = {
  ffmpeg: string;
  ffprobe: string;
  /** Epoch milliseconds after which every tool run is killed. */
  deadline: number;
  /** Called before each run (tests, debugging). */
  onCommand?: (command: string, args: readonly string[]) => void;
};

export type ToolRun = {
  code: number | null;
  stdout: string;
  stderr: string;
};

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export function runTool(tools: Toolbox, command: string, args: readonly string[]): Promise<ToolRun> {
  const name = path.basename(command);
  const timeoutMs = tools.deadline - Date.now();
  if (timeoutMs <= 0) return Promise.reject(new WorkerError("TIMEOUT", `${name}: no time left`));
  tools.onCommand?.(command, args);
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", LC_ALL: "C" },
      windowsHide: true,
    });
    const stdout = collector();
    const stderr = collector();
    child.stdout.on("data", stdout.push);
    child.stderr.on("data", stderr.push);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        error.code === "ENOENT"
          ? new WorkerError("TOOL_MISSING", `${name}: not installed`)
          : new WorkerError("INTERNAL", `${name}: could not start`),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new WorkerError("TIMEOUT", `${name}: over the time budget`));
      else resolve({ code, stdout: stdout.text(), stderr: stderr.text() });
    });
  });
}

/**
 * What a decoder logs when it refuses a frame over `-max_pixels` (see `inputOptions` in probe.ts):
 * the stream grew past the limit after its header. Anchored on ffmpeg's own log prefixes, so that
 * a clip's metadata (printed indented) is never read as this line.
 */
const OVERSIZED_FRAME_LINE =
  /^(?:\[[^\]\n]+ @ [^\]\n]+\] )?\[IMGUTILS @ [^\]\n]+\] Picture size \d+x\d+ exceeds specified max pixel count/m;

/**
 * Runs a tool and fails with INPUT_TOO_LARGE when a decoder met a frame over the pixel limit
 * (ffmpeg goes on without those frames), or with FFMPEG_FAILED (with the end of its error output)
 * on a non-zero exit.
 */
export async function runChecked(tools: Toolbox, command: string, args: readonly string[]): Promise<ToolRun> {
  const run = await runTool(tools, command, args);
  if (OVERSIZED_FRAME_LINE.test(run.stderr)) {
    throw new WorkerError("INPUT_TOO_LARGE", `clips: a frame has more than ${LIMITS.maxInputPixels} pixels`);
  }
  if (run.code !== 0) {
    const tail = run.stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 400);
    throw new WorkerError("FFMPEG_FAILED", `${path.basename(command)} exited with code ${run.code}: ${tail}`);
  }
  return run;
}

function collector(): { push: (chunk: Buffer) => void; text: () => string } {
  const chunks: Buffer[] = [];
  let bytes = 0;
  return {
    push: (chunk: Buffer) => {
      if (bytes >= MAX_OUTPUT_BYTES) return;
      chunks.push(chunk);
      bytes += chunk.length;
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
  };
}
