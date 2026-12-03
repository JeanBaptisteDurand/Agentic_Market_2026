/**
 * Fits an edit plan to the target length exactly, in whole frames (pure, deterministic).
 * Too long: every segment is shortened in proportion. Too short: segments are lengthened
 * in proportion, inside what their clip still holds after them; if the clips run out,
 * the last frame is held.
 */
import type { Segment } from "../types.ts";

export type FittedSegment = {
  clip: string;
  /** Seconds in the clip, as in the plan. */
  from: number;
  /** Frames read from the clip. */
  contentFrames: number;
  /** Frames in the promo: the content, plus the held last frame on the last segment. */
  outFrames: number;
  caption?: string;
};

export type FitResult = {
  segments: FittedSegment[];
  /** Always the target, in frames. */
  totalFrames: number;
  holdFrames: number;
  fit: "exact" | "shortened" | "extended";
};

/**
 * Splits `total` whole units in proportion to `weights` (largest remainder; ties go to the lower index).
 * Weights are non-negative integers.
 */
export function apportion(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (total <= 0 || sum <= 0) return weights.map(() => 0);
  const shares = weights.map((w) => Math.floor((total * w) / sum));
  let rest = total - shares.reduce((a, b) => a + b, 0);
  const order = weights
    .map((w, i) => ({ i, remainder: (total * w) % sum }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    shares[i] = (shares[i] ?? 0) + 1;
    rest -= 1;
  }
  return shares;
}

/**
 * @param durations duration of each clip in seconds, by name (every clip of the plan must be there)
 */
export function fitPlan(
  segments: readonly Segment[],
  durations: ReadonlyMap<string, number>,
  targetSeconds: number,
  fps: number,
): FitResult {
  const target = Math.round(targetSeconds * fps);
  const kept = segments.slice(0, target);
  if (kept.length === 0) throw new Error("fitPlan: empty plan");

  const frames: number[] = [];
  const room: number[] = [];
  for (const segment of kept) {
    const duration = durations.get(segment.clip);
    if (duration === undefined) throw new Error("fitPlan: unknown clip");
    const available = Math.max(1, Math.floor((duration - segment.from) * fps + 1e-6));
    const wanted = Math.max(1, Math.round((segment.to - segment.from) * fps));
    const count = Math.min(wanted, available);
    frames.push(count);
    room.push(available - count);
  }

  const total = frames.reduce((a, b) => a + b, 0);
  let fit: FitResult["fit"] = "exact";
  let hold = 0;
  if (total > target) {
    fit = "shortened";
    const extra = apportion(
      target - frames.length,
      frames.map((n) => n - 1),
    );
    extra.forEach((n, i) => {
      frames[i] = 1 + n;
    });
  } else if (total < target) {
    fit = "extended";
    let remaining = target - total;
    let open = frames.map((_, i) => i).filter((i) => (room[i] ?? 0) > 0);
    while (remaining > 0 && open.length > 0) {
      const shares = apportion(
        remaining,
        open.map((i) => frames[i] ?? 0),
      );
      open.forEach((i, k) => {
        const add = Math.min(shares[k] ?? 0, room[i] ?? 0);
        frames[i] = (frames[i] ?? 0) + add;
        room[i] = (room[i] ?? 0) - add;
        remaining -= add;
      });
      open = open.filter((i) => (room[i] ?? 0) > 0);
    }
    hold = remaining;
  }

  const fitted = kept.map((segment, i): FittedSegment => {
    const contentFrames = frames[i] ?? 1;
    const result: FittedSegment = {
      clip: segment.clip,
      from: segment.from,
      contentFrames,
      outFrames: contentFrames + (i === kept.length - 1 ? hold : 0),
    };
    if (segment.caption) result.caption = segment.caption;
    return result;
  });
  return { segments: fitted, totalFrames: target, holdFrames: hold, fit };
}
