/**
 * ffprobe: durations and formats (spec S5 § 4, step 1). The demuxer is forced from the file's
 * first bytes, and only the `file` protocol is allowed, so a crafted file (a playlist, a concat
 * list) cannot make ffmpeg open anything else.
 */
import { LIMITS } from "../limits.ts";
import { WorkerError } from "./errors.ts";
import { type Toolbox, runChecked } from "./exec.ts";
import type { ClipFile } from "./paths.ts";

export type Probe = {
  durationSeconds: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
};

/**
 * Input options for one clip: only the file protocol, a forced demuxer, and a decoder held to
 * one thread and to frames of at most `LIMITS.maxInputPixels`. The header's frame size is checked
 * by `parseProbe`; `-max_pixels` refuses frames that grow past the limit later in the stream, and
 * one thread stops each decoder from holding a frame per thread (the render opens one decoder per
 * segment; `LIMITS.maxDecodePixels` caps their total).
 */
export function inputOptions(clip: Pick<ClipFile, "container">): string[] {
  return [
    "-threads",
    "1",
    "-max_pixels",
    String(LIMITS.maxInputPixels),
    "-protocol_whitelist",
    "file",
    "-f",
    clip.container,
  ];
}

export function probeArgs(clip: Pick<ClipFile, "path" | "container">): string[] {
  return [
    "-v",
    "error",
    ...inputOptions(clip),
    "-show_entries",
    "format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate,duration",
    "-of",
    "json",
    clip.path,
  ];
}

type ProbeStream = {
  codec_type?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
};

/** Reads ffprobe's JSON. `where` names the clip in error messages. */
export function parseProbe(json: string, where: string): Probe {
  let data: { streams?: ProbeStream[]; format?: { duration?: string } };
  try {
    data = JSON.parse(json) as typeof data;
  } catch {
    throw new WorkerError("UNSUPPORTED_FORMAT", `${where}: unreadable`);
  }
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video) throw new WorkerError("UNSUPPORTED_FORMAT", `${where}: no video stream`);
  const width = video.width ?? 0;
  const height = video.height ?? 0;
  if (!(width > 0 && height > 0)) throw new WorkerError("UNSUPPORTED_FORMAT", `${where}: unknown frame size`);
  const durationSeconds = positive(video.duration) ?? positive(data.format?.duration);
  if (durationSeconds === undefined) throw new WorkerError("UNSUPPORTED_FORMAT", `${where}: unknown duration`);
  const fps = rate(video.avg_frame_rate) ?? rate(video.r_frame_rate) ?? 0;
  if (width > LIMITS.maxInputWidth || height > LIMITS.maxInputHeight) {
    throw new WorkerError("INPUT_TOO_LARGE", `${where}: frame larger than ${LIMITS.maxInputWidth}x${LIMITS.maxInputHeight}`);
  }
  if (fps > LIMITS.maxInputFps) {
    throw new WorkerError("INPUT_TOO_LARGE", `${where}: more than ${LIMITS.maxInputFps} frames per second`);
  }
  return {
    durationSeconds: Math.round(durationSeconds * 1000) / 1000,
    width,
    height,
    fps: Math.round(fps * 1000) / 1000,
    hasAudio: streams.some((stream) => stream.codec_type === "audio"),
  };
}

export async function probeClip(tools: Toolbox, clip: ClipFile): Promise<Probe> {
  const run = await runChecked(tools, tools.ffprobe, probeArgs(clip));
  return parseProbe(run.stdout, `clip "${clip.name}"`);
}

/** Duration of a file we wrote ourselves (the promo). */
export async function probeDuration(tools: Toolbox, file: string): Promise<number> {
  const run = await runChecked(tools, tools.ffprobe, [
    "-v",
    "error",
    "-protocol_whitelist",
    "file",
    "-show_entries",
    "format=duration",
    "-of",
    "json",
    file,
  ]);
  const data = JSON.parse(run.stdout) as { format?: { duration?: string } };
  const duration = positive(data.format?.duration);
  if (duration === undefined) throw new WorkerError("OUTPUT_CHECK_FAILED", "promo.mp4: unknown duration");
  return duration;
}

/** The ffmpeg version, from `ffmpeg -version` (also checks that ffmpeg runs). */
export async function ffmpegVersion(tools: Toolbox): Promise<string> {
  const run = await runChecked(tools, tools.ffmpeg, ["-hide_banner", "-version"]);
  const match = /ffmpeg version (\S+)/.exec(run.stdout);
  return match?.[1] ?? "unknown";
}

function positive(value: string | undefined): number | undefined {
  const n = Number(value);
  return value !== undefined && Number.isFinite(n) && n > 0 ? n : undefined;
}

function rate(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const [num, den] = value.split("/").map(Number);
  if (num === undefined || den === undefined || !Number.isFinite(num) || !Number.isFinite(den) || den === 0) {
    return undefined;
  }
  const n = num / den;
  return n > 0 ? n : undefined;
}
