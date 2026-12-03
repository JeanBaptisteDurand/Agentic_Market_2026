import { describe, expect, it } from "vitest";
import { LIMITS } from "../src/limits.ts";
import { WorkerError } from "../src/worker/errors.ts";
import { decodePixels, parseJob, validateJob } from "../src/worker/job.ts";
import { checkClipName, sniffContainer } from "../src/worker/paths.ts";

const plan = { segments: [{ clip: "a.mp4", from: 0, to: 3 }] };

function refusal(job: unknown, requirePlan = true): string | undefined {
  try {
    validateJob(job, { requirePlan });
  } catch (error) {
    return error instanceof WorkerError ? error.code : "not a WorkerError";
  }
  return undefined;
}

describe("validateJob", () => {
  it("accepts a minimal job and fills the defaults", () => {
    expect(validateJob({ clips: ["a.mp4"], plan }, { requirePlan: true })).toEqual({
      clips: ["a.mp4"],
      plan,
      targetSeconds: 30,
      resolution: "720p",
      cues: [],
    });
  });

  it("refuses path traversal and absolute paths", () => {
    expect(refusal({ clips: ["../a.mp4"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: ["..\\a.mp4"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: ["x/../../a.mp4"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: ["/etc/passwd"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: ["/in/a.mp4"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: ["C:\\a.mp4"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: ["a..mp4"], plan })).toBe("BAD_CLIP_NAME");
  });

  it("refuses names that are not plain video file names", () => {
    expect(refusal({ clips: [".hidden.mp4"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: ["job.json"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: ["a b.mp4"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: ["a.mp4\u0000.txt"], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: [42], plan })).toBe("BAD_CLIP_NAME");
    expect(refusal({ clips: [`${"a".repeat(70)}.mp4`], plan })).toBe("BAD_CLIP_NAME");
  });

  it("refuses a clip of the plan that the job does not list", () => {
    expect(refusal({ clips: ["a.mp4"], plan: { segments: [{ clip: "b.mp4", from: 0, to: 2 }] } })).toBe(
      "UNKNOWN_CLIP",
    );
    expect(refusal({ clips: ["a.mp4"], plan: { segments: [{ clip: "../a.mp4", from: 0, to: 2 }] } })).toBe(
      "UNKNOWN_CLIP",
    );
  });

  it("refuses too many clips and duplicates", () => {
    const six = ["1.mp4", "2.mp4", "3.mp4", "4.mp4", "5.mp4", "6.mp4"];
    expect(refusal({ clips: six, plan: { segments: [{ clip: "1.mp4", from: 0, to: 2 }] } })).toBe("TOO_MANY_CLIPS");
    expect(refusal({ clips: ["a.mp4", "A.mp4"], plan })).toBe("INVALID_JOB");
  });

  it("refuses negative, reversed, too short and non-numeric times", () => {
    const at = (from: unknown, to: unknown) => ({ clips: ["a.mp4"], plan: { segments: [{ clip: "a.mp4", from, to }] } });
    expect(refusal(at(-1, 2))).toBe("BAD_TIMES");
    expect(refusal(at(3, 1))).toBe("BAD_TIMES");
    expect(refusal(at(2, 2))).toBe("BAD_TIMES");
    expect(refusal(at(1, -2))).toBe("BAD_TIMES");
    expect(refusal(at(1, 1.2))).toBe("BAD_TIMES");
    expect(refusal(at("0", 2))).toBe("BAD_TIMES");
    expect(refusal(at(0, null))).toBe("BAD_TIMES");
  });

  it("refuses unknown fields, a missing plan, too many segments and bad options", () => {
    expect(refusal({ clips: ["a.mp4"], plan, extra: 1 })).toBe("INVALID_JOB");
    expect(refusal({ clips: ["a.mp4"], plan: { segments: [{ clip: "a.mp4", from: 0, to: 2, x: 1 }] } })).toBe(
      "INVALID_JOB",
    );
    expect(refusal({ clips: ["a.mp4"] })).toBe("INVALID_JOB");
    expect(refusal({ clips: ["a.mp4"] }, false)).toBeUndefined();
    expect(refusal({ clips: [], plan })).toBe("INVALID_JOB");
    expect(refusal([])).toBe("INVALID_JOB");
    const many = Array.from({ length: LIMITS.maxSegments + 1 }, () => ({ clip: "a.mp4", from: 0, to: 1 }));
    expect(refusal({ clips: ["a.mp4"], plan: { segments: many } })).toBe("INVALID_JOB");
    expect(refusal({ clips: ["a.mp4"], plan, targetSeconds: 1 })).toBe("BAD_TARGET");
    expect(refusal({ clips: ["a.mp4"], plan, targetSeconds: "30" })).toBe("BAD_TARGET");
    expect(refusal({ clips: ["a.mp4"], plan, resolution: "4k" })).toBe("INVALID_JOB");
    expect(refusal({ clips: ["a.mp4"], plan, subtitles: 3 })).toBe("BAD_SUBTITLES");
  });

  it("cleans captions and refuses long ones", () => {
    const withCaption = (caption: unknown) => ({
      clips: ["a.mp4"],
      plan: { segments: [{ clip: "a.mp4", from: 0, to: 2, caption }] },
    });
    expect(validateJob(withCaption("Été\n2026"), { requirePlan: true }).plan?.segments[0]?.caption).toBe("Ete 2026");
    expect(validateJob(withCaption("  "), { requirePlan: true }).plan?.segments[0]).not.toHaveProperty("caption");
    expect(refusal(withCaption("x".repeat(LIMITS.maxCaptionChars + 1)))).toBe("BAD_CAPTION");
    expect(refusal(withCaption(7))).toBe("BAD_CAPTION");
  });

  it("parses SRT subtitles as part of the job", () => {
    const job = validateJob(
      { clips: ["a.mp4"], plan, subtitles: "1\n00:00:01,000 --> 00:00:02,000\nHi" },
      { requirePlan: true },
    );
    expect(job.cues).toEqual([{ start: 1, end: 2, text: "Hi" }]);
  });
});

describe("decodePixels", () => {
  it("adds up the frame size of each segment's clip, one decoder per segment", () => {
    const sizes = new Map([
      ["a.mp4", { width: 1920, height: 1080 }],
      ["b.mov", { width: 3840, height: 2160 }],
    ]);
    const segments = [{ clip: "a.mp4" }, { clip: "b.mov" }, { clip: "a.mp4" }, { clip: "unknown.mp4" }];
    expect(decodePixels(segments, sizes)).toBe(2 * 1920 * 1080 + 3840 * 2160);
    // the budget: twenty 1080p segments, five of 4K UHD, two of the largest frames
    expect(decodePixels(Array(20).fill({ clip: "a.mp4" }), sizes)).toBe(LIMITS.maxDecodePixels);
    expect(decodePixels(Array(5).fill({ clip: "b.mov" }), sizes)).toBeLessThanOrEqual(LIMITS.maxDecodePixels);
    expect(2 * LIMITS.maxInputPixels).toBeLessThanOrEqual(LIMITS.maxDecodePixels);
    expect(3 * LIMITS.maxInputPixels).toBeGreaterThan(LIMITS.maxDecodePixels);
  });
});

describe("parseJob", () => {
  it("refuses invalid JSON and oversized files", () => {
    expect(() => parseJob("{", { requirePlan: false })).toThrow(WorkerError);
    expect(() => parseJob(" ".repeat(LIMITS.maxJobBytes + 1), { requirePlan: false })).toThrow(/bytes/);
  });
});

describe("clip files", () => {
  it("accepts plain names with a video extension", () => {
    expect(checkClipName("Clip_01.final.MOV", "clips[0]")).toBe("Clip_01.final.MOV");
  });

  it("recognises MP4 and Matroska from their first bytes only", () => {
    const mp4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);
    const mkv = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
    const playlist = new TextEncoder().encode("#EXTM3U\n#EXT-X-VERSION:3\n");
    expect(sniffContainer(mp4)).toBe("mov");
    expect(sniffContainer(mkv)).toBe("matroska");
    expect(sniffContainer(playlist)).toBeNull();
    expect(sniffContainer(new Uint8Array([1, 2]))).toBeNull();
  });
});
