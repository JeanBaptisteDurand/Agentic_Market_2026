/**
 * The worker run: reads /in/job.json and the clips, writes to /out only.
 * - "analyze": /out/analysis.json (durations, scenes, loudness) for the gate's plan maker;
 * - "render": /out/promo.mp4 and /out/report.json, following the edit plan.
 * On failure it writes the same file with `ok: false` and an error code, and no promo.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { FILES, LIMITS, OUTPUT, SKILL_NAME } from "../limits.ts";
import type { AnalysisReport, ClipMetadata, ErrorReport, RenderReport, RenderedSegment } from "../types.ts";
import { analyzeClip } from "./analyze.ts";
import { WorkerError } from "./errors.ts";
import { type Toolbox, runChecked } from "./exec.ts";
import { fitPlan } from "./fit.ts";
import { type ValidJob, decodePixels, parseJob } from "./job.ts";
import { placeTexts } from "./overlays.ts";
import { type ClipFile, resolveClip } from "./paths.ts";
import { type Probe, ffmpegVersion, probeClip, probeDuration } from "./probe.ts";
import { type RenderOverlay, type RenderSource, buildRenderArgs } from "./render.ts";

export type WorkerMode = "render" | "analyze";

export type WorkerOptions = {
  /** /in in the sealed image; a temporary folder in tests. */
  inDir: string;
  /** /out in the sealed image. */
  outDir: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  timeoutMs?: number;
  /** Called before each ffmpeg or ffprobe run. */
  onCommand?: (command: string, args: readonly string[]) => void;
};

export type WorkerOutcome =
  | { ok: true; mode: "render"; report: RenderReport }
  | { ok: true; mode: "analyze"; report: AnalysisReport }
  | { ok: false; mode: WorkerMode; report: ErrorReport };

/** Largest gap allowed between the promo's measured duration and the target. */
export const DURATION_TOLERANCE_SECONDS = 0.5;

