/**
 * The ffmpeg command that renders the promo (spec S5 § 4, step 4): H.264 and AAC, fixed size and
 * frame rate, a fade in and out on each segment, text overlays. Pure: it only builds arguments.
 * Fixed thread counts and bit-exact flags make the output depend on the inputs only.
 * Each segment opens its clip as its own input, with the same decoder limits as the analysis.
 */
import { OUTPUT } from "../limits.ts";
import type { FittedSegment } from "./fit.ts";
import type { Container } from "./paths.ts";
import { inputOptions } from "./probe.ts";

export type RenderSource = {
  path: string;
  container: Container;
  hasAudio: boolean;
};

export type RenderOverlay = {
  /** Raw RGBA file, width x height. */
  file: string;
  width: number;
  height: number;
  x: number;
  y: number;
  startFrame: number;
  /** The frame after the last one shown. */
  endFrame: number;
};

export type RenderSpec = {
  /** By clip name. */
  sources: ReadonlyMap<string, RenderSource>;
  segments: readonly FittedSegment[];
  totalFrames: number;
  width: number;
  height: number;
  fps: number;
  overlays: readonly RenderOverlay[];
  output: string;
};

const SWS_FLAGS = "bicubic+accurate_rnd+full_chroma_int+bitexact";
/** Extra input read after each segment, so that frame-rate conversion never runs short. */
const READ_MARGIN_SECONDS = 0.5;

export function buildRenderArgs(spec: RenderSpec): string[] {
  const { fps, width, height } = spec;
  const samplesPerFrame = OUTPUT.audioSampleRate / fps;
  const args: string[] = [
    "-nostdin",
    "-hide_banner",
    "-nostats",
    "-loglevel",
    "error",
    "-y",
    "-filter_complex_threads",
    String(OUTPUT.threads),
  ];

  const chains: string[] = [];
  const concatInputs: string[] = [];
  spec.segments.forEach((segment, i) => {
    const source = spec.sources.get(segment.clip);
    if (!source) throw new Error(`buildRenderArgs: no source for segment ${i}`);
    args.push(
      ...inputOptions(source),
      "-ss",
      seconds(segment.from),
      "-t",
      seconds(segment.contentFrames / fps + READ_MARGIN_SECONDS),
      "-i",
      source.path,
    );
    const fade = fadeFrames(segment.outFrames);
    const video = [
      `[${i}:v]setpts=PTS-STARTPTS`,
      `fps=${fps}`,
      `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=${SWS_FLAGS}`,
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
      "setsar=1",
      "format=yuv420p",
      `trim=end_frame=${segment.contentFrames}`,
      "setpts=PTS-STARTPTS",
      `tpad=stop_mode=clone:stop=${segment.outFrames}`,
      `trim=end_frame=${segment.outFrames}`,
      "setpts=PTS-STARTPTS",
    ];
    if (fade > 0) {
      video.push(
        `fade=type=in:start_frame=0:nb_frames=${fade}`,
        `fade=type=out:start_frame=${segment.outFrames - fade}:nb_frames=${fade}`,
      );
    }
    chains.push(`${video.join(",")}[v${i}]`);

    const outSamples = segment.outFrames * samplesPerFrame;
    const audioFormat = `aformat=sample_fmts=fltp:sample_rates=${OUTPUT.audioSampleRate}:channel_layouts=stereo`;
    if (source.hasAudio) {
      const fadeSamples = fade * samplesPerFrame;
      const audio = [
        `[${i}:a]asetpts=PTS-STARTPTS`,
        `aresample=${OUTPUT.audioSampleRate}`,
        audioFormat,
        `atrim=end_sample=${segment.contentFrames * samplesPerFrame}`,
        "asetpts=PTS-STARTPTS",
        `apad=whole_len=${outSamples}`,
        `atrim=end_sample=${outSamples}`,
        "asetpts=PTS-STARTPTS",
      ];
      if (fade > 0) {
        audio.push(
          `afade=type=in:start_sample=0:nb_samples=${fadeSamples}`,
          `afade=type=out:start_sample=${outSamples - fadeSamples}:nb_samples=${fadeSamples}`,
        );
      }
      chains.push(`${audio.join(",")}[a${i}]`);
    } else {
      chains.push(
        `anullsrc=r=${OUTPUT.audioSampleRate}:cl=stereo,atrim=end_sample=${outSamples},asetpts=PTS-STARTPTS,${audioFormat}[a${i}]`,
      );
    }
    concatInputs.push(`[v${i}][a${i}]`);
  });

  const n = spec.segments.length;
  const videoOut = spec.overlays.length > 0 ? "[base]" : "[vout]";
  chains.push(`${concatInputs.join("")}concat=n=${n}:v=1:a=1${videoOut}[aout]`);

  spec.overlays.forEach((overlay, k) => {
    args.push(
      "-protocol_whitelist",
      "file",
      "-f",
      "rawvideo",
      "-pixel_format",
      "rgba",
      "-video_size",
      `${overlay.width}x${overlay.height}`,
      "-i",
      overlay.file,
    );
    const input = k === 0 ? "[base]" : `[ov${k - 1}]`;
    const output = k === spec.overlays.length - 1 ? "[vout]" : `[ov${k}]`;
    const last = overlay.endFrame - 1;
    chains.push(
      `${input}[${n + k}:v]overlay=x=${overlay.x}:y=${overlay.y}:enable='between(n,${overlay.startFrame},${last})'${output}`,
    );
  });

  args.push(
    "-filter_complex",
    `sws_flags=${SWS_FLAGS};${chains.join(";")}`,
    "-map",
    "[vout]",
    "-map",
    "[aout]",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-maxrate",
    OUTPUT.videoMaxRate,
    "-bufsize",
    OUTPUT.videoBufferSize,
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(fps),
    "-g",
    String(fps * 2),
    "-threads",
    String(OUTPUT.threads),
    "-c:a",
    "aac",
    "-b:a",
    OUTPUT.audioBitRate,
    "-ar",
    String(OUTPUT.audioSampleRate),
    "-ac",
    "2",
    "-fflags",
    "+bitexact",
    "-flags:v",
    "+bitexact",
    "-flags:a",
    "+bitexact",
    "-movflags",
    "+faststart",
    "-t",
    seconds(spec.totalFrames / fps),
    "-f",
    "mp4",
    spec.output,
  );
  return args;
}

/** Fade length for a segment: 0.25 s, at most a quarter of the segment. */
export function fadeFrames(outFrames: number): number {
  return Math.min(OUTPUT.fadeFrames, Math.floor(outFrames / 4));
}

function seconds(value: number): string {
  return value.toFixed(3);
}
