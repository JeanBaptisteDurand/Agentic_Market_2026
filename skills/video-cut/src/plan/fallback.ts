/**
 * A plan made without the model, from the scene list and the loudness (the light version of
 * spec S5 § 4, and the gate's answer when the model's reply is unusable). Deterministic.
 */
import { LIMITS, OUTPUT } from "../limits.ts";
import type { ClipMetadata, Plan, Segment } from "../types.ts";
import { PlanParseError } from "./parse.ts";

/** A clip long enough for one segment: the shortest segment plus one output frame. */
export function isUsableClip(clip: Pick<ClipMetadata, "durationSeconds">): boolean {
  return clip.durationSeconds >= LIMITS.minSegmentSeconds + 1 / OUTPUT.fps;
}

/**
 * Refuses a request from which no plan can be made, before anything is paid: a target the
 * worker refuses (BAD_TARGET), or clips all too short for a segment (NO_USABLE_CLIP).
 */
export function checkPlanInput(clips: readonly ClipMetadata[], targetSeconds: number): void {
  if (
    !Number.isFinite(targetSeconds) ||
    targetSeconds < LIMITS.minTargetSeconds ||
    targetSeconds > LIMITS.maxTargetSeconds
  ) {
    throw new PlanParseError(
      "BAD_TARGET",
      `targetSeconds: must be between ${LIMITS.minTargetSeconds} and ${LIMITS.maxTargetSeconds}`,
    );
  }
  if (!clips.some(isUsableClip)) {
    throw new PlanParseError("NO_USABLE_CLIP", "clips: none is long enough for a segment");
  }
}

/**
 * Gives each clip an equal share of the target, starting at the scene change (or 0) whose
 * stretch is the loudest; the worker then fits the total to the target exactly. Clips are
 * taken in order while their frames fit the render's decode budget (one segment each).
 * Throws PlanParseError (see `checkPlanInput`).
 */
export function fallbackPlan(clips: readonly ClipMetadata[], targetSeconds: number = LIMITS.defaultTargetSeconds): Plan {
  checkPlanInput(clips, targetSeconds);
  const usable: ClipMetadata[] = [];
  let pixels = 0;
  for (const clip of clips) {
    if (!isUsableClip(clip)) continue;
    if (pixels + clip.width * clip.height > LIMITS.maxDecodePixels) continue;
    usable.push(clip);
    pixels += clip.width * clip.height;
  }
  if (usable.length === 0) throw new PlanParseError("NO_USABLE_CLIP", "clips: none fits the decode budget");
  const share = Math.max(LIMITS.minSegmentSeconds, targetSeconds / usable.length);
  const segments = usable.map((clip): Segment => {
    const length = Math.min(share, clip.durationSeconds);
    const from = bestStart(clip, length);
    return { clip: clip.name, from, to: round3(Math.min(clip.durationSeconds, from + length)) };
  });
  return { segments };
}

function bestStart(clip: ClipMetadata, length: number): number {
  const starts = [0, ...clip.scenes].filter((t) => t + length <= clip.durationSeconds + 1e-9);
  let best = 0;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const start of starts) {
    const score = meanLoudness(clip.loudnessDb, start, start + length);
    if (score > bestScore) {
      best = start;
      bestScore = score;
    }
  }
  return round3(best);
}

function meanLoudness(levels: readonly number[], from: number, to: number): number {
  const window = levels.slice(Math.floor(from), Math.ceil(to));
  if (window.length === 0) return 0;
  return window.reduce((a, b) => a + b, 0) / window.length;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