export async function runWorker(mode: WorkerMode, options: WorkerOptions): Promise<WorkerOutcome> {
  const resultFile = path.join(options.outDir, mode === "render" ? FILES.report : FILES.analysis);
  const work = path.join(options.outDir, FILES.work);
  try {
    await rm(resultFile, { force: true });
    if (mode === "render") await rm(path.join(options.outDir, FILES.promo), { force: true });
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    const tools: Toolbox = {
      ffmpeg: options.ffmpegPath ?? "ffmpeg",
      ffprobe: options.ffprobePath ?? "ffprobe",
      deadline: Date.now() + (options.timeoutMs ?? LIMITS.runTimeoutMs),
    };
    if (options.onCommand) tools.onCommand = options.onCommand;
    const job = parseJob(await readJobFile(options.inDir), { requirePlan: mode === "render" });
    const version = await ffmpegVersion(tools);
    const clips = await openClips(tools, options.inDir, job);
    if (mode === "analyze") {
      const report = await analyze(tools, clips);
      await writeJson(work, resultFile, report);
      return { ok: true, mode, report };
    }
    const report = await render(tools, job, clips, options.outDir, work, version);
    await writeJson(work, resultFile, report);
    return { ok: true, mode, report };
  } catch (error) {
    const failure =
      error instanceof WorkerError ? error : new WorkerError("INTERNAL", "unexpected error in the worker");
    const report: ErrorReport = {
      skill: SKILL_NAME,
      kind: mode === "render" ? "render" : "analysis",
      schema: 1,
      ok: false,
      error: { code: failure.code, message: failure.message },
    };
    await mkdir(work, { recursive: true }).catch(() => undefined);
    await writeJson(work, resultFile, report).catch(() => undefined);
    return { ok: false, mode, report };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

type OpenClip = { file: ClipFile; probe: Probe };

async function readJobFile(inDir: string): Promise<string> {
  const file = path.join(inDir, FILES.job);
  let stats;
  try {
    stats = await lstat(file);
  } catch {
    throw new WorkerError("INVALID_JOB", "job.json: not found in /in");
  }
  if (!stats.isFile()) throw new WorkerError("INVALID_JOB", "job.json: not a regular file");
  if (stats.size > LIMITS.maxJobBytes) {
    throw new WorkerError("INVALID_JOB", `job.json: more than ${LIMITS.maxJobBytes} bytes`);
  }
  return readFile(file, "utf8");
}

/** Resolves, sizes and probes every clip of the job, and checks the totals. */
async function openClips(tools: Toolbox, inDir: string, job: ValidJob): Promise<Map<string, OpenClip>> {
  const files: ClipFile[] = [];
  for (const name of job.clips) files.push(await resolveClip(inDir, name));
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (bytes > LIMITS.maxTotalBytes) {
    throw new WorkerError("INPUT_TOO_LARGE", `clips: more than ${LIMITS.maxTotalBytes} bytes in total`);
  }
  const clips = new Map<string, OpenClip>();
  let seconds = 0;
  for (const file of files) {
    const probe = await probeClip(tools, file);
    seconds += probe.durationSeconds;
    clips.set(file.name, { file, probe });
  }
  if (seconds > LIMITS.maxTotalClipSeconds) {
    throw new WorkerError("INPUT_TOO_LARGE", `clips: longer than ${LIMITS.maxTotalClipSeconds} s in total`);
  }
  return clips;
}

async function analyze(tools: Toolbox, clips: Map<string, OpenClip>): Promise<AnalysisReport> {
  const metadata: ClipMetadata[] = [];
  for (const { file, probe } of clips.values()) metadata.push(await analyzeClip(tools, file, probe));
  return { skill: SKILL_NAME, kind: "analysis", schema: 1, ok: true, clips: metadata };
}

async function render(
  tools: Toolbox,
  job: ValidJob,
  clips: Map<string, OpenClip>,
  outDir: string,
  work: string,
  version: string,
): Promise<RenderReport> {
  const plan = job.plan;
  if (!plan) throw new WorkerError("INVALID_JOB", "plan: required to render");
  const durations = new Map<string, number>();
  plan.segments.forEach((segment, i) => {
    const probe = clips.get(segment.clip)?.probe;
    if (!probe) throw new WorkerError("UNKNOWN_CLIP", `plan.segments[${i}].clip: not one of the job's clips`);
    if (segment.to > probe.durationSeconds + 0.05) {
      throw new WorkerError("BAD_TIMES", `plan.segments[${i}].to: after the end of the clip`);
    }
    if (segment.from >= probe.durationSeconds - 1 / OUTPUT.fps) {
      throw new WorkerError("BAD_TIMES", `plan.segments[${i}].from: at or after the end of the clip`);
    }
    durations.set(segment.clip, probe.durationSeconds);
  });
  const sizes = new Map([...clips].map(([name, { probe }]) => [name, probe]));
  if (decodePixels(plan.segments, sizes) > LIMITS.maxDecodePixels) {
    throw new WorkerError(
      "INPUT_TOO_LARGE",
      `plan: its segments decode more than ${LIMITS.maxDecodePixels} pixels at once (use fewer segments or smaller clips)`,
    );
  }

  const { fps } = OUTPUT;
  const frame = OUTPUT.sizes[job.resolution];
  const fit = fitPlan(plan.segments, durations, job.targetSeconds, fps);
  const texts = placeTexts(fit, job.cues, frame, fps);
  const overlays: RenderOverlay[] = [];
  for (const [k, text] of texts.entries()) {
    const file = path.join(work, `text-${k}.rgba`);
    await writeFile(file, text.image.rgba);
    overlays.push({
      file,
      width: text.image.width,
      height: text.image.height,
      x: text.x,
      y: text.y,
      startFrame: text.startFrame,
      endFrame: text.endFrame,
    });
  }

  const sources = new Map<string, RenderSource>();
  for (const [name, { file, probe }] of clips) {
    sources.set(name, { path: file.path, container: file.container, hasAudio: probe.hasAudio });
  }
  const partial = path.join(work, "promo.partial.mp4");
  await runChecked(
    tools,
    tools.ffmpeg,
    buildRenderArgs({
      sources,
      segments: fit.segments,
      totalFrames: fit.totalFrames,
      width: frame.width,
      height: frame.height,
      fps,
      overlays,
      output: partial,
    }),
  );

  const durationSeconds = await probeDuration(tools, partial);
  const targetSeconds = fit.totalFrames / fps;
  if (Math.abs(durationSeconds - targetSeconds) > DURATION_TOLERANCE_SECONDS) {
    throw new WorkerError("OUTPUT_CHECK_FAILED", "promo.mp4: duration differs from the target");
  }
  const promo = path.join(outDir, FILES.promo);
  await rename(partial, promo);
  const output = await hashFile(promo);
  if (output.bytes > LIMITS.maxOutputBytes) {
    await rm(promo, { force: true });
    throw new WorkerError("OUTPUT_CHECK_FAILED", `promo.mp4: more than ${LIMITS.maxOutputBytes} bytes`);
  }

  const segments: RenderedSegment[] = [];
  let start = 0;
  for (const segment of fit.segments) {
    const rendered: RenderedSegment = {
      clip: segment.clip,
      from: segment.from,
      to: round3(segment.from + segment.contentFrames / fps),
      start: round3(start / fps),
      end: round3((start + segment.outFrames) / fps),
    };
    if (segment.caption) rendered.caption = segment.caption;
    segments.push(rendered);
    start += segment.outFrames;
  }
  const inputs: RenderReport["inputs"] = [];
  for (const { file } of clips.values()) inputs.push({ name: file.name, ...(await hashFile(file.path)) });

  return {
    skill: SKILL_NAME,
    kind: "render",
    schema: 1,
    ok: true,
    output: FILES.promo,
    sha256: output.sha256,
    bytes: output.bytes,
    durationSeconds: round3(durationSeconds),
    targetSeconds: round3(targetSeconds),
    width: frame.width,
    height: frame.height,
    fps,
    fit: fit.fit,
    segments,
    holdSeconds: round3(fit.holdFrames / fps),
    captions: texts.filter((text) => text.kind === "caption").length,
    subtitleCues: texts.filter((text) => text.kind === "subtitle").length,
    inputs,
    ffmpeg: version,
  };
}

async function hashFile(file: string): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
    bytes += (chunk as Buffer).length;
  }
  return { bytes, sha256: hash.digest("hex") };
}

/** Writes JSON through the work folder, then renames it into place. */
async function writeJson(work: string, target: string, value: unknown): Promise<void> {
  const temporary = path.join(work, `${path.basename(target)}.partial`);
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, target);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
