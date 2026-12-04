/**
 * The worker run in process, on a temporary /in and /out, with real ffmpeg (skipped if ffmpeg is missing).
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIMITS } from "../src/limits.ts";
import type { Job } from "../src/types.ts";
import { runWorker, type WorkerMode, type WorkerOptions } from "../src/worker/run.ts";
import {
  FIXTURE_CLIPS,
  HAS_FFMPEG,
  changedShare,
  grayFrame,
  makeClips,
  makeGrowingClip,
  makePlainClip,
  probeSeconds,
  probeStreams,
  sha256File,
} from "./fixtures.ts";

type Command = { command: string; args: readonly string[] };

/** Above the worker's 65 s default, for busy machines running the tests; the gate enforces the real limit. */
const RUN_TIMEOUT_MS = 170_000;

let root = "";
let clipsDir = "";
let workspaces = 0;

/** A fresh /in (clips copied, job.json written) and an empty /out. */
function workspace(job: unknown, clips: readonly string[] = FIXTURE_CLIPS.map((clip) => clip.name)) {
  workspaces += 1;
  const base = path.join(root, `run-${workspaces}`);
  const inDir = path.join(base, "in");
  const outDir = path.join(base, "out");
  mkdirSync(inDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  for (const name of clips) cpSync(path.join(clipsDir, name), path.join(inDir, name));
  writeFileSync(path.join(inDir, "job.json"), typeof job === "string" ? job : JSON.stringify(job));
  return { base, inDir, outDir };
}

async function run(mode: WorkerMode, job: unknown, clips?: readonly string[]) {
  const dirs = workspace(job, clips);
  const commands: Command[] = [];
  const options: WorkerOptions = {
    inDir: dirs.inDir,
    outDir: dirs.outDir,
    timeoutMs: RUN_TIMEOUT_MS,
    onCommand: (command, args) => commands.push({ command, args }),
  };
  const outcome = await runWorker(mode, options);
  return { ...dirs, outcome, commands };
}

const renders = (commands: Command[]) =>
  commands.filter((c) => c.command === "ffmpeg" && c.args.includes("-filter_complex") && c.args.includes("libx264"));

describe.skipIf(!HAS_FFMPEG)("worker (ffmpeg)", () => {
  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "video-cut-test-"));
    clipsDir = path.join(root, "clips");
    makeClips(clipsDir);
    makeGrowingClip(clipsDir, "grow.mkv");
    makePlainClip(clipsDir, "wide.mp4", "2560x1440", 10, 1);
    makePlainClip(clipsDir, "long.mp4", "160x120", 10, 100);
  });

  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("renders a 30 s promo at 1280x720 by default, H.264 and AAC, with a full report", async () => {
    const job: Job = {
      clips: ["a.mp4", "b.mp4", "c.mkv"],
      plan: {
        segments: [
          { clip: "a.mp4", from: 0, to: 10, caption: "Day one" },
          { clip: "b.mp4", from: 1, to: 11 },
          { clip: "c.mkv", from: 0, to: 10 },
        ],
      },
    };
    const { outDir, outcome, commands } = await run("render", job);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok || outcome.mode !== "render") throw new Error("render failed");
    const promo = path.join(outDir, "promo.mp4");
    expect(existsSync(promo)).toBe(true);
    expect(Math.abs(probeSeconds(promo) - 30)).toBeLessThanOrEqual(0.5);
    const streams = probeStreams(promo);
    expect(streams.find((s) => s.codec_type === "video")).toMatchObject({ codec_name: "h264", width: 1280, height: 720 });
    expect(streams.find((s) => s.codec_type === "audio")).toMatchObject({ codec_name: "aac" });

    const report = outcome.report;
    expect(JSON.parse(readFileSync(path.join(outDir, "report.json"), "utf8"))).toEqual(report);
    expect(report.sha256).toBe(sha256File(promo));
    expect(report).toMatchObject({ ok: true, targetSeconds: 30, width: 1280, height: 720, fit: "exact", captions: 1 });
    expect(Math.abs(report.durationSeconds - 30)).toBeLessThanOrEqual(0.5);
    expect(report.segments).toEqual([
      { clip: "a.mp4", from: 0, to: 10, start: 0, end: 10, caption: "Day one" },
      { clip: "b.mp4", from: 1, to: 11, start: 10, end: 20 },
      { clip: "c.mkv", from: 0, to: 10, start: 20, end: 30 },
    ]);
    expect(report.inputs.map((input) => input.name)).toEqual(["a.mp4", "b.mp4", "c.mkv"]);
    expect(report.inputs[0]?.sha256).toBe(sha256File(path.join(clipsDir, "a.mp4")));
    // only ffmpeg and ffprobe run, always with an argument array
    for (const c of commands) expect(["ffmpeg", "ffprobe"]).toContain(c.command);
    expect(renders(commands)).toHaveLength(1);
    expect(existsSync(path.join(outDir, ".work"))).toBe(false);
  });

  it("burns subtitles: the filter graph has them and the output differs from a run without them", async () => {
    const base: Job = {
      clips: ["a.mp4", "b.mp4"],
      targetSeconds: 6,
      resolution: "480p",
      plan: {
        segments: [
          { clip: "a.mp4", from: 2, to: 5 },
          { clip: "b.mp4", from: 2, to: 5 },
        ],
      },
    };
    const srt = "1\n00:00:01,000 --> 00:00:04,000\nSealed and burned\n";
    const plain = await run("render", base, ["a.mp4", "b.mp4"]);
    const subtitled = await run("render", { ...base, subtitles: srt }, ["a.mp4", "b.mp4"]);
    expect(plain.outcome.ok && subtitled.outcome.ok).toBe(true);
    if (!plain.outcome.ok || !subtitled.outcome.ok || plain.outcome.mode !== "render") throw new Error("failed");
    if (subtitled.outcome.mode !== "render") throw new Error("failed");

    const graphOf = (commands: Command[]) => {
      const args = renders(commands)[0]?.args ?? [];
      return { args, graph: args[args.indexOf("-filter_complex") + 1] ?? "" };
    };
    const withText = graphOf(subtitled.commands);
    expect(withText.graph).toMatch(/overlay=x=\d+:y=\d+:enable='between\(n,30,119\)'\[vout\]/);
    expect(withText.args.join(" ")).toContain("-f rawvideo -pixel_format rgba");
    expect(graphOf(plain.commands).graph).not.toContain("overlay=");
    expect(subtitled.outcome.report.subtitleCues).toBe(1);
    expect(plain.outcome.report.subtitleCues).toBe(0);

    const plainPromo = path.join(plain.outDir, "promo.mp4");
    const subtitledPromo = path.join(subtitled.outDir, "promo.mp4");
    expect(subtitled.outcome.report.sha256).not.toBe(plain.outcome.report.sha256);
    expect(Math.abs(probeSeconds(subtitledPromo) - 6)).toBeLessThanOrEqual(0.5);

    // the text is in the bottom band while the cue is on, and gone after it
    const during = [grayFrame(plainPromo, 2.5), grayFrame(subtitledPromo, 2.5)] as const;
    const after = [grayFrame(plainPromo, 5), grayFrame(subtitledPromo, 5)] as const;
    const h = during[0].height;
    const bottomDuring = changedShare(during[0], during[1], Math.round(h * 0.7), h);
    const topDuring = changedShare(during[0], during[1], 0, Math.round(h * 0.5));
    const bottomAfter = changedShare(after[0], after[1], Math.round(h * 0.7), h);
    expect(bottomDuring).toBeGreaterThan(0.03);
    expect(topDuring).toBeLessThan(0.005);
    expect(bottomAfter).toBeLessThan(0.005);
  });

  it("is deterministic: the same job gives the same bytes and the same report", async () => {
    const job: Job = {
      clips: ["a.mp4", "c.mkv"],
      targetSeconds: 5,
      resolution: "480p",
      subtitles: "1\n00:00:00,500 --> 00:00:02,000\nTwice",
      plan: {
        segments: [
          { clip: "c.mkv", from: 1, to: 3.5, caption: "Same" },
          { clip: "a.mp4", from: 4, to: 6.5 },
        ],
      },
    };
    const first = await run("render", job, ["a.mp4", "c.mkv"]);
    const second = await run("render", job, ["a.mp4", "c.mkv"]);
    expect(first.outcome.ok && second.outcome.ok).toBe(true);
    expect(second.outcome.report).toEqual(first.outcome.report);
    expect(sha256File(path.join(second.outDir, "promo.mp4"))).toBe(sha256File(path.join(first.outDir, "promo.mp4")));
  });

  it("fits a short plan to the target, holding the last frame when the clips run out", async () => {
    const job: Job = {
      clips: ["c.mkv"],
      targetSeconds: 15,
      resolution: "480p",
      plan: { segments: [{ clip: "c.mkv", from: 4, to: 6 }] },
    };
    const { outDir, outcome } = await run("render", job, ["c.mkv"]);
    if (!outcome.ok || outcome.mode !== "render") throw new Error("render failed");
    expect(outcome.report.fit).toBe("extended");
    expect(outcome.report.holdSeconds).toBe(9);
    expect(outcome.report.segments[0]).toMatchObject({ from: 4, to: 10, start: 0, end: 15 });
    expect(Math.abs(probeSeconds(path.join(outDir, "promo.mp4")) - 15)).toBeLessThanOrEqual(0.5);
  });

  it("shortens a plan longer than the target", async () => {
    const job: Job = {
      clips: ["a.mp4", "b.mp4"],
      targetSeconds: 8,
      resolution: "480p",
      plan: {
        segments: [
          { clip: "a.mp4", from: 0, to: 8 },
          { clip: "b.mp4", from: 0, to: 8 },
        ],
      },
    };
    const { outDir, outcome } = await run("render", job, ["a.mp4", "b.mp4"]);
    if (!outcome.ok || outcome.mode !== "render") throw new Error("render failed");
    expect(outcome.report.fit).toBe("shortened");
    expect(outcome.report.segments.map((s) => [s.start, s.end])).toEqual([
      [0, 4],
      [4, 8],
    ]);
    expect(Math.abs(probeSeconds(path.join(outDir, "promo.mp4")) - 8)).toBeLessThanOrEqual(0.5);
  });

  it("analyzes the clips: durations, audio, scene changes and loudness", async () => {
    const { outDir, outcome } = await run("analyze", { clips: FIXTURE_CLIPS.map((clip) => clip.name) });
    if (!outcome.ok || outcome.mode !== "analyze") throw new Error("analysis failed");
    expect(JSON.parse(readFileSync(path.join(outDir, "analysis.json"), "utf8"))).toEqual(outcome.report);
    const byName = new Map(outcome.report.clips.map((clip) => [clip.name, clip]));
    for (const fixture of FIXTURE_CLIPS) {
      const clip = byName.get(fixture.name);
      expect(clip, fixture.name).toBeDefined();
      expect(Math.abs((clip?.durationSeconds ?? 0) - fixture.seconds)).toBeLessThan(0.1);
      expect(clip?.hasAudio).toBe(fixture.hasAudio);
      expect(clip?.loudnessDb.length).toBe(fixture.hasAudio ? Math.ceil(fixture.seconds) : 0);
    }
    const cut = byName.get("s.mp4")?.scenes ?? [];
    expect(cut.some((time) => Math.abs(time - 2) < 0.1)).toBe(true);
    expect(byName.get("b.mp4")).toMatchObject({ width: 640, height: 360, fps: 25 });
    expect(existsSync(path.join(outDir, "promo.mp4"))).toBe(false);
  });

  it("refuses a clip whose frames grow past the pixel limit after its header, in both modes", async () => {
    const analysis = await run("analyze", { clips: ["grow.mkv"] }, ["grow.mkv"]);
    const job: Job = {
      clips: ["grow.mkv"],
      targetSeconds: 5,
      resolution: "480p",
      plan: { segments: [{ clip: "grow.mkv", from: 0, to: 2 }] },
    };
    const render = await run("render", job, ["grow.mkv"]);
    for (const { outcome, outDir, commands } of [analysis, render]) {
      if (outcome.ok) throw new Error(`${outcome.mode}: accepted a clip that grows past the limit`);
      expect(outcome.report.error.code, outcome.mode).toBe("INPUT_TOO_LARGE");
      const result = outcome.mode === "render" ? "report.json" : "analysis.json";
      expect(JSON.parse(readFileSync(path.join(outDir, result), "utf8"))).toEqual(outcome.report);
      expect(existsSync(path.join(outDir, "promo.mp4"))).toBe(false);
      // the header passed the probe: the decoders' pixel limit is what refused the clip
      const decoders = commands.filter((c) => c.args.some((arg) => arg.endsWith("/grow.mkv")));
      expect(decoders.length).toBeGreaterThan(0);
      for (const c of decoders) expect(c.args.join(" ")).toContain(`-threads 1 -max_pixels ${LIMITS.maxInputPixels}`);
    }
    expect(renders(render.commands)).toHaveLength(1);
  });

  describe("refuses invalid jobs, writes an error report and no promo", () => {
    const plan = { segments: [{ clip: "a.mp4", from: 0, to: 3 }] };
    const cases: {
      name: string;
      job: unknown;
      code: string;
      /** The refusal's message, when several checks share the code. */
      message?: RegExp;
      setup?: (inDir: string, base: string) => void;
    }[] = [
      { name: "path traversal", job: { clips: ["../a.mp4"], plan }, code: "BAD_CLIP_NAME" },
      { name: "absolute path", job: { clips: ["/etc/passwd"], plan }, code: "BAD_CLIP_NAME" },
      { name: "absolute video path", job: { clips: [path.join(tmpdir(), "a.mp4")], plan }, code: "BAD_CLIP_NAME" },
      {
        name: "unknown clip",
        job: { clips: ["a.mp4"], plan: { segments: [{ clip: "b.mp4", from: 0, to: 3 }] } },
        code: "UNKNOWN_CLIP",
      },
      {
        name: "too many clips",
        job: { clips: ["a.mp4", "b.mp4", "c.mkv", "s.mp4", "d.mp4", "e.mp4"], plan },
        code: "TOO_MANY_CLIPS",
      },
      {
        name: "negative time",
        job: { clips: ["a.mp4"], plan: { segments: [{ clip: "a.mp4", from: -1, to: 3 }] } },
        code: "BAD_TIMES",
      },
      {
        name: "reversed times",
        job: { clips: ["a.mp4"], plan: { segments: [{ clip: "a.mp4", from: 5, to: 2 }] } },
        code: "BAD_TIMES",
      },
      {
        name: "time after the end of the clip",
        job: { clips: ["a.mp4"], plan: { segments: [{ clip: "a.mp4", from: 2, to: 40 }] } },
        code: "BAD_TIMES",
      },
      { name: "missing clip file", job: { clips: ["nope.mp4"], plan: { segments: [{ clip: "nope.mp4", from: 0, to: 2 }] } }, code: "CLIP_NOT_FOUND" },
      {
        name: "a playlist disguised as a video",
        job: { clips: ["list.mp4"], plan: { segments: [{ clip: "list.mp4", from: 0, to: 2 }] } },
        code: "UNSUPPORTED_FORMAT",
        setup: (inDir) => writeFileSync(path.join(inDir, "list.mp4"), "#EXTM3U\n#EXTINF:1,\nfile:///etc/hosts\n"),
      },
      {
        name: "a symbolic link out of /in",
        job: { clips: ["link.mp4"], plan: { segments: [{ clip: "link.mp4", from: 0, to: 2 }] } },
        code: "CLIP_NOT_FILE",
        setup: (inDir, base) => {
          cpSync(path.join(clipsDir, "a.mp4"), path.join(base, "outside.mp4"));
          symlinkSync(path.join(base, "outside.mp4"), path.join(inDir, "link.mp4"));
        },
      },
      {
        // 12 decoders of 2560x1440 frames: more than twenty 1080p frames at once
        name: "more segments than the decode budget allows for the clip's frame size",
        job: {
          clips: ["wide.mp4"],
          targetSeconds: 6,
          plan: { segments: Array.from({ length: 12 }, () => ({ clip: "wide.mp4", from: 0, to: 0.6 })) },
        },
        code: "INPUT_TOO_LARGE",
        message: /^plan: its segments decode more than 41472000 pixels/,
        setup: (inDir) => cpSync(path.join(clipsDir, "wide.mp4"), path.join(inDir, "wide.mp4")),
      },
      {
        name: "clips longer than 180 s in total",
        job: { clips: ["long-1.mp4", "long-2.mp4"], plan: { segments: [{ clip: "long-1.mp4", from: 0, to: 3 }] } },
        code: "INPUT_TOO_LARGE",
        message: /^clips: longer than 180 s in total$/,
        setup: (inDir) => {
          cpSync(path.join(clipsDir, "long.mp4"), path.join(inDir, "long-1.mp4"));
          cpSync(path.join(clipsDir, "long.mp4"), path.join(inDir, "long-2.mp4"));
        },
      },
      {
        name: "clips over 30 MiB in total",
        job: { clips: ["heavy.mp4"], plan: { segments: [{ clip: "heavy.mp4", from: 0, to: 3 }] } },
        code: "INPUT_TOO_LARGE",
        message: /^clips: more than 31457280 bytes in total$/,
        // 31 MiB: an `ftyp` box, then one `free` box for the rest (refused before ffprobe reads it)
        setup: (inDir) => {
          const file = Buffer.alloc(31 * 1024 * 1024);
          file.writeUInt32BE(20, 0);
          file.write("ftypisom", 4, "latin1");
          file.write("isom", 16, "latin1");
          file.writeUInt32BE(file.length - 20, 20);
          file.write("free", 24, "latin1");
          writeFileSync(path.join(inDir, "heavy.mp4"), file);
        },
      },
      {
        name: "a plan longer than 180 s in total",
        job: { clips: ["a.mp4"], plan: { segments: Array.from({ length: 20 }, () => ({ clip: "a.mp4", from: 0, to: 10 })) } },
        code: "BAD_TIMES",
        message: /^plan: longer than 180 s in total$/,
      },
      { name: "no plan", job: { clips: ["a.mp4"] }, code: "INVALID_JOB" },
      { name: "not JSON", job: "{ clips: [", code: "INVALID_JOB" },
    ];

    for (const testCase of cases) {
      it(testCase.name, async () => {
        const dirs = workspace(testCase.job);
        testCase.setup?.(dirs.inDir, dirs.base);
        writeFileSync(path.join(dirs.outDir, "promo.mp4"), "stale output of an earlier run");
        const commands: Command[] = [];
        const outcome = await runWorker("render", {
          inDir: dirs.inDir,
          outDir: dirs.outDir,
          timeoutMs: RUN_TIMEOUT_MS,
          onCommand: (command, args) => commands.push({ command, args }),
        });
        expect(outcome.ok).toBe(false);
        if (outcome.ok) return;
        expect(outcome.report.error.code).toBe(testCase.code);
        if (testCase.message) expect(outcome.report.error.message).toMatch(testCase.message);
        expect(existsSync(path.join(dirs.outDir, "promo.mp4"))).toBe(false);
        expect(JSON.parse(readFileSync(path.join(dirs.outDir, "report.json"), "utf8"))).toEqual(outcome.report);
        expect(renders(commands)).toHaveLength(0);
        expect(existsSync(path.join(dirs.outDir, ".work"))).toBe(false);
      });
    }
  });
});
