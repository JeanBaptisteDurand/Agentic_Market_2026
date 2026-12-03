/**
 * job.json: strict validation, without any dependency (the worker image has no node_modules).
 * Every field is checked; unknown fields are refused. File checks (existence, size, duration) come later.
 */
import { LIMITS, OUTPUT } from "../limits.ts";
import type { Plan, Resolution, Segment } from "../types.ts";
import { WorkerError } from "./errors.ts";
import { checkClipName } from "./paths.ts";
import { type Cue, parseSrt } from "./srt.ts";
import { toDisplayText } from "./text.ts";

export type ValidJob = {
  clips: string[];
  /** Null when the job has no plan (allowed for the analysis only). */
  plan: Plan | null;
  targetSeconds: number;
  resolution: Resolution;
  cues: Cue[];
};

const JOB_FIELDS = ["clips", "plan", "targetSeconds", "subtitles", "resolution"] as const;
const PLAN_FIELDS = ["segments"] as const;
const SEGMENT_FIELDS = ["clip", "from", "to", "caption"] as const;

/** Parses and validates job.json. Throws WorkerError. */
export function parseJob(text: string, options: { requirePlan: boolean }): ValidJob {
  if (Buffer.byteLength(text, "utf8") > LIMITS.maxJobBytes) {
    throw new WorkerError("INVALID_JOB", `job.json: more than ${LIMITS.maxJobBytes} bytes`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new WorkerError("INVALID_JOB", "job.json: not valid JSON");
  }
  return validateJob(raw, options);
}

/** Validates a parsed job. Throws WorkerError. */
export function validateJob(raw: unknown, options: { requirePlan: boolean }): ValidJob {
  const job = asRecord(raw, "job", JOB_FIELDS);

  if (!Array.isArray(job.clips) || job.clips.length === 0) {
    throw new WorkerError("INVALID_JOB", "clips: must be a non-empty array of file names");
  }
  if (job.clips.length > LIMITS.maxClips) {
    throw new WorkerError("TOO_MANY_CLIPS", `clips: ${LIMITS.maxClips} clips at most`);
  }
  const clips = job.clips.map((name: unknown, i: number) => checkClipName(name, `clips[${i}]`));
  if (new Set(clips.map((name) => name.toLowerCase())).size !== clips.length) {
    throw new WorkerError("INVALID_JOB", "clips: the same file is listed twice");
  }

  let targetSeconds: number = LIMITS.defaultTargetSeconds;
  if (job.targetSeconds !== undefined) {
    const value = job.targetSeconds;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new WorkerError("BAD_TARGET", "targetSeconds: must be a number");
    }
    if (value < LIMITS.minTargetSeconds || value > LIMITS.maxTargetSeconds) {
      throw new WorkerError(
        "BAD_TARGET",
        `targetSeconds: must be between ${LIMITS.minTargetSeconds} and ${LIMITS.maxTargetSeconds}`,
      );
    }
    targetSeconds = value;
  }

  let resolution: Resolution = OUTPUT.defaultResolution;
  if (job.resolution !== undefined) {
    if (job.resolution !== "720p" && job.resolution !== "480p") {
      throw new WorkerError("INVALID_JOB", 'resolution: must be "720p" or "480p"');
    }
    resolution = job.resolution;
  }

  let cues: Cue[] = [];
  if (job.subtitles !== undefined) {
    if (typeof job.subtitles !== "string") throw new WorkerError("BAD_SUBTITLES", "subtitles: must be SRT text");
    cues = parseSrt(job.subtitles);
  }

  let plan: Plan | null = null;
  if (job.plan !== undefined) plan = validatePlan(job.plan, clips);
  else if (options.requirePlan) throw new WorkerError("INVALID_JOB", "plan: required to render");

  return { clips, plan, targetSeconds, resolution, cues };
}

/** Validates an edit plan against the job's clip names. Throws WorkerError. */
export function validatePlan(raw: unknown, clips: readonly string[]): Plan {
  const plan = asRecord(raw, "plan", PLAN_FIELDS);
  if (!Array.isArray(plan.segments) || plan.segments.length === 0) {
    throw new WorkerError("INVALID_JOB", "plan.segments: must be a non-empty array");
  }
  if (plan.segments.length > LIMITS.maxSegments) {
    throw new WorkerError("INVALID_JOB", `plan.segments: ${LIMITS.maxSegments} segments at most`);
  }
  let total = 0;
  const segments = plan.segments.map((item: unknown, i: number): Segment => {
    const where = `plan.segments[${i}]`;
    const segment = asRecord(item, where, SEGMENT_FIELDS);
    if (typeof segment.clip !== "string" || !clips.includes(segment.clip)) {
      throw new WorkerError("UNKNOWN_CLIP", `${where}.clip: not one of the job's clips`);
    }
    const from = seconds(segment.from, `${where}.from`);
    const to = seconds(segment.to, `${where}.to`);
    if (from < 0) throw new WorkerError("BAD_TIMES", `${where}.from: must not be negative`);
    if (to <= from) throw new WorkerError("BAD_TIMES", `${where}.to: must be after from`);
    if (to - from < LIMITS.minSegmentSeconds) {
      throw new WorkerError("BAD_TIMES", `${where}: shorter than ${LIMITS.minSegmentSeconds} s`);
    }
    total += to - from;
    const result: Segment = { clip: segment.clip, from, to };
    const caption = checkCaption(segment.caption, `${where}.caption`);
    if (caption) result.caption = caption;
    return result;
  });
  if (total > LIMITS.maxTotalClipSeconds) {
    throw new WorkerError("BAD_TIMES", `plan: longer than ${LIMITS.maxTotalClipSeconds} s in total`);
  }
  return { segments };
}

/** A clip's frame size, by clip name. */
export type FrameSizes = ReadonlyMap<string, { width: number; height: number }>;

/**
 * Pixels the render's decoders hold at once: it opens one decoder per segment, each with frames
 * of its clip's size (compared with `LIMITS.maxDecodePixels`). A clip missing from `sizes` counts
 * as nothing: `validatePlan` refuses it.
 */
export function decodePixels(segments: readonly Pick<Segment, "clip">[], sizes: FrameSizes): number {
  let total = 0;
  for (const segment of segments) {
    const size = sizes.get(segment.clip);
    if (size) total += size.width * size.height;
  }
  return total;
}

/** A caption as it will be drawn (display text on one line), or null when absent or empty. */
function checkCaption(value: unknown, where: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.length > LIMITS.maxCaptionChars * 4) {
    throw new WorkerError("BAD_CAPTION", `${where}: must be a short string`);
  }
  const display = toDisplayText(value).replace(/\n/g, " ");
  if (display.length > LIMITS.maxCaptionChars) {
    throw new WorkerError("BAD_CAPTION", `${where}: ${LIMITS.maxCaptionChars} characters at most`);
  }
  return display.length > 0 ? display : null;
}

/** A time in seconds, rounded to the millisecond. */
function seconds(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new WorkerError("BAD_TIMES", `${where}: must be a number of seconds`);
  }
  return Math.round(value * 1000) / 1000;
}

function asRecord(value: unknown, where: string, fields: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WorkerError("INVALID_JOB", `${where}: must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) {
      const shown = /^[A-Za-z0-9_]{1,32}$/.test(key) ? ` "${key}"` : "";
      throw new WorkerError("INVALID_JOB", `${where}: unknown field${shown}`);
    }
  }
  return value as Record<string, unknown>;
}
