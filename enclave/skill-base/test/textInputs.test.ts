import { SKILL_FILE_MEDIA_TYPES, skillFileExtension } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { EXTENSIONS, InputError, parseRunInputs } from "../src/inputs.ts";
import { echoSkill, fileEntry, manifestBytes } from "./helpers.ts";

/** The code, data and config types of 6/12, and the extension the gate gives their files. */
const NEW_EXTENSIONS: Record<string, string> = {
  "text/csv": ".csv",
  "text/tab-separated-values": ".tsv",
  "text/x-typescript": ".ts",
  "text/javascript": ".js",
  "text/x-python": ".py",
  "text/x-solidity": ".sol",
  "text/x-rust": ".rs",
  "text/x-go": ".go",
  "text/x-java": ".java",
  "text/x-kotlin": ".kt",
  "text/x-swift": ".swift",
  "text/x-ruby": ".rb",
  "text/x-php": ".php",
  "text/x-c": ".c",
  "text/x-c++": ".cpp",
  "text/x-csharp": ".cs",
  "text/x-shellscript": ".sh",
  "text/yaml": ".yaml",
  "text/x-toml": ".toml",
  "text/x-ini": ".ini",
  "text/xml": ".xml",
  "text/html": ".html",
  "text/css": ".css",
  "text/x-sql": ".sql",
  "text/x-graphql": ".graphql",
  "text/x-protobuf": ".proto",
  "text/x-java-properties": ".properties",
  "text/x-log": ".log",
  "text/x-dotenv": ".env",
  "text/x-dockerfile": ".dockerfile",
  "text/x-makefile": ".mk",
};

/** The gate's table before 6/12: kept as it was. */
const OLD_EXTENSIONS: Record<string, string> = {
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/x-m4v": ".m4v",
  "video/webm": ".webm",
  "video/x-matroska": ".mkv",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "application/x-subrip": ".srt",
  "text/vtt": ".vtt",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "application/json": ".json",
  "application/pdf": ".pdf",
};

/** A skill whose one files input accepts `mediaTypes` (10 files, 64 kB). */
function skillAccepting(mediaTypes: string[]) {
  const manifest = manifestBytes({
    tool: {
      name: "scan",
      inputs: [{ name: "files", type: "files", mediaTypes, maxCount: 10, maxTotalBytes: 65_536 }],
      outputs: [{ name: "copy", type: "file", mediaType: "text/plain" }],
    },
    permissions: { network: "none", files: "in/out", maxInputBytes: 65_536 },
  });
  return echoSkill({}, manifest).manifest;
}

const run = (files: unknown[]) => ({ skill: "echo-skill", version: "1.0.0", inputs: { files } });

describe("the gate takes code, CSV and config files (6/12)", () => {
  it("keeps every media type it knew, with the same extension", () => {
    for (const [type, extension] of Object.entries(OLD_EXTENSIONS)) expect(EXTENSIONS[type], type).toBe(extension);
  });

  it("gives each new media type its extension, the one the sdk lists first for it", () => {
    for (const [type, extension] of Object.entries(NEW_EXTENSIONS)) {
      expect(EXTENSIONS[type], type).toBe(extension);
      expect(skillFileExtension(type), type).toBe(extension);
    }
    // every media type of the sdk's table is known to the gate, under the extension the CLI expects
    for (const type of new Set(Object.values(SKILL_FILE_MEDIA_TYPES))) {
      expect(EXTENSIONS[type], type).toBeDefined();
      expect(SKILL_FILE_MEDIA_TYPES[EXTENSIONS[type]!], type).toBe(type);
    }
  });

  it("names every file <input>-<n><ext> from its media type under text/*, never from the caller's name", () => {
    const manifest = skillAccepting(["text/*"]);
    const types = Object.keys(NEW_EXTENSIONS).slice(0, 10);
    const parsed = parseRunInputs(run(types.map((type, i) => fileEntry(`../../src/secret-${i}.tsx`, type, `line ${i}\n`))), manifest);
    expect(parsed.files["files"]!.map((f) => f.name)).toEqual(types.map((type, i) => `files-${i + 1}${NEW_EXTENSIONS[type]}`));
    expect(new TextDecoder().decode(parsed.files["files"]![3]!.bytes)).toBe("line 3\n");
    for (const type of Object.keys(NEW_EXTENSIONS).slice(10)) {
      expect(parseRunInputs(run([fileEntry("x", type, "a")]), manifest).files["files"]![0]!.name, type).toBe(`files-1${NEW_EXTENSIONS[type]}`);
    }
  });

  it("names a .env file files-<n>.env, a Dockerfile files-<n>.dockerfile and a Makefile files-<n>.mk", () => {
    const manifest = skillAccepting(["text/*"]);
    const parsed = parseRunInputs(run([fileEntry(".env.local", "text/x-dotenv", "A=1\n"), fileEntry("Dockerfile", "text/x-dockerfile", "FROM x\n"), fileEntry("Makefile", "text/x-makefile", "all:\n")]), manifest);
    expect(parsed.files["files"]!.map((f) => f.name)).toEqual(["files-1.env", "files-2.dockerfile", "files-3.mk"]);
  });

  it("still refuses a media type its manifest does not accept: text/plain alone refuses text/x-python", () => {
    const plain = skillAccepting(["text/plain"]);
    expect(() => parseRunInputs(run([fileEntry("a.py", "text/x-python", "print(1)\n")]), plain)).toThrow(InputError);
    expect(() => parseRunInputs(run([fileEntry("a.py", "text/x-python", "print(1)\n")]), plain)).toThrow(/not one of text\/plain/);
    expect(parseRunInputs(run([fileEntry("a.txt", "text/plain", "x")]), plain).files["files"]![0]!.name).toBe("files-1.txt");
    const csv = skillAccepting(["text/csv"]);
    expect(() => parseRunInputs(run([fileEntry("a.tsv", "text/tab-separated-values", "a\tb\n")]), csv)).toThrow(/not one of text\/csv/);
    expect(() => parseRunInputs(run([fileEntry("a.json", "application/json", "{}")]), skillAccepting(["text/*"]))).toThrow(/not one of text\/\*/);
  });

  it("refuses a text/ media type it does not know even under text/*, and a prototype key", () => {
    const manifest = skillAccepting(["text/*"]);
    expect(() => parseRunInputs(run([fileEntry("a", "text/x-cobol", "x")]), manifest)).toThrow(/not supported by the gate/);
    expect(() => parseRunInputs(run([fileEntry("a", "text/constructor", "x")]), manifest)).toThrow(/not supported by the gate/);
    expect(() => parseRunInputs(run([fileEntry("a", "text/", "x")]), manifest)).toThrow(/not supported by the gate/);
  });

  it("counts and sizes the new types as before", () => {
    const manifest = skillAccepting(["text/*"]);
    expect(() => parseRunInputs(run(Array.from({ length: 11 }, () => fileEntry("a.csv", "text/csv", "x"))), manifest)).toThrow(/10 files at most/);
    expect(() => parseRunInputs(run([fileEntry("a.csv", "text/csv", "x".repeat(65_537))]), manifest)).toThrow(/larger than 65536/);
    const lie = { ...fileEntry("a.sol", "text/x-solidity", "contract A {}"), size: 3 };
    expect(() => parseRunInputs(run([lie]), manifest)).toThrow(/is not 3 bytes/);
  });
});
