/**
 * Strict readers for what the gate receives from others:
 * - the model's answer, turned into a plan the worker will accept (or an error, never a guess);
 * - the worker's analysis.json (the worker is the creator's code: the gate does not trust it).
 */
import { z } from "zod";
import { CLIP_NAME_PATTERN, LIMITS, SKILL_NAME } from "../limits.ts";
import type { ClipMetadata, Plan, Segment } from "../types.ts";
import { WorkerError } from "../worker/errors.ts";
import { decodePixels, validatePlan } from "../worker/job.ts";
import { toDisplayText } from "../worker/text.ts";

export type PlanParseErrorCode =
  | "TOO_LONG"
  | "NOT_JSON"
  | "BAD_SHAPE"
  | "UNKNOWN_CLIP"
  | "BAD_TIMES"
  | "TOO_MANY_SEGMENTS"
  | "INVALID_PLAN"
  | "BAD_ANALYSIS"
  | "BAD_TARGET"
  | "NO_USABLE_CLIP";

/**
 * A refusal of the plan maker: a model answer or an analysis it cannot use, or (BAD_TARGET,
 * NO_USABLE_CLIP) a request from which no plan can be made, refused before any paid call.
 */
export class PlanParseError extends Error {
  readonly code: PlanParseErrorCode;

  constructor(code: PlanParseErrorCode, message: string) {
    super(message);
    this.name = "PlanParseError";
    this.code = code;
  }
}

/** Largest model answer read, in characters. */
export const MAX_ANSWER_CHARS = 16_384;
/** A `to` this far past the end of its clip is pulled back to the end; further is an error. */
const END_TOLERANCE_SECONDS = 0.1;

const SegmentAnswer = z.strictObject({
  clip: z.string().min(1).max(64),
  from: z.number().min(0),
  to: z.number().positive(),
  caption: z.string().max(LIMITS.maxCaptionChars * 4).nullable().optional(),
});

/** The only shape the model may answer with. */
export const PlanAnswerSchema = z.strictObject({
  segments: z.array(SegmentAnswer).min(1).max(LIMITS.maxSegments),
});

/**
 * Reads the model's answer into a plan that `validatePlan` (the worker's own check) accepts.
 * Accepts the JSON object alone, in a code fence, or with text around it. Throws PlanParseError.
 */
export function parsePlanAnswer(answer: string, context: { clips: readonly ClipMetadata[] }): Plan {
  if (answer.length > MAX_ANSWER_CHARS) throw new PlanParseError("TOO_LONG", "answer: too long");
  const parsed = PlanAnswerSchema.safeParse(extractJson(answer));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? issue.path.join(".") : "answer";
    throw new PlanParseError("BAD_SHAPE", `${where}: ${issue?.message ?? "does not match the plan format"}`);
  }
  const durations = new Map(context.clips.map((clip) => [clip.name, clip.durationSeconds]));
  const segments = parsed.data.segments.map((item, i): Segment => {
    const where = `segments.${i}`;
    const duration = durations.get(item.clip);
    if (duration === undefined) throw new PlanParseError("UNKNOWN_CLIP", `${where}.clip: not one of the clips`);
    if (item.to > duration + END_TOLERANCE_SECONDS) {
      throw new PlanParseError("BAD_TIMES", `${where}.to: after the end of the clip`);
    }
    const from = round3(item.from);
    const to = round3(Math.min(item.to, duration));
    if (to - from < LIMITS.minSegmentSeconds) {
      throw new PlanParseError("BAD_TIMES", `${where}: shorter than ${LIMITS.minSegmentSeconds} s, or reversed`);
    }
    const segment: Segment = { clip: item.clip, from, to };
    const caption = toDisplayText(item.caption ?? "")
      .replace(/\n/g, " ")
      .slice(0, LIMITS.maxCaptionChars)
      .trim();
    if (caption.length > 0) segment.caption = caption;
    return segment;
  });
  return checkPlan({ segments }, context.clips);
}

/**
 * The checks every plan passes before the gate writes it into job.json: the render's decode
 * budget, then the worker's own `validatePlan`. Throws PlanParseError.
 */
export function checkPlan(plan: Plan, clips: readonly ClipMetadata[]): Plan {
  const sizes = new Map(clips.map((clip) => [clip.name, clip]));
  if (decodePixels(plan.segments, sizes) > LIMITS.maxDecodePixels) {
    throw new PlanParseError("TOO_MANY_SEGMENTS", "segments: too many for the clips' frame size");
  }
  try {
    return validatePlan(
      plan,
      clips.map((clip) => clip.name),
    );
  } catch (error) {
    if (error instanceof WorkerError) throw new PlanParseError("INVALID_PLAN", error.message);
    throw error;
  }
}

const ClipMetadataSchema = z.strictObject({
  name: z.string().regex(CLIP_NAME_PATTERN),
  durationSeconds: z.number().positive().max(LIMITS.maxTotalClipSeconds),
  width: z.number().int().positive().max(LIMITS.maxInputWidth),
  height: z.number().int().positive().max(LIMITS.maxInputHeight),
  fps: z.number().min(0).max(LIMITS.maxInputFps),
  hasAudio: z.boolean(),
  scenes: z.array(z.number().min(0).max(LIMITS.maxTotalClipSeconds)).max(LIMITS.maxScenesPerClip),
  loudnessDb: z.array(z.number().int().min(-99).max(20)).max(LIMITS.maxTotalClipSeconds + 1),
});

const AnalysisSchema = z.strictObject({
  skill: z.literal(SKILL_NAME),
  kind: z.literal("analysis"),
  schema: z.literal(1),
  ok: z.literal(true),
  clips: z.array(ClipMetadataSchema).min(1).max(LIMITS.maxClips),
});

/**
 * Reads /out/analysis.json as written by the worker, and checks that it describes exactly
 * the job's clips, in order. Throws PlanParseError("BAD_ANALYSIS").
 */
export function readAnalysis(json: string, expectedClips: readonly string[]): ClipMetadata[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new PlanParseError("BAD_ANALYSIS", "analysis.json: not valid JSON");
  }
  const parsed = AnalysisSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new PlanParseError("BAD_ANALYSIS", `analysis.json: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`);
  }
  const names = parsed.data.clips.map((clip) => clip.name);
  if (names.length !== expectedClips.length || names.some((name, i) => name !== expectedClips[i])) {
    throw new PlanParseError("BAD_ANALYSIS", "analysis.json: does not describe the job's clips");
  }
  return parsed.data.clips;
}

/** The JSON value in a model answer: the whole text, a fenced block, or the outermost {...}. */
function extractJson(answer: string): unknown {
  const text = answer.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(text);
  const candidates = [text];
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // try the next form
    }
  }
  throw new PlanParseError("NOT_JSON", "answer: no JSON object found");
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
