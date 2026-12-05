import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadSkill } from "../src/config.ts";
import { InputError, parseRunInputs } from "../src/inputs.ts";
import { videoCutJob } from "../src/drivers/videoCut.ts";
import { echoSkill, fileEntry, manifestBytes } from "./helpers.ts";

const repo = path.resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(path.join(repo, p));

describe("the /run body, read against the manifest before any payment", () => {
  const { manifest } = echoSkill();
  const body = (inputs: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ skill: "echo-skill", version: "1.0.0", inputs, ...extra });

  it("takes the body skill_run sends, and renames every file", () => {
    const parsed = parseRunInputs(body({ docs: [fileEntry("../../etc/passwd", "text/plain", "one"), fileEntry("x/../../.ssh/id", "text/markdown", "two")], note: "hi" }), manifest);
    expect(parsed.files["docs"]!.map((f) => f.name)).toEqual(["docs-1.txt", "docs-2.md"]);
    expect(new TextDecoder().decode(parsed.files["docs"]![0]!.bytes)).toBe("one");
    expect(parsed.texts).toEqual({ note: "hi" });
    expect(parsed.run).toBeNull();
    expect(parsed.totalBytes).toBe(6);
  });

  it("carries the demo run id only in its exact form", () => {
    expect(parseRunInputs(body({}, { run: "a".repeat(32) }), manifest).run).toBe("a".repeat(32));
    expect(() => parseRunInputs(body({}, { run: "A".repeat(32) }), manifest)).toThrow(InputError);
    expect(() => parseRunInputs(body({}, { run: "a".repeat(31) }), manifest)).toThrow(InputError);
  });

  it("refuses another skill or version, unknown inputs and unknown fields", () => {
    expect(() => parseRunInputs({ ...body({}), skill: "other" }, manifest)).toThrow(/runs echo-skill/);
    expect(() => parseRunInputs({ ...body({}), version: "2.0.0" }, manifest)).toThrow(/1\.0\.0/);
    expect(() => parseRunInputs(body({ secret: "x" }), manifest)).toThrow(/unknown input/);
    expect(() => parseRunInputs({ ...body({}), payTo: "0.0.666" }, manifest)).toThrow(/malformed/);
    expect(() => parseRunInputs(body({ docs: [{ ...fileEntry("a", "text/plain", "x"), path: "/etc" }] }), manifest)).toThrow(/malformed/);
  });

  it("enforces counts, media types, sizes per input and in total, and exact base64", () => {
    expect(() => parseRunInputs(body({ docs: [1, 2, 3].map(() => fileEntry("a", "text/plain", "x")) }), manifest)).toThrow(/2 files at most/);
    expect(() => parseRunInputs(body({ docs: [fileEntry("a.mp4", "video/mp4", "x")] }), manifest)).toThrow(/not one of/);
    expect(() => parseRunInputs(body({ docs: [fileEntry("a", "text/plain", "x".repeat(4097))] }), manifest)).toThrow(/larger than 4096/);
    const lie = { ...fileEntry("a", "text/plain", "abc"), size: 2 };
    expect(() => parseRunInputs(body({ docs: [lie] }), manifest)).toThrow(/is not 2 bytes/);
    const huge = { ...fileEntry("a", "text/plain", "abc"), size: 10_000_000 };
    expect(() => parseRunInputs(body({ docs: [huge] }), manifest)).toThrow(/larger than/);
    const notBase64 = { name: "a", mediaType: "text/plain", size: 3, data: "a$c=" };
    expect(() => parseRunInputs(body({ docs: [notBase64] }), manifest)).toThrow(/base64/);
    expect(() => parseRunInputs(body({ note: "x".repeat(41) }), manifest)).toThrow(/longer than 40/);
    expect(() => parseRunInputs(body({ note: 5 }), manifest)).toThrow(/text/);
  });

  it("checks the total against permissions.maxInputBytes across inputs", () => {
    const m = manifestBytes({
      tool: {
        name: "copy",
        inputs: [
          { name: "a", type: "files", mediaTypes: ["text/plain"], maxCount: 1, maxTotalBytes: 3000 },
          { name: "b", type: "files", mediaTypes: ["text/plain"], maxCount: 1, maxTotalBytes: 3000 },
        ],
        outputs: [{ name: "copy", type: "file", mediaType: "text/plain" }],
      },
    });
    const skill = echoSkill({}, m);
    expect(() => parseRunInputs(body({ a: [fileEntry("a", "text/plain", "x".repeat(2500))], b: [fileEntry("b", "text/plain", "y".repeat(2500))] }), skill.manifest)).toThrow(/inputs are larger than 4096/);
  });
});

describe("the gate config and the manifest", () => {
  it("loads the two skills of the demo from their machine folders", () => {
    for (const id of ["video-cut", "trapped-demo"]) {
      const skill = loadSkill(JSON.parse(read(`skills/${id}/machine/gate.json`).toString()), new Uint8Array(read(`skills/${id}/manifest.json`)));
      expect(skill.manifest.name).toBe(id);
      expect(skill.manifestHash).toMatch(/^0x[0-9a-f]{64}$/);
    }
  });

  it("refuses a config whose outputs do not match the manifest, or another skill", () => {
    expect(() => echoSkill({ outputs: {} })).toThrow(ConfigError);
    expect(() => echoSkill({ outputs: { copy: { file: "copy.txt", maxBytes: 10 }, extra: { file: "x", maxBytes: 1 } } })).toThrow(/does not have/);
    expect(() => echoSkill({ skill: "video-cut" })).toThrow(/different skills/);
    expect(() => echoSkill({ outputs: { copy: { file: "../copy.txt", maxBytes: 10 } } })).toThrow(ConfigError);
    expect(() => echoSkill({ driver: "video-cut" })).toThrow(/plan settings/);
  });
});

describe("video-cut's job, before the payment", () => {
  const skill = loadSkill(JSON.parse(read("skills/video-cut/machine/gate.json").toString()), new Uint8Array(read("skills/video-cut/manifest.json")));
  const inputs = (extra: Record<string, unknown>) => parseRunInputs({ skill: "video-cut", version: "1.0.1", inputs: { clips: [fileEntry("My Clip (1).mp4", "video/mp4", "fake")], ...extra } }, skill.manifest);

  it("builds the job from the inputs, with the gate's clip names", () => {
    expect(videoCutJob(inputs({ instruction: "fast", seconds: "20" }))).toEqual({ job: { clips: ["clips-1.mp4"], targetSeconds: 20 }, instruction: "fast" });
  });

  it("refuses no clip, a bad length and non-UTF-8 subtitles before anything is paid", () => {
    expect(() => videoCutJob(parseRunInputs({ skill: "video-cut", version: "1.0.1", inputs: {} }, skill.manifest))).toThrow(/at least one clip/);
    expect(() => videoCutJob(inputs({ seconds: "99" }))).toThrow(InputError);
    expect(() => videoCutJob(inputs({ subtitles: [fileEntry("s.srt", "application/x-subrip", new Uint8Array([0xff, 0xfe]))] }))).toThrow(/UTF-8/);
  });
});
