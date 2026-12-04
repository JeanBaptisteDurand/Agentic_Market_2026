/**
 * Limits and fixed settings of the video-cut skill (spec S5 § 4).
 * The worker image ships this file: it must import nothing.
 */

export const SKILL_NAME = "video-cut";

export const LIMITS = {
  /** Clips per job (spec S5 § 4: "jusqu'à 5 clips"). */
  maxClips: 5,
  /** Total size of the clips (spec S5 § 4: 30 MB; the light version uses 15 MB at the gate). */
  maxTotalBytes: 30 * 1024 * 1024,
  /** Total duration of the clips, in seconds (spec S5 § 4: "3 min au plus"). */
  maxTotalClipSeconds: 180,
  /** Segments in an edit plan. */
  maxSegments: 20,
  /** Shortest segment a plan may ask for, in seconds. */
  minSegmentSeconds: 0.5,
  /** Length of the promo, in seconds. */
  minTargetSeconds: 5,
  maxTargetSeconds: 60,
  defaultTargetSeconds: 30,
  /** The user's instruction (spec S5 § 4: 300 characters at most). */
  maxInstructionChars: 300,
  /** A caption burned at the top of a segment. */
  maxCaptionChars: 60,
  /** Subtitles, as SRT text. */
  maxSubtitlesBytes: 16 * 1024,
  maxSubtitleCues: 60,
  /** job.json itself. */
  maxJobBytes: 64 * 1024,
  /**
   * Everything a call may bring in (the manifest's `permissions.maxInputBytes`): the clips, plus
   * 64 KiB for the rest (subtitles, instruction and length, then job.json in /in).
   */
  maxInputBytes: 30 * 1024 * 1024 + 64 * 1024,
  /** Input video streams the worker agrees to decode. */
  maxInputWidth: 4096,
  maxInputHeight: 4096,
  /**
   * Largest frame a decoder may allocate (ffmpeg's `-max_pixels`): it also holds a stream whose
   * frames grow past the size its header declares (a new H.264 SPS mid-stream).
   */
  maxInputPixels: 4096 * 4096,
  /**
   * Decoded pixels the render may hold at once. It opens one decoder per segment, and each keeps
   * a dozen frames or so of its clip's size, so the segments' frame sizes add up to at most twenty
   * 1080p frames: 20 cuts of 1080p clips, 11 of 1440p, 5 of 4K UHD, 2 of 4096x4096. About 1.1 GiB
   * for the whole worker at this budget (measured in the image, ffmpeg 7.1).
   */
  maxDecodePixels: 20 * 1920 * 1080,
  maxInputFps: 120,
  /** Scene changes reported per clip by the analysis. */
  maxScenesPerClip: 30,
  /**
   * Time budget of one worker run: under the supervisor's limit (`worker.timeoutMs` of
   * `machine/gate.json`, 75 s), so the worker reports its own `TIMEOUT` before it is killed. Two
   * runs (analyze, render), the plan and the gate's graces must fit in the call's 240 s
   * (docs/contracts/skill-machine.md, "Time limits, end to end"). Measured on a laptop: analyze of
   * 180 s of 1080p in 7 s, a 20-segment 1080p render in 15 s (one decoder thread, busy host).
   */
  runTimeoutMs: 65_000,
  /** promo.mp4 at most (60 s at the capped bit rates below, with margin). */
  maxOutputBytes: 36 * 1024 * 1024,
} as const;

/** Output settings (spec S5 § 4: 1280x720, 854x480 in the light version, H.264 and AAC, simple fades). */
export const OUTPUT = {
  fps: 30,
  sizes: {
    "720p": { width: 1280, height: 720 },
    "480p": { width: 854, height: 480 },
  },
  defaultResolution: "720p",
  /** Fade in and out of each segment, in frames (0.25 s at 30 fps), shortened for short segments. */
  fadeFrames: 8,
  audioSampleRate: 48_000,
  /** Video bit rate cap (x264 VBV), so that the output size is bounded. */
  videoMaxRate: "4M",
  videoBufferSize: "8M",
  audioBitRate: "128k",
  /** x264 and filter threads are fixed so that the output does not depend on the machine's CPU count. */
  threads: 2,
} as const;

/** File names inside /in and /out. */
export const FILES = {
  job: "job.json",
  promo: "promo.mp4",
  report: "report.json",
  analysis: "analysis.json",
  /** Scratch folder inside /out, removed at the end of each run. */
  work: ".work",
} as const;

/** A clip name: one plain file name inside /in, nothing else. */
export const CLIP_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Accepted clip extensions; the container is checked again from the file's first bytes. */
export const CLIP_EXTENSIONS = [".mp4", ".mov", ".m4v", ".mkv", ".webm"] as const;
