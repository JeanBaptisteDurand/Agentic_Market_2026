/**
 * Scene changes and loudness of a clip, measured by ffmpeg inside the worker (spec S5 § 4, step 2).
 * The media is parsed here, in the box without network, never in the gate.
 */
import { LIMITS } from "../limits.ts";
import type { ClipMetadata } from "../types.ts";
import { type Toolbox, runChecked } from "./exec.ts";
import type { ClipFile } from "./paths.ts";
import { type Probe, inputOptions } from "./probe.ts";

/** ffmpeg `scdet` threshold, in percent of the largest possible change (ffmpeg suggests 8 to 14). */
export const SCENE_THRESHOLD = 10;
const LOUDNESS_RATE = 8000;
const SILENCE_DB = -99;

export function analysisArgs(clip: Pick<ClipFile, "path" | "container">, hasAudio: boolean): string[] {
  // scdet passes every frame on and logs the scene changes, so the output always gets frames.
  const video = `[0:v]scale=160:-2,scdet=threshold=${SCENE_THRESHOLD}[v]`;
  const audio =
    `[0:a]aresample=${LOUDNESS_RATE},aformat=channel_layouts=mono,` +
    `asetnsamples=n=${LOUDNESS_RATE}:p=0,astats=metadata=1:reset=1,` +
    "ametadata=mode=print:key=lavfi.astats.Overall.RMS_level[a]";
  return [
    "-nostdin",
    "-hide_banner",
    "-nostats",
    "-loglevel",
    "info",
    "-threads",
    "1",
    ...inputOptions(clip),
    "-i",
    clip.path,
    "-filter_complex",
    hasAudio ? `${video};${audio}` : video,
    "-map",
    "[v]",
    ...(hasAudio ? ["-map", "[a]"] : []),
    "-f",
    "null",
    "-",
  ];
}

/**
 * Lines logged by a filter start with its context: "[scdet @ 0x…]" (ffmpeg 7) or
 * "[Parsed_scdet_1 @ 0x…]" (ffmpeg 8). Anchoring on it keeps the clip's own metadata
 * (printed by ffmpeg without that prefix) from being read as a measurement.
 */
const SCENE_LINE = /^\[(?:Parsed_)?scdet(?:_\d+)? @ [^\]]*\] .*\blavfi\.scd\.time:\s*(-?[0-9.]+)/;
const WINDOW_LINE = /^\[(?:Parsed_)?ametadata(?:_\d+)? @ [^\]]*\] frame:\s*\d+\s+pts:\s*-?\d+\s+pts_time:\s*(-?[0-9.]+)/;
const LEVEL_LINE = /^\[(?:Parsed_)?ametadata(?:_\d+)? @ [^\]]*\] lavfi\.astats\.Overall\.RMS_level=(\S+)/;

/** Reads the scene times (scdet) and the per-second RMS levels (ametadata) from ffmpeg's log. */
export function parseAnalysis(log: string, durationSeconds: number): { scenes: number[]; loudnessDb: number[] } {
  const scenes: number[] = [];
  const loudness: number[] = [];
  let windowStart: number | null = null;
  for (const line of log.split("\n")) {
    const scene = SCENE_LINE.exec(line);
    if (scene) {
      const time = Number(scene[1]);
      if (Number.isFinite(time) && time > 0 && time < durationSeconds) scenes.push(Math.round(time * 100) / 100);
      continue;
    }
    const window = WINDOW_LINE.exec(line);
    if (window) {
      windowStart = Number(window[1]);
      continue;
    }
    const level = LEVEL_LINE.exec(line);
    if (level && windowStart !== null && windowStart >= 0 && windowStart < durationSeconds) {
      const db = Number(level[1]);
      loudness.push(Number.isFinite(db) ? Math.max(SILENCE_DB, Math.round(db)) : SILENCE_DB);
      windowStart = null;
    }
  }
  return { scenes: spread(unique(scenes), LIMITS.maxScenesPerClip), loudnessDb: loudness };
}

export async function analyzeClip(tools: Toolbox, clip: ClipFile, probe: Probe): Promise<ClipMetadata> {
  const run = await runChecked(tools, tools.ffmpeg, analysisArgs(clip, probe.hasAudio));
  const { scenes, loudnessDb } = parseAnalysis(run.stderr, probe.durationSeconds);
  return {
    name: clip.name,
    durationSeconds: probe.durationSeconds,
    width: probe.width,
    height: probe.height,
    fps: probe.fps,
    hasAudio: probe.hasAudio,
    scenes,
    loudnessDb: probe.hasAudio ? loudnessDb : [],
  };
}

function unique(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

/** Keeps at most `max` values, evenly spread, first and last included. */
function spread(values: number[], max: number): number[] {
  if (values.length <= max) return values;
  const picked: number[] = [];
  for (let i = 0; i < max; i++) {
    const value = values[Math.round((i * (values.length - 1)) / (max - 1))];
    if (value !== undefined) picked.push(value);
  }
  return picked;
}
