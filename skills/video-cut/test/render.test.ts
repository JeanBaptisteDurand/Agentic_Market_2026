import { describe, expect, it } from "vitest";
import { LIMITS } from "../src/limits.ts";
import { buildRenderArgs, fadeFrames, type RenderSpec } from "../src/worker/render.ts";
import { analysisArgs, parseAnalysis } from "../src/worker/analyze.ts";
import { parseProbe, probeArgs } from "../src/worker/probe.ts";

const spec: RenderSpec = {
  sources: new Map([
    ["a.mp4", { path: "/in/a.mp4", container: "mov", hasAudio: true }],
    ["c.mkv", { path: "/in/c.mkv", container: "matroska", hasAudio: false }],
  ]),
  segments: [
    { clip: "a.mp4", from: 1.5, contentFrames: 90, outFrames: 90 },
    { clip: "c.mkv", from: 0, contentFrames: 60, outFrames: 90 },
  ],
  totalFrames: 180,
  width: 854,
  height: 480,
  fps: 30,
  overlays: [{ file: "/out/.work/text-0.rgba", width: 120, height: 40, x: 366, y: 410, startFrame: 30, endFrame: 120 }],
  output: "/out/.work/promo.partial.mp4",
};

function inputsOf(args: string[]): { options: string[]; file: string }[] {
  const inputs: { options: string[]; file: string }[] = [];
  let start = 0;
  args.forEach((arg, i) => {
    if (arg === "-i") {
      inputs.push({ options: args.slice(start, i), file: args[i + 1] ?? "" });
      start = i + 2;
    }
  });
  return inputs;
}

describe("buildRenderArgs", () => {
  const args = buildRenderArgs(spec);
  const graph = args[args.indexOf("-filter_complex") + 1] ?? "";

  it("opens every input with the file protocol only and a forced demuxer", () => {
    const inputs = inputsOf(args);
    expect(inputs.map((input) => input.file)).toEqual(["/in/a.mp4", "/in/c.mkv", "/out/.work/text-0.rgba"]);
    for (const input of inputs) {
      expect(input.options.join(" ")).toContain("-protocol_whitelist file");
      expect(input.options).toContain("-f");
    }
    expect(inputs[0]?.options.join(" ")).toContain("-f mov -ss 1.500 -t 3.500");
    expect(inputs[1]?.options.join(" ")).toContain("-f matroska -ss 0.000");
    expect(inputs[2]?.options.join(" ")).toContain("-f rawvideo -pixel_format rgba -video_size 120x40");
  });

  it("holds every clip decoder to one thread and the pixel limit, segment by segment", () => {
    const clips = inputsOf(args).filter((input) => !input.file.endsWith(".rgba"));
    expect(clips).toHaveLength(spec.segments.length);
    for (const input of clips) {
      expect(input.options.join(" ")).toContain(`-threads 1 -max_pixels ${LIMITS.maxInputPixels} -protocol_whitelist file`);
    }
    expect(LIMITS.maxInputPixels).toBe(LIMITS.maxInputWidth * LIMITS.maxInputHeight);
  });

  it("cuts exact frame counts, pads the held segment and fades each segment", () => {
    expect(graph).toContain("trim=end_frame=90,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=90,trim=end_frame=90");
    expect(graph).toContain("trim=end_frame=60,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=90,trim=end_frame=90");
    expect(graph).toContain("fade=type=out:start_frame=82:nb_frames=8");
    expect(graph).toContain("scale=854:480:force_original_aspect_ratio=decrease");
  });

  it("adds silence for a clip without audio and keeps the audio in step", () => {
    expect(graph).toContain("[0:a]asetpts=PTS-STARTPTS");
    expect(graph).toContain("atrim=end_sample=144000");
    expect(graph).toContain("anullsrc=r=48000:cl=stereo,atrim=end_sample=144000");
    expect(graph).not.toContain("[1:a]");
    expect(graph).toContain("[v0][a0][v1][a1]concat=n=2:v=1:a=1[base][aout]");
  });

  it("burns the text only during its frames", () => {
    expect(graph).toContain("[base][2:v]overlay=x=366:y=410:enable='between(n,30,119)'[vout]");
  });

  it("encodes H.264 and AAC with fixed threads and bit-exact flags", () => {
    const line = args.join(" ");
    expect(line).toContain("-c:v libx264");
    expect(line).toContain("-maxrate 4M -bufsize 8M");
    expect(line).toContain("-c:a aac");
    expect(line).toContain("-threads 2");
    expect(line).toContain("-filter_complex_threads 2");
    expect(line).toContain("-fflags +bitexact");
    expect(line).toContain("-map_metadata -1");
    expect(line).toContain("-t 6.000");
    expect(args.at(-1)).toBe("/out/.work/promo.partial.mp4");
  });

  it("names the concat output vout when there is no text", () => {
    const plain = buildRenderArgs({ ...spec, overlays: [] });
    expect(plain.join(" ")).toContain("concat=n=2:v=1:a=1[vout][aout]");
    expect(plain.join(" ")).not.toContain("overlay=");
  });

  it("shortens fades on short segments", () => {
    expect(fadeFrames(90)).toBe(8);
    expect(fadeFrames(20)).toBe(5);
    expect(fadeFrames(3)).toBe(0);
  });
});

