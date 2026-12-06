import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SKILL_FILE_MEDIA_TYPES,
  SKILL_FILE_NAME_MEDIA_TYPES,
  SkillManifestSchema,
  isSkillMediaType,
  skillFileExtension,
  skillFileMediaType,
} from "../src/contracts/skillManifest.ts";

const repo = path.resolve(import.meta.dirname, "../../..");
const videoCut = JSON.parse(readFileSync(path.join(repo, "skills/video-cut/manifest.json"), "utf8")) as { tool: { inputs: Array<Record<string, unknown>> } };

/** Code, data and config files: extension → media type (6/12). */
const NEW_TYPES: Record<string, string> = {
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".ts": "text/x-typescript",
  ".tsx": "text/x-typescript",
  ".mts": "text/x-typescript",
  ".cts": "text/x-typescript",
  ".js": "text/javascript",
  ".jsx": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".py": "text/x-python",
  ".sol": "text/x-solidity",
  ".rs": "text/x-rust",
  ".go": "text/x-go",
  ".java": "text/x-java",
  ".kt": "text/x-kotlin",
  ".swift": "text/x-swift",
  ".rb": "text/x-ruby",
  ".php": "text/x-php",
  ".c": "text/x-c",
  ".h": "text/x-c",
  ".cpp": "text/x-c++",
  ".cc": "text/x-c++",
  ".hpp": "text/x-c++",
  ".cs": "text/x-csharp",
  ".sh": "text/x-shellscript",
  ".bash": "text/x-shellscript",
  ".zsh": "text/x-shellscript",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".toml": "text/x-toml",
  ".ini": "text/x-ini",
  ".cfg": "text/x-ini",
  ".conf": "text/x-ini",
  ".xml": "text/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".sql": "text/x-sql",
  ".graphql": "text/x-graphql",
  ".proto": "text/x-protobuf",
  ".properties": "text/x-java-properties",
  ".log": "text/x-log",
};

/** The table before 6/12: every entry is kept as it was. */
const OLD_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".srt": "application/x-subrip",
  ".vtt": "text/vtt",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".pdf": "application/pdf",
};

describe("code, CSV and config files in the sdk's table", () => {
  it("keeps every entry of the table as it was, and adds the code, data and config types", () => {
    for (const [extension, type] of Object.entries({ ...OLD_TYPES, ...NEW_TYPES })) expect(SKILL_FILE_MEDIA_TYPES[extension], extension).toBe(type);
    expect(SKILL_FILE_MEDIA_TYPES[".env"]).toBe("text/x-dotenv");
    expect(SKILL_FILE_MEDIA_TYPES[".dockerfile"]).toBe("text/x-dockerfile");
    expect(SKILL_FILE_MEDIA_TYPES[".mk"]).toBe("text/x-makefile");
    expect(Object.values(SKILL_FILE_NAME_MEDIA_TYPES).every((type) => Object.values(SKILL_FILE_MEDIA_TYPES).includes(type))).toBe(true);
  });

  it("puts every new type in the text/ family, so text/* accepts it in a manifest; an unknown type is still refused", () => {
    const added = [...Object.values(NEW_TYPES), "text/x-dotenv", "text/x-dockerfile", "text/x-makefile"];
    for (const type of added) {
      expect(type.startsWith("text/"), type).toBe(true);
      expect(isSkillMediaType(type), type).toBe(true);
    }
    for (const type of ["text/x-unknown", "text/x-pascal", "application/x-sh", "text/x-typescript;charset=utf-8", "TEXT/CSV", "text/csv "]) expect(isSkillMediaType(type), type).toBe(false);
  });

  it("a manifest may accept text/* or name the new types, and is still refused with a type outside the table", () => {
    const withTypes = (mediaTypes: string[]) => {
      const m = structuredClone(videoCut);
      m.tool.inputs[0] = { ...m.tool.inputs[0], mediaTypes };
      return SkillManifestSchema.safeParse(m).success;
    };
    expect(withTypes(["text/*"])).toBe(true);
    expect(withTypes(["text/csv", "text/tab-separated-values"])).toBe(true);
    expect(withTypes(["text/*", "text/x-dotenv", "application/json"])).toBe(true);
    expect(withTypes(["text/x-solidity", "text/x-cobol"])).toBe(false);
  });

  it("gives a file its media type by extension, or by its whole name for .env, Dockerfile and Makefile", () => {
    expect(skillFileMediaType("config.ts")).toBe("text/x-typescript");
    expect(skillFileMediaType("App.TSX")).toBe("text/x-typescript");
    expect(skillFileMediaType("trades.csv")).toBe("text/csv");
    expect(skillFileMediaType("Vault.sol")).toBe("text/x-solidity");
    expect(skillFileMediaType("clip.MP4")).toBe("video/mp4");
    expect(skillFileMediaType(".env")).toBe("text/x-dotenv");
    expect(skillFileMediaType(".env.local")).toBe("text/x-dotenv");
    expect(skillFileMediaType(".env.production")).toBe("text/x-dotenv");
    expect(skillFileMediaType("prod.env")).toBe("text/x-dotenv");
    expect(skillFileMediaType("Dockerfile")).toBe("text/x-dockerfile");
    expect(skillFileMediaType("Dockerfile.dev")).toBe("text/x-dockerfile");
    expect(skillFileMediaType("api.dockerfile")).toBe("text/x-dockerfile");
    expect(skillFileMediaType("Makefile")).toBe("text/x-makefile");
    expect(skillFileMediaType("rules.mk")).toBe("text/x-makefile");
    // a known extension wins over a name prefix; a leading dot alone is no extension
    expect(skillFileMediaType(".env.json")).toBe("application/json");
    expect(skillFileMediaType(".eslintrc.yml")).toBe("text/yaml");
    for (const name of ["README", ".bashrc", ".env.", "id_rsa", "key.pem", "photo.heic", "a.", "", "constructor", "toString", "x.constructor", "__proto__", ".npmrc"]) {
      expect(skillFileMediaType(name), name).toBeNull();
    }
  });

  it("gives each media type the extension listed first: the one the gate names its files with", () => {
    expect(skillFileExtension("text/x-typescript")).toBe(".ts");
    expect(skillFileExtension("text/javascript")).toBe(".js");
    expect(skillFileExtension("text/x-c")).toBe(".c");
    expect(skillFileExtension("text/x-c++")).toBe(".cpp");
    expect(skillFileExtension("text/x-shellscript")).toBe(".sh");
    expect(skillFileExtension("text/yaml")).toBe(".yaml");
    expect(skillFileExtension("text/x-ini")).toBe(".ini");
    expect(skillFileExtension("text/html")).toBe(".html");
    expect(skillFileExtension("text/x-dotenv")).toBe(".env");
    expect(skillFileExtension("text/x-dockerfile")).toBe(".dockerfile");
    expect(skillFileExtension("text/x-makefile")).toBe(".mk");
    expect(skillFileExtension("image/jpeg")).toBe(".jpg");
    expect(skillFileExtension("text/*")).toBeNull();
    expect(skillFileExtension("text/x-unknown")).toBeNull();
  });
});
