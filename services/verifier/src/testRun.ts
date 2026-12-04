/**
 * The network-less test run (spec S5 § 8.3): the verifier's own inputs, the image built here,
 * no network, `/in` read-only and `/out`; then the outputs and the connection attempts.
 *
 * - The test plan is ours: `plans/<skill>.json` when we wrote one, otherwise one derived from
 *   the manifest's tool (a short text for text inputs, a 2-second clip for video inputs).
 * - Connection attempts are read from what the worker printed and wrote (`ECONNREFUSED`,
 *   `ENETUNREACH`, `EAI_AGAIN`…). That is the worker's own word, so it only adds evidence:
 *   with no network, none of them could succeed.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SkillManifest } from "@am/sdk";
import type { SandboxRunner } from "./docker.ts";
import type { RunOutput } from "./types.ts";

export type TestFile = { name: string; kind: "text" | "video" };

export type TestPlan = {
  /** The mode the test runs (its command is the worker's for that mode). */
  mode: string;
  /**
   * The worker's commands per mode (argv), when the plan names them: the commands the supervisor
   * runs in the skill machine (`SKILL_WORKER_COMMANDS` of the wrapper stage). Null: the package's
   * own exec-form `ENTRYPOINT` + `CMD`, as mode `run`.
   */
  modes: Record<string, string[]> | null;
  files: TestFile[];
  job: Record<string, unknown>;
  expectOutputs: string[];
};

const PLANS_DIR = join(import.meta.dirname, "..", "plans");
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const SAMPLE_TEXT = "# Test input\n\nA short document written by the verifier for the network-less test run.\n";

/** Our plan for a skill id, or null. */
export async function readPlan(skillId: string, dir = PLANS_DIR): Promise<TestPlan | null> {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(skillId)) return null;
  let text: string;
  try {
    text = await readFile(join(dir, `${skillId}.json`), "utf8");
  } catch {
    return null;
  }
  const json = JSON.parse(text) as Partial<TestPlan>;
  const modes = json.modes && typeof json.modes === "object" ? Object.fromEntries(Object.entries(json.modes).map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : []])) : null;
  return {
    mode: typeof json.mode === "string" ? json.mode : "run",
    modes,
    files: Array.isArray(json.files) ? (json.files as TestFile[]) : [],
    job: json.job && typeof json.job === "object" ? json.job : {},
    expectOutputs: Array.isArray(json.expectOutputs) ? json.expectOutputs.map(String) : [],
  };
}

/** A plan derived from the manifest's tool, when we have no plan of ours. Null when no input can be made. */
export function derivePlan(manifest: SkillManifest): TestPlan | null {
  const job: Record<string, unknown> = {};
  const files: TestFile[] = [];
  for (const input of manifest.tool.inputs) {
    if (input.type === "text") {
      job[input.name] = "Test input.".slice(0, input.maxLength);
      continue;
    }
    const types = input.mediaTypes;
    let file: TestFile | null = null;
    if (types.some((t) => t.startsWith("text/") || t === "application/json")) file = { name: `${input.name}.md`, kind: "text" };
    else if (types.some((t) => t.startsWith("video/"))) file = { name: `${input.name}.mp4`, kind: "video" };
    if (file === null) return null;
    files.push(file);
    job[input.name] = [file.name];
  }
  return { mode: "run", modes: null, files, job, expectOutputs: [] };
}

export interface TestInputMaker {
  make(file: TestFile, path: string): Promise<void>;
}

/** Text files are written directly; a video is made by the host's ffmpeg (`testsrc` and `sine`, 2 s). */
export function hostInputMaker(ffmpeg = "ffmpeg"): TestInputMaker {
  return {
    async make(file, path) {
      if (file.kind === "text") {
        await writeFile(path, SAMPLE_TEXT, { mode: 0o644 });
        return;
      }
      const args = ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-y", path];
      await new Promise<void>((resolve, reject) => {
        execFile(ffmpeg, args, { timeout: 60_000 }, (error) => (error ? reject(new Error("ffmpeg could not make the test clip")) : resolve()));
      });
    },
  };
}

const NETWORK_ERRORS = /\b(?:ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|ENOTFOUND|ECONNRESET|ETIMEDOUT)\b|network (?:is )?unreachable|connection refused|getaddrinfo|name not resolved|could not resolve host|temporary failure in name resolution/gi;
const OUTPUT_TOTAL_CAP = 512 * 1024 * 1024;

export function countNetworkAttempts(texts: string[]): number {
  let count = 0;
  for (const text of texts) count += (text.match(NETWORK_ERRORS) ?? []).length;
  return count;
}

export type TestRunOutcome = {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  outputs: RunOutput[];
  networkAttempts: number;
  problems: string[];
};

/** Runs the plan in the sandbox. Throws only for the verifier's own failures (no input could be made). */
export async function runTestPlan(options: { plan: TestPlan; command: string[]; imageRef: string; sandbox: SandboxRunner; inputs: TestInputMaker; timeoutMs?: number }): Promise<TestRunOutcome> {
  const { plan } = options;
  const work = await mkdtemp(join(tmpdir(), "verifier-run-"));
  const inDir = join(work, "in");
  const outDir = join(work, "out");
  try {
    await mkdir(inDir, { mode: 0o755 });
    await mkdir(outDir);
    // The worker runs as its own non-root user: /out must be writable by it.
    await chmod(outDir, 0o777);
    await chmod(work, 0o755);
    for (const file of plan.files) {
      if (!FILE_NAME.test(file.name) || file.name === "job.json") throw new Error(`bad test file name in the plan: ${file.name}`);
      await options.inputs.make(file, join(inDir, file.name));
    }
    await writeFile(join(inDir, "job.json"), `${JSON.stringify(plan.job)}\n`, { mode: 0o644 });

    const result = await options.sandbox.run({ imageRef: options.imageRef, inDir, outDir, command: options.command, timeoutMs: options.timeoutMs ?? 120_000 });

    const outputs: RunOutput[] = [];
    const texts: string[] = [result.stdout, result.stderr];
    const problems: string[] = [];
    let total = 0;
    const entries = await readdir(outDir).catch(() => [] as string[]);
    for (const name of entries.sort()) {
      const info = await lstat(join(outDir, name));
      if (!info.isFile()) {
        problems.push(`the worker wrote something other than a file in /out: ${name.slice(0, 64)}`);
        continue;
      }
      total += info.size;
      if (total > OUTPUT_TOTAL_CAP) {
        problems.push("the worker wrote more than 512 MB to /out");
        break;
      }
      const bytes = await readFile(join(outDir, name));
      outputs.push({ name: name.slice(0, 64), bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
      if (/\.(?:json|txt|log|md)$/i.test(name) && bytes.length <= 256 * 1024) texts.push(bytes.toString("utf8"));
    }
    if (result.outputExceeded) problems.push("the worker wrote past the limit of /out and was stopped");
    if (result.timedOut) problems.push("the worker did not finish in time");
    else if (result.exitCode !== 0) problems.push(`the worker exited with code ${result.exitCode}`);
    for (const expected of plan.expectOutputs) {
      if (!outputs.some((o) => o.name === expected)) problems.push(`the worker did not write ${expected}`);
    }
    return {
      ok: problems.length === 0,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      outputs,
      networkAttempts: countNetworkAttempts(texts),
      problems,
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