describe("probe and analysis", () => {
  it("probes with a forced demuxer, the file protocol only, and the decoder limits", () => {
    const limits = `-threads 1 -max_pixels ${LIMITS.maxInputPixels}`;
    expect(probeArgs({ path: "/in/c.mkv", container: "matroska" }).join(" ")).toContain(
      `${limits} -protocol_whitelist file -f matroska`,
    );
    const analysis = analysisArgs({ path: "/in/a.mp4", container: "mov" }, true).join(" ");
    expect(analysis).toContain(`${limits} -protocol_whitelist file -f mov -i /in/a.mp4`);
    expect(analysis.match(/-threads/g)).toHaveLength(1);
  });

  it("reads ffprobe's JSON, falling back to the container duration", () => {
    const probe = parseProbe(
      JSON.stringify({
        streams: [
          { codec_type: "video", width: 320, height: 240, avg_frame_rate: "24/1" },
          { codec_type: "audio" },
        ],
        format: { duration: "3.000000" },
      }),
      "clip",
    );
    expect(probe).toEqual({ durationSeconds: 3, width: 320, height: 240, fps: 24, hasAudio: true });
  });

  it("refuses files without video, and frames or rates over the limits", () => {
    expect(() => parseProbe(JSON.stringify({ streams: [{ codec_type: "audio" }] }), "clip")).toThrow(/no video/);
    expect(() =>
      parseProbe(
        JSON.stringify({ streams: [{ codec_type: "video", width: 8000, height: 8000, duration: "1" }] }),
        "clip",
      ),
    ).toThrow(/larger/);
    expect(() =>
      parseProbe(
        JSON.stringify({
          streams: [{ codec_type: "video", width: 320, height: 240, avg_frame_rate: "240/1", duration: "1" }],
        }),
        "clip",
      ),
    ).toThrow(/frames per second/);
  });

  it("reads scene changes and per-second loudness from ffmpeg's log", () => {
    const log = [
      "[Parsed_ametadata_6 @ 0x1] frame:0    pts:0       pts_time:0",
      "[Parsed_ametadata_6 @ 0x1] lavfi.astats.Overall.RMS_level=-21.4",
      "[Parsed_scdet_1 @ 0x2] lavfi.scd.score: 15.625, lavfi.scd.time: 2",
      "[Parsed_ametadata_6 @ 0x1] frame:1    pts:8000    pts_time:1",
      "[Parsed_ametadata_6 @ 0x1] lavfi.astats.Overall.RMS_level=-inf",
      "[Parsed_ametadata_6 @ 0x1] frame:4    pts:32000   pts_time:4",
      "[Parsed_ametadata_6 @ 0x1] lavfi.astats.Overall.RMS_level=-38.0",
    ].join("\n");
    expect(parseAnalysis(log, 4)).toEqual({ scenes: [2], loudnessDb: [-21, -99] });
  });

  it("reads ffmpeg 7's log prefixes too, and ignores the clip's own metadata", () => {
    const log = [
      "  Metadata:",
      "    title           : lavfi.scd.time: 1.5",
      "    comment         : frame:0 pts:0 pts_time:0 lavfi.astats.Overall.RMS_level=-1",
      "[scdet @ 0xffff88010b00] lavfi.scd.score: 15.625, lavfi.scd.time: 2",
      "[ametadata @ 0xffff1] frame:0    pts:0       pts_time:0",
      "[ametadata @ 0xffff1] lavfi.astats.Overall.RMS_level=-30.2",
    ].join("\n");
    expect(parseAnalysis(log, 4)).toEqual({ scenes: [2], loudnessDb: [-30] });
  });
});
