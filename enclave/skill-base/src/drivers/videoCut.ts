/**
 * The video-cut driver (spec S5 § 4; skills/video-cut/README.md, "One paid call, seen from the
 * gate"). The plan purchase is a two-phase run, so the worker never needs a network:
 *
 * 1. the clips go to `/in` as `clips-<n><ext>`, and `/in/job.json` = `{ clips, targetSeconds,
 *    subtitles? }` without a plan; the worker runs `analyze` and writes `/out/analysis.json`;
 * 2. the gate reads it strictly (`readAnalysis`: the worker is the creator's code), and buys the
 *    plan itself: `makePlan` builds the prompt, the gate makes the one paid x402 call to the
 *    gateway (0.015 USDC, I16 and the daily cap), and reads the answer strictly; an unusable
 *    answer, or a refused purchase, gives the deterministic fallback plan;
 * 3. the gate adds the plan to `/in/job.json`; the worker runs `render` and writes
 *    `/out/promo.mp4` and `/out/report.json`.
 */
import {
  LIMITS,
  makePlan,
  parseSecondsInput,
  PlanParseError,
  readAnalysis,
  validateJob,
  WorkerError,
  type Job,
  type PlanModelRequest,
} from "@am/skill-video-cut";
import { InputError, type RunInputs } from "../inputs.ts";
import { readOutputFile, writeInputFile } from "../worker.ts";
import { exitProblem, failure, outputProblem, readOutputs, writeJsonFile, type Driver } from "./types.ts";
import { JOB_FILE } from "./single.ts";

const ANALYSIS_FILE = "analysis.json";
const ANALYSIS_MAX_BYTES = 1024 * 1024;

type VideoCutJob = { job: Job; instruction: string };

/** The job without a plan, from the call's inputs; throws `InputError` (before the payment). */
export function videoCutJob(inputs: RunInputs): VideoCutJob {
  const clips = inputs.files["clips"] ?? [];
  if (clips.length === 0) throw new InputError("clips: at least one clip is needed");
  let targetSeconds: number;
  try {
    targetSeconds = parseSecondsInput(inputs.texts["seconds"]);
  } catch (error) {
    throw new InputError(error instanceof WorkerError ? error.message : "seconds: a whole number");
  }
  const subtitleFiles = inputs.files["subtitles"] ?? [];
  let subtitles: string | undefined;
  if (subtitleFiles[0] !== undefined) {
    try {
      subtitles = new TextDecoder("utf-8", { fatal: true }).decode(subtitleFiles[0].bytes);
    } catch {
      throw new InputError("subtitles: the SRT file is not UTF-8 text");
    }
  }
  const job: Job = { clips: clips.map((c) => c.name), targetSeconds, ...(subtitles === undefined ? {} : { subtitles }) };
  try {
    validateJob(job, { requirePlan: false });
  } catch (error) {
    throw new InputError(error instanceof WorkerError ? `${error.code}: ${error.message}` : "the job is refused");
  }
  return { job, instruction: inputs.texts["instruction"] ?? "" };
}

/** The worker's error code from its report (`{ ok: false, error: { code } }`), when readable. */
async function refusalCode(outDir: string, file: string): Promise<string | null> {
  try {
    const json = JSON.parse((await readOutputFile(outDir, file, 64 * 1024)).toString("utf8")) as { error?: { code?: unknown } };
    const code = json.error?.code;
    return typeof code === "string" && /^[A-Z_]{1,40}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

export const videoCutDriver: Driver = {
  check(inputs) {
    videoCutJob(inputs);
  },
  async run({ inputs, manifest, config, worker, signal, buyPlan }) {
    const { job, instruction } = videoCutJob(inputs);
    for (const file of inputs.files["clips"] ?? []) await writeInputFile(worker.inDir, file.name, file.bytes);
    await writeJsonFile(worker.inDir, JOB_FILE, job);

    // 1. analyze
    const analyzed = await worker.run("analyze", signal);
    const analyzeProblem = exitProblem(analyzed, analyzed.ok && analyzed.exitCode === 2 ? await refusalCode(worker.outDir, ANALYSIS_FILE) : null);
    if (analyzeProblem) return analyzeProblem;
    let clips;
    try {
      clips = readAnalysis((await readOutputFile(worker.outDir, ANALYSIS_FILE, ANALYSIS_MAX_BYTES)).toString("utf8"), job.clips);
    } catch {
      return failure(502, "bad-analysis", "the worker's analysis is not usable");
    }
    if (signal.aborted) throw new Error("aborted");

    // 2. the plan, bought by the gate (one paid call), or the fallback
    let plan;
    try {
      const client = {
        async complete(request: PlanModelRequest): Promise<string> {
          if (buyPlan === null) throw new Error("no plan buyer on this machine");
          return buyPlan({ ...request, ...(config.plan?.model ? { model: config.plan.model } : {}) });
        },
      };
      plan = await makePlan(client, { clips, instruction, targetSeconds: job.targetSeconds ?? LIMITS.defaultTargetSeconds });
    } catch (error) {
      if (error instanceof PlanParseError) return failure(422, error.code, "no plan can be made from these clips");
      throw error;
    }
    if (signal.aborted) throw new Error("aborted");

    // 3. render
    await writeJsonFile(worker.inDir, JOB_FILE, { ...job, plan: plan.plan });
    const rendered = await worker.run("render", signal);
    const renderProblem = exitProblem(rendered, rendered.ok && rendered.exitCode === 2 ? await refusalCode(worker.outDir, "report.json") : null);
    if (renderProblem) return renderProblem;
    try {
      return { status: 200, body: { outputs: await readOutputs(worker.outDir, manifest, config) } };
    } catch (error) {
      return outputProblem(error);
    }
  },
};
