/**
 * runChecked without ffmpeg: Node stands in for the tool and writes a chosen error log.
 */
import { describe, expect, it } from "vitest";
import { WorkerError } from "../src/worker/errors.ts";
import { runChecked } from "../src/worker/exec.ts";

async function outcomeOf(stderr: string, exitCode = 0): Promise<string> {
  const script = `process.stderr.write(${JSON.stringify(stderr)}); process.exitCode = ${exitCode};`;
  const tools = { ffmpeg: process.execPath, ffprobe: process.execPath, deadline: Date.now() + 60_000 };
  try {
    await runChecked(tools, process.execPath, ["-e", script]);
    return "ok";
  } catch (error) {
    return error instanceof WorkerError ? error.code : "not a WorkerError";
  }
}

const oversized = (prefix: string) =>
  `${prefix}[IMGUTILS @ 0x16f2f1d08] Picture size 4112x4112 exceeds specified max pixel count 16777216, see the documentation if you wish to increase it\n`;

describe("runChecked", () => {
  it("refuses a run in which a decoder met a frame over the pixel limit, whatever the exit code", async () => {
    expect(await outcomeOf(`frame=1\n${oversized("[h264 @ 0xc04c3ce00] ")}`)).toBe("INPUT_TOO_LARGE");
    expect(await outcomeOf(oversized(""), 69)).toBe("INPUT_TOO_LARGE");
  });

  it("does not read a clip's own metadata as that line", async () => {
    expect(await outcomeOf(`  Metadata:\n    title           : ${oversized("")}`)).toBe("ok");
  });

  it("fails with FFMPEG_FAILED on a non-zero exit", async () => {
    expect(await outcomeOf("Invalid data found when processing input\n", 1)).toBe("FFMPEG_FAILED");
  });
});
