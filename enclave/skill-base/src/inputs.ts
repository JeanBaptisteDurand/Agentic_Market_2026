/**
 * The inner `/run` body (docs/contracts/skill-machine.md, "POST /run"), read against the skill's
 * manifest before any payment. The body is what the local MCP's `skill_run` sends
 * (`packages/cli/src/mcp/skills.ts`):
 *
 *   { "skill": "<id>", "version": "<version>",
 *     "inputs": { "<files input>": [{ "name", "mediaType", "size", "data": "<base64>" }], "<text input>": "…" },
 *     "run": "<32 lowercase hex digits>" (optional: the demo run id of demo-runner) }
 *
 * - Every input is one of the manifest's; counts, media types and sizes are checked against the
 *   manifest (per input and in total, `permissions.maxInputBytes`), and each declared size must be
 *   the decoded size.
 * - **The caller's file names are never used on disk**: each file becomes `<input>-<n><ext>`, the
 *   extension taken from its media type (an allowlist). Path traversal and links cannot be named.
 * - Errors name the field, never the content.
 */
import type { SkillManifest } from "@am/sdk";
import { z } from "zod";

/**
 * Media types the gate knows, and the extension it gives their files. For a media type with
 * several extensions in the sdk's `SKILL_FILE_MEDIA_TYPES`, it is the first one listed there
 * (`skillFileExtension`): a `.tsx` reaches the skill as `<input>-<n>.ts`. Code, data and config
 * files are all `text/...`, so a manifest accepts them with `text/*`.
 */
export const EXTENSIONS: Readonly<Record<string, string>> = {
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
  // data
  "text/csv": ".csv",
  "text/tab-separated-values": ".tsv",
  // code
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
  "text/x-sql": ".sql",
  "text/x-graphql": ".graphql",
  "text/x-protobuf": ".proto",
  // config and markup
  "text/yaml": ".yaml",
  "text/x-toml": ".toml",
  "text/x-ini": ".ini",
  "text/x-java-properties": ".properties",
  "text/xml": ".xml",
  "text/html": ".html",
  "text/css": ".css",
  "text/x-log": ".log",
  // files known by their name on the workstation (`.env`, `.env.local`, `Dockerfile`, `Makefile`)
  "text/x-dotenv": ".env",
  "text/x-dockerfile": ".dockerfile",
  "text/x-makefile": ".mk",
};

export type SealedManifest = Extract<SkillManifest, { runtime: "sealed" }>;

export type InputFile = {
  /** The name the gate gives it in `/in`. */
  name: string;
  mediaType: string;
  bytes: Uint8Array;
};

export type RunInputs = {
  skill: string;
  version: string;
  files: Record<string, InputFile[]>;
  texts: Record<string, string>;
  /** The demo run id (trapped-demo's split screen), if given. */
  run: string | null;
  /** Bytes of every file, decoded. */
  totalBytes: number;
};

export class InputError extends Error {
  override name = "InputError";
}

const FileEntrySchema = z.strictObject({
  name: z.string().max(255),
  mediaType: z.string().max(80),
  size: z.number().int().min(0),
  data: z.string(),
});

const RunBodySchema = z.strictObject({
  skill: z.string().max(64),
  version: z.string().max(32),
  inputs: z.record(z.string().max(32), z.unknown()),
  run: z.string().regex(/^[0-9a-f]{32}$/).optional(),
});

/**
 * Standard padded base64, checked in one pass without a regular expression (a regex with a
 * repeated group overflows the stack on a 40 MB string: video-cut's clips).
 */
export function isPaddedBase64(data: string): boolean {
  if (data.length % 4 !== 0) return false;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const end = data.length - padding;
  for (let i = 0; i < end; i++) {
    const c = data.charCodeAt(i);
    const ok = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47;
    if (!ok) return false;
  }
  return true;
}

export function mediaTypeAllowed(type: string, allowed: readonly string[]): boolean {
  return allowed.some((a) => a === type || (a.endsWith("/*") && type.startsWith(a.slice(0, -1))));
}

/** Reads and checks a `/run` body; throws `InputError` before any payment when it does not fit. */
export function parseRunInputs(body: unknown, manifest: SealedManifest): RunInputs {
  const parsed = RunBodySchema.safeParse(body);
  if (!parsed.success) throw new InputError(`malformed run request: ${parsed.error.issues[0]?.path.join(".") || "body"}`);
  const { skill, version, inputs, run } = parsed.data;
  if (skill !== manifest.name) throw new InputError(`this machine runs ${manifest.name}, not ${skill}`);
  if (version !== manifest.version) throw new InputError(`this machine runs ${manifest.name} ${manifest.version}, not ${version}`);

  const declared = new Map(manifest.tool.inputs.map((input) => [input.name, input]));
  for (const key of Object.keys(inputs)) if (!declared.has(key)) throw new InputError(`unknown input ${key}`);

  const files: Record<string, InputFile[]> = {};
  const texts: Record<string, string> = {};
  let totalBytes = 0;
  for (const input of manifest.tool.inputs) {
    const value = inputs[input.name];
    if (input.type === "text") {
      if (value === undefined) continue;
      if (typeof value !== "string") throw new InputError(`${input.name} must be text`);
      if (Array.from(value).length > input.maxLength) throw new InputError(`${input.name} is longer than ${input.maxLength} characters`);
      texts[input.name] = value;
      continue;
    }
    if (value === undefined) {
      files[input.name] = [];
      continue;
    }
    if (!Array.isArray(value)) throw new InputError(`${input.name} must be a list of files`);
    if (value.length > input.maxCount) throw new InputError(`${input.name} takes ${input.maxCount} files at most`);
    let inputBytes = 0;
    const list: InputFile[] = [];
    for (const [index, raw] of value.entries()) {
      const entry = FileEntrySchema.safeParse(raw);
      if (!entry.success) throw new InputError(`${input.name}[${index}] is malformed`);
      const { mediaType, size, data } = entry.data;
      if (!mediaTypeAllowed(mediaType, input.mediaTypes)) throw new InputError(`${input.name}[${index}] is not one of ${input.mediaTypes.join(", ")}`);
      const extension = Object.hasOwn(EXTENSIONS, mediaType) ? EXTENSIONS[mediaType] : undefined;
      if (extension === undefined) throw new InputError(`${input.name}[${index}]: media type ${mediaType} is not supported by the gate`);
      // sizes first, from the declared size and the text length, before decoding anything
      inputBytes += size;
      totalBytes += size;
      if (inputBytes > input.maxTotalBytes) throw new InputError(`${input.name} is larger than ${input.maxTotalBytes} bytes`);
      if (totalBytes > manifest.permissions.maxInputBytes) throw new InputError(`the inputs are larger than ${manifest.permissions.maxInputBytes} bytes`);
      if (data.length !== Math.ceil(size / 3) * 4 || !isPaddedBase64(data)) throw new InputError(`${input.name}[${index}] is not ${size} bytes of base64`);
      const bytes = new Uint8Array(Buffer.from(data, "base64"));
      if (bytes.length !== size) throw new InputError(`${input.name}[${index}] is not ${size} bytes`);
      list.push({ name: `${input.name}-${index + 1}${extension}`, mediaType, bytes });
    }
    files[input.name] = list;
  }
  return { skill, version, files, texts, run: run ?? null, totalBytes };
}
