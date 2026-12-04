/**
 * A driver runs one paid call on the worker: what it writes in `/in`, which commands it asks the
 * supervisor for, and what it reads back from `/out`. `check` runs before the payment (a refusal
 * there costs nothing); `run` runs once the payment is verified, with the worker slot held.
 */
import type { InnerResult } from "@am/enclave-kit";
import { constants } from "node:fs";
import { open, rm } from "node:fs/promises";
import path from "node:path";
import type { GateConfig } from "../config.ts";
import type { RunInputs, SealedManifest } from "../inputs.ts";
import type { Purchase } from "../plan.ts";
import { OutputError, readOutputFile, SAFE_FILE_NAME, type FileWorker, type WorkerExit } from "../worker.ts";

export type DriverContext = {
  inputs: RunInputs;
  manifest: SealedManifest;
  config: GateConfig;
  worker: FileWorker;
  signal: AbortSignal;
  /** Buys one AI answer for the worker (video-cut's plan); null when this machine has no plan buyer. */
  buyPlan: ((body: Record<string, unknown>) => Promise<string>) | null;
};

export type Driver = {
  /** Before the payment: throws `InputError` when the call cannot succeed. */
  check(inputs: RunInputs): void;
  run(context: DriverContext): Promise<InnerResult>;
};

export type RunOutputs = Record<string, { mediaType: string; data: string } | { text: string }>;

export const failure = (status: number, code: string, message: string): InnerResult => ({ status, body: { error: { code, message } } });

/** The answer of a worker that did not finish well; null when it exited 0. */
export function exitProblem(exit: WorkerExit, refusedCode?: string | null): InnerResult | null {
  if (!exit.ok) return failure(504, "worker-timeout", "the skill's worker did not answer in time");
  if (exit.timedOut) return failure(504, "worker-timeout", "the skill's worker ran out of time");
  if (exit.exitCode === 0) return null;
  if (exit.exitCode === 2) return failure(422, refusedCode ?? "refused", "the skill refused these inputs");
  return failure(500, "worker-failed", "the skill's worker failed");
}

/** Writes a small JSON file in `/in` (replacing the previous one, never through a link). */
export async function writeJsonFile(dir: string, name: string, value: unknown): Promise<void> {
  if (!SAFE_FILE_NAME.test(name)) throw new Error("unsafe file name");
  const file = path.join(dir, name);
  await rm(file, { force: true });
  const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o644);
  try {
    await handle.writeFile(JSON.stringify(value));
  } finally {
    await handle.close();
  }
}

/**
 * The declared outputs, read from `/out` under the names of the gate config: a file becomes
 * `{ mediaType, data }` (base64, the manifest's media type), a text `{ text }` (UTF-8, within its
 * length). Throws `OutputError` when one is missing or does not fit.
 */
export async function readOutputs(outDir: string, manifest: SealedManifest, config: GateConfig): Promise<RunOutputs> {
  const outputs: RunOutputs = {};
  for (const output of manifest.tool.outputs) {
    const where = config.outputs[output.name];
    if (where === undefined) throw new OutputError(`no file for output ${output.name}`);
    const bytes = await readOutputFile(outDir, where.file, where.maxBytes);
    if (output.type === "file") {
      outputs[output.name] = { mediaType: output.mediaType, data: bytes.toString("base64") };
    } else {
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new OutputError(`${where.file} is not UTF-8 text`);
      }
      if (Array.from(text).length > output.maxLength) throw new OutputError(`${where.file} is longer than ${output.maxLength} characters`);
      outputs[output.name] = { text };
    }
  }
  return outputs;
}

/** The answer when the outputs cannot be read: the call is not charged. */
export function outputProblem(error: unknown): InnerResult {
  return failure(502, "bad-output", error instanceof OutputError ? error.message : "the skill's outputs cannot be read");
}
