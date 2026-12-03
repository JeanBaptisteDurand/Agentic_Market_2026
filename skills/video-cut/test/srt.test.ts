import { describe, expect, it } from "vitest";
import { LIMITS } from "../src/limits.ts";
import { WorkerError } from "../src/worker/errors.ts";
import { parseSrt } from "../src/worker/srt.ts";

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof WorkerError ? error.code : "not a WorkerError";
  }
  return undefined;
}

describe("parseSrt", () => {
  it("reads numbered cues with commas or dots, CRLF, a BOM and tags", () => {
    const srt = "\u{FEFF}1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Hello</i> {\\an8}world\r\n\r\n2\r\n00:00:03.2 --> 00:00:04.75\r\nSecond\r\nline\r\n";
    expect(parseSrt(srt)).toEqual([
      { start: 1, end: 2.5, text: "Hello world" },
      { start: 3.2, end: 4.75, text: "Second\nline" },
    ]);
  });

  it("accepts cues without an index and sorts them by start", () => {
    const srt = "00:00:05,000 --> 00:00:06,000\nlater\n\n00:00:01,000 --> 00:00:02,000\nfirst";
    expect(parseSrt(srt).map((cue) => cue.text)).toEqual(["first", "later"]);
  });

  it("skips cues whose text is empty after cleaning", () => {
    expect(parseSrt("1\n00:00:01,000 --> 00:00:02,000\n<b></b>\n")).toEqual([]);
  });

  it("refuses malformed or reversed times, too many cues, and oversized text", () => {
    expect(code(() => parseSrt("1\nnot a time\ntext"))).toBe("BAD_SUBTITLES");
    expect(code(() => parseSrt("1\n00:00:03,000 --> 00:00:01,000\ntext"))).toBe("BAD_SUBTITLES");
    expect(code(() => parseSrt("1\n00:61:00,000 --> 00:62:00,000\ntext"))).toBe("BAD_SUBTITLES");
    const many = Array.from(
      { length: LIMITS.maxSubtitleCues + 1 },
      (_, i) => `${i + 1}\n00:00:${String(i % 60).padStart(2, "0")},000 --> 00:00:${String(i % 60).padStart(2, "0")},500\nx`,
    ).join("\n\n");
    expect(code(() => parseSrt(many))).toBe("BAD_SUBTITLES");
    expect(code(() => parseSrt("x".repeat(LIMITS.maxSubtitlesBytes + 1)))).toBe("BAD_SUBTITLES");
  });
});
