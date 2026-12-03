/**
 * Data shared by the gate (networked, ours) and the worker (no network).
 * The worker image ships this file: it holds types only.
 */

export type Resolution = "720p" | "480p";

/** One cut of the edit plan: a time range of a clip, in seconds, with an optional caption. */
export type Segment = {
  /** File name inside /in; must be listed in `job.clips`. */
  clip: string;
  from: number;
  to: number;
  /** Short text burned at the top of the frame while the segment plays. */
  caption?: string;
};

/** The edit plan, in playback order. */
export type Plan = {
  segments: Segment[];
};

/**
 * /in/job.json, written by the gate.
 * `plan` is required to render; the analysis reads `clips` only.
 */
export type Job = {
  clips: string[];
  plan?: Plan;
  /** Length of the promo in seconds (default 30). */
  targetSeconds?: number;
  /** SRT text; cue times are on the promo's timeline. */
  subtitles?: string;
  /** Output size (default "720p"; "480p" is the light version). */
  resolution?: Resolution;
};

/** What the analysis measures for one clip; the plan maker sends it to the model. */
export type ClipMetadata = {
  name: string;
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  /** Scene-change times in seconds, ascending. */
  scenes: number[];
  /** RMS level of each 1-second window in dBFS, rounded; -99 is silence; empty without audio. */
  loudnessDb: number[];
};

/** /out/analysis.json */
export type AnalysisReport = {
  skill: "video-cut";
  kind: "analysis";
  schema: 1;
  ok: true;
  clips: ClipMetadata[];
};

/** A segment as rendered: the source range actually used and its place in the promo, in seconds. */
export type RenderedSegment = Segment & {
  start: number;
  end: number;
};

/** /out/report.json after a render. Deterministic: no clock time, no machine data. */
export type RenderReport = {
  skill: "video-cut";
  kind: "render";
  schema: 1;
  ok: true;
  output: "promo.mp4";
  sha256: string;
  bytes: number;
  /** Measured on the output file. */
  durationSeconds: number;
  targetSeconds: number;
  width: number;
  height: number;
  fps: number;
  /** "shortened" or "extended" when the plan did not add up to the target. */
  fit: "exact" | "shortened" | "extended";
  segments: RenderedSegment[];
  /** Freeze of the last frame, when the clips were too short to reach the target. */
  holdSeconds: number;
  captions: number;
  subtitleCues: number;
  inputs: { name: string; bytes: number; sha256: string }[];
  ffmpeg: string;
};

export type WorkerErrorCode =
  | "INVALID_JOB"
  | "BAD_CLIP_NAME"
  | "TOO_MANY_CLIPS"
  | "UNKNOWN_CLIP"
  | "BAD_TIMES"
  | "BAD_TARGET"
  | "BAD_SUBTITLES"
  | "BAD_CAPTION"
  | "CLIP_NOT_FOUND"
  | "CLIP_NOT_FILE"
  | "UNSUPPORTED_FORMAT"
  | "INPUT_TOO_LARGE"
  | "TOOL_MISSING"
  | "TIMEOUT"
  | "FFMPEG_FAILED"
  | "OUTPUT_CHECK_FAILED"
  | "INTERNAL";

/** report.json or analysis.json when the run fails. The message names fields, never user content. */
export type ErrorReport = {
  skill: "video-cut";
  kind: "render" | "analysis";
  schema: 1;
  ok: false;
  error: { code: WorkerErrorCode; message: string };
};
