/**
 * Tiny clips made with ffmpeg's lavfi sources (testsrc, sine), offline.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

function runs(tool: string): boolean {
  const result = spawnSync(tool, ["-version"], { stdio: "ignore" });
  return result.status === 0;
}

/** ffmpeg tests are skipped only when ffmpeg or ffprobe is missing. */
export const HAS_FFMPEG = runs("ffmpeg") && runs("ffprobe");

function ffmpeg(args: string[]): void {
  execFileSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "pipe" });
}

export type FixtureClip = { name: string; seconds: number; hasAudio: boolean };

export const FIXTURE_CLIPS: readonly FixtureClip[] = [
  { name: "a.mp4", seconds: 12, hasAudio: true },
  { name: "b.mp4", seconds: 12, hasAudio: true },
  { name: "c.mkv", seconds: 10, hasAudio: false },
  { name: "s.mp4", seconds: 4, hasAudio: true },
];

/** Writes the fixture clips into `dir`. */
export function makeClips(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const h264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
  // 320x240 at 30 fps, mono 48 kHz
  ffmpeg([
    "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=12",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12",
    ...h264, "-c:a", "aac", "-shortest", path.join(dir, "a.mp4"),
  ]);
  // 640x360 at 25 fps, 44.1 kHz: other size, rate and sample rate
  ffmpeg([
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=12",
    "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=44100:duration=12",
    ...h264, "-c:a", "aac", "-shortest", path.join(dir, "b.mp4"),
  ]);
  // Matroska, 24 fps, no audio
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=320x240:rate=24:duration=10", ...h264, path.join(dir, "c.mkv")]);
  // a hard cut from red to blue at 2 s
  ffmpeg([
    "-f", "lavfi", "-i", "color=c=red:size=320x240:rate=30:duration=2",
    "-f", "lavfi", "-i", "color=c=blue:size=320x240:rate=30:duration=2",
    "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=4",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
    "-map", "[v]", "-map", "2:a", ...h264, "-c:a", "aac", path.join(dir, "s.mp4"),
  ]);
}

/** A video-only H.264 clip of any size, rate and length (testsrc). */
export function makePlainClip(dir: string, name: string, size: string, rate: number, seconds: number): void {
  mkdirSync(dir, { recursive: true });
  ffmpeg([
    "-f", "lavfi", "-i", `testsrc=size=${size}:rate=${rate}:duration=${seconds}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path.join(dir, name),
  ]);
}

/**
 * A Matroska clip whose header says 320x240 but whose frames grow to 4112x4112 (more pixels
 * than 4096x4096) at 2 s, through a second H.264 SPS in the stream: ffprobe reports the small
 * size, only a decoder meets the large frames.
 */
export function makeGrowingClip(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  const small = path.join(dir, `${name}.small.h264`);
  const large = path.join(dir, `${name}.large.h264`);
  const joined = path.join(dir, `${name}.h264`);
  const annexB = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-f", "h264"];
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=2", ...annexB, small]);
  ffmpeg(["-f", "lavfi", "-i", "color=c=green:size=4112x4112:rate=30:duration=0.1", ...annexB, large]);
  writeFileSync(joined, Buffer.concat([readFileSync(small), readFileSync(large)]));
  ffmpeg(["-f", "h264", "-framerate", "30", "-i", joined, "-c", "copy", path.join(dir, name)]);
}

/** One frame of a video as 8-bit gray pixels. */
export function grayFrame(file: string, atSeconds: number): { width: number; height: number; pixels: Buffer } {
  const probe = execFileSync("ffprobe", [
    "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file,
  ]).toString().trim();
  const [width, height] = probe.split(",").map(Number);
  const pixels = execFileSync("ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error",
    "-ss", atSeconds.toFixed(3), "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-",
  ]);
  return { width: width ?? 0, height: height ?? 0, pixels };
}

/** Share of the pixels in rows [top, bottom) whose gray level differs by more than `threshold`. */
export function changedShare(
  a: { width: number; pixels: Buffer },
  b: { width: number; pixels: Buffer },
  top: number,
  bottom: number,
  threshold = 40,
): number {
  let changed = 0;
  let count = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = y * a.width + x;
      if (Math.abs((a.pixels[i] ?? 0) - (b.pixels[i] ?? 0)) > threshold) changed++;
      count++;
    }
  }
  return count === 0 ? 0 : changed / count;
}

export function probeStreams(file: string): { codec_type: string; codec_name: string; width?: number; height?: number }[] {
  const out = execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height", "-of", "json", file,
  ]).toString();
  return (JSON.parse(out) as { streams: { codec_type: string; codec_name: string; width?: number; height?: number }[] })
    .streams;
}

export function probeSeconds(file: string): number {
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Number(out.toString().trim());
}

export function sha256File(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}
