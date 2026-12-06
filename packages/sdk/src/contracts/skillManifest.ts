/**
 * The manifest of a skill (ARCHITECTURE § 5.1, spec S5 § 1). The validator of spec S5 § 1
 * is this schema: it refuses an unsafe `summary` (I4), a split that does not sum to
 * 10 000, a price above 1 USDC, an image not pinned by sha256, and any permission other
 * than `network: none` and `files: in/out` for a sealed skill.
 *
 * No other free text from the creator: the generated `SKILL.md` uses the summary only. The names
 * (the skill id, the tool, its inputs and outputs) are printed in `SKILL.md` too, so each one
 * passes `checkSkillName` (I4): no instruction word, no secret or order word, even split at
 * hyphens, underscores, capitals or digits; plain ASCII after NFKC; 5 words at most. The media
 * types are printed there too: each one is from the fixed table `SKILL_FILE_MEDIA_TYPES` or a
 * whole family (`video/*`), so no creator word reaches the agent through them either.
 */
import { z } from "zod";
import { USDC_DECIMALS, parseUsdc, tryParseUnits } from "../amounts.ts";
import { checkSkillName, checkSummary, type SkillNameKind } from "../textFilter.ts";
import {
  AddressSchema,
  EntityIdSchema,
  SemverSchema,
  SkillIdSchema,
  UsdcDecimalSchema,
} from "./primitives.ts";

/** The highest price per call accepted for the demo (spec S5 § 1): 1 USDC. */
export const MAX_SKILL_PRICE_USDC = "1";

export const SkillSummarySchema = z.string().superRefine((summary, ctx) => {
  for (const problem of checkSummary(summary)) ctx.addIssue({ code: "custom", message: problem });
});

const IdentifierSchema = z.string().regex(/^[a-z][a-zA-Z0-9_]{0,31}$/, "expected an identifier like clips or maxSeconds");

/** Adds the I4 name check to a name's shape: every reader of a manifest refuses a name that talks to the agent. */
function checkedName<T extends z.ZodString>(shape: T, kind: SkillNameKind): T {
  return shape.superRefine((name, ctx) => {
    for (const problem of checkSkillName(name, kind)) ctx.addIssue({ code: "custom", message: `this name ${problem}` });
  }) as T;
}

/** The skill id of a manifest: `SkillIdSchema` plus the I4 name check. */
export const SkillManifestIdSchema = checkedName(SkillIdSchema, "skill");
const ToolNameSchema = checkedName(IdentifierSchema, "tool");
const InputNameSchema = checkedName(IdentifierSchema, "input");
const OutputNameSchema = checkedName(IdentifierSchema, "output");

/**
 * The media types a skill may name, by file extension (I4): a media type is printed in `SKILL.md`,
 * so it comes from this fixed table, never from the creator's words. `skill_run` uploads a file
 * only when its extension (or its whole name, `SKILL_FILE_NAME_MEDIA_TYPES`) is here, through
 * `skillFileMediaType`, so a media type outside it could never be sent.
 *
 * When a media type has several extensions, **the first one listed is the one the gate gives its
 * files** (`<input>-<n><ext>`, `skillFileExtension`; the gate's own table in
 * `enclave/skill-base/src/inputs.ts` agrees, tested there): a `.tsx` file reaches the skill as
 * `files-1.ts`. Code, data and config files are all in the `text/` family, so `text/*` accepts them.
 */
export const SKILL_FILE_MEDIA_TYPES: Readonly<Record<string, string>> = {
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
  // data
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  // code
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
  ".sql": "text/x-sql",
  ".graphql": "text/x-graphql",
  ".proto": "text/x-protobuf",
  // config and markup
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".toml": "text/x-toml",
  ".ini": "text/x-ini",
  ".cfg": "text/x-ini",
  ".conf": "text/x-ini",
  ".properties": "text/x-java-properties",
  ".xml": "text/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".log": "text/x-log",
  // the gate's extensions of the files known by their name (`SKILL_FILE_NAME_MEDIA_TYPES`)
  ".env": "text/x-dotenv",
  ".dockerfile": "text/x-dockerfile",
  ".mk": "text/x-makefile",
};

/**
 * The files known by their whole name, lower-cased, rather than an extension: `.env` (its name is
 * all extension), `Dockerfile`, `Makefile`. Their media types are in `SKILL_FILE_MEDIA_TYPES` too,
 * under the extension the gate gives them (`.env`, `.dockerfile`, `.mk`).
 */
export const SKILL_FILE_NAME_MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".env": "text/x-dotenv",
  dockerfile: "text/x-dockerfile",
  containerfile: "text/x-dockerfile",
  makefile: "text/x-makefile",
  gnumakefile: "text/x-makefile",
};

/** Name prefixes, lower-cased, for a file whose extension is not in the table: `.env.local`, `Dockerfile.dev`. */
export const SKILL_FILE_NAME_PREFIX_MEDIA_TYPES: ReadonlyArray<readonly [prefix: string, mediaType: string]> = [
  [".env.", "text/x-dotenv"],
  ["dockerfile.", "text/x-dockerfile"],
];

const ownValue = (table: Readonly<Record<string, string>>, key: string): string | null => (Object.hasOwn(table, key) ? table[key]! : null);

/**
 * The media type of a file from its base name (`config.ts`, `.env.local`, `Dockerfile`), or null
 * when the tables do not know it. In this order: the whole name (`SKILL_FILE_NAME_MEDIA_TYPES`),
 * then the extension (`SKILL_FILE_MEDIA_TYPES`; a leading dot alone is no extension, as Node's
 * `extname`), then a name prefix (`.env.production`, `Dockerfile.dev`). Case is ignored.
 */
export function skillFileMediaType(baseName: string): string | null {
  const name = baseName.toLowerCase();
  const byName = ownValue(SKILL_FILE_NAME_MEDIA_TYPES, name);
  if (byName !== null) return byName;
  const dot = name.lastIndexOf(".");
  const byExtension = dot > 0 ? ownValue(SKILL_FILE_MEDIA_TYPES, name.slice(dot)) : null;
  if (byExtension !== null) return byExtension;
  for (const [prefix, mediaType] of SKILL_FILE_NAME_PREFIX_MEDIA_TYPES) if (name.startsWith(prefix) && name.length > prefix.length) return mediaType;
  return null;
}

/** Media type → the first extension listed for it (`image/jpeg` → `.jpg`). */
const FIRST_EXTENSIONS: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [extension, mediaType] of Object.entries(SKILL_FILE_MEDIA_TYPES)) if (!map.has(mediaType)) map.set(mediaType, extension);
  return map;
})();

/**
 * The extension the gate gives a file of this media type (`<input>-<n><ext>`): the first one
 * listed for it in `SKILL_FILE_MEDIA_TYPES` (`text/x-typescript` → `.ts`, `image/jpeg` → `.jpg`).
 * Null for a family (`text/*`) or a type outside the table.
 */
export const skillFileExtension = (mediaType: string): string | null => FIRST_EXTENSIONS.get(mediaType) ?? null;

/** The families a manifest may accept whole (`video/*`). */
export const SKILL_MEDIA_TYPE_FAMILIES = ["video", "audio", "image", "text", "application"] as const;

const SKILL_MEDIA_TYPES: ReadonlySet<string> = new Set([
  ...Object.values(SKILL_FILE_MEDIA_TYPES),
  ...Object.values(SKILL_FILE_NAME_MEDIA_TYPES),
  ...SKILL_MEDIA_TYPE_FAMILIES.map((f) => `${f}/*`),
]);

/** The refusal of a media type outside the table (never quotes it). */
export const SKILL_MEDIA_TYPE_PROBLEM = "this media type is not one of the accepted media types (SKILL_FILE_MEDIA_TYPES, or video/*, audio/*, image/*, text/*, application/*)";

/** True when a manifest may name this media type: one of `SKILL_FILE_MEDIA_TYPES`, or `<family>/*`. */
export const isSkillMediaType = (type: string): boolean => SKILL_MEDIA_TYPES.has(type);

/** The problems of the media types of a manifest, as `<path>: ...` (empty: accepted; never quotes a media type). */
export function checkSkillManifestMediaTypes(manifest: {
  tool: { inputs: ReadonlyArray<{ type: string; mediaTypes?: readonly string[] }>; outputs: ReadonlyArray<{ type: string; mediaType?: string }> };
}): string[] {
  return [
    ...manifest.tool.inputs.flatMap((input, i) => (input.mediaTypes ?? []).flatMap((t, j) => (isSkillMediaType(t) ? [] : [`tool.inputs.${i}.mediaTypes.${j}: ${SKILL_MEDIA_TYPE_PROBLEM}`]))),
    ...manifest.tool.outputs.flatMap((output, i) => (output.mediaType === undefined || isSkillMediaType(output.mediaType) ? [] : [`tool.outputs.${i}.mediaType: ${SKILL_MEDIA_TYPE_PROBLEM}`])),
  ];
}

const MediaTypeSchema = z
  .string()
  .refine(isSkillMediaType, SKILL_MEDIA_TYPE_PROBLEM);

/** One input of the skill's tool: files or a short text, with their limits. */
export const SkillToolInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    name: InputNameSchema,
    type: z.literal("files"),
    mediaTypes: z.array(MediaTypeSchema).min(1).max(8),
    maxCount: z.number().int().min(1).max(20),
    maxTotalBytes: z.number().int().min(1).max(100 * 1024 * 1024),
  }),
  z.strictObject({
    name: InputNameSchema,
    type: z.literal("text"),
    maxLength: z.number().int().min(1).max(2000),
  }),
]);
export type SkillToolInput = z.infer<typeof SkillToolInputSchema>;

/** One output of the skill's tool. */
export const SkillToolOutputSchema = z.discriminatedUnion("type", [
  z.strictObject({ name: OutputNameSchema, type: z.literal("file"), mediaType: MediaTypeSchema }),
  z.strictObject({ name: OutputNameSchema, type: z.literal("text"), maxLength: z.number().int().min(1).max(20000) }),
]);
export type SkillToolOutput = z.infer<typeof SkillToolOutputSchema>;

/** The tool that `skill_run` exposes; the MCP tool and the generated `SKILL.md` come from it. */
export const SkillToolSchema = z
  .strictObject({
    name: ToolNameSchema,
    inputs: z.array(SkillToolInputSchema).min(1).max(8),
    outputs: z.array(SkillToolOutputSchema).min(1).max(4),
  })
  .refine((tool) => new Set(tool.inputs.map((i) => i.name)).size === tool.inputs.length, "input names must be unique")
  .refine((tool) => new Set(tool.outputs.map((o) => o.name)).size === tool.outputs.length, "output names must be unique");

/** Revenue split in basis points; the three parts sum to 10 000 (spec S5 § 5). */
export const SkillSplitSchema = z
  .strictObject({
    creator: z.number().int().min(0).max(10_000),
    operator: z.number().int().min(0).max(10_000),
    platform: z.number().int().min(0).max(10_000),
  })
  .refine((s) => s.creator + s.operator + s.platform === 10_000, "the split must sum to 10000 basis points");
export type SkillSplit = z.infer<typeof SkillSplitSchema>;

/** Price per call in Circle USDC, as a decimal string (`"0.05"`), above 0 and at most 1 USDC. */
export const SkillPriceSchema = UsdcDecimalSchema.refine((p) => {
  const value = tryParseUnits(p, USDC_DECIMALS);
  return value !== null && value > 0n && value <= parseUsdc(MAX_SKILL_PRICE_USDC);
}, `the price must be above 0 and at most ${MAX_SKILL_PRICE_USDC} USDC`);

/** An image pinned by its digest: `registry/name@sha256:<64 hex>` (the verifier's build, I13). */
export const PinnedImageSchema = z
  .string()
  .regex(
    /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::\d+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+@sha256:[0-9a-f]{64}$/,
    "the image must be pinned by its sha256 digest (registry/name@sha256:...)",
  );

/** A sealed skill may only ask for no network and the /in and /out folders. */
export const SealedPermissionsSchema = z.strictObject({
  network: z.literal("none"),
  files: z.literal("in/out"),
  /** The largest total input accepted, in bytes. */
  maxInputBytes: z.number().int().min(1).max(100 * 1024 * 1024),
});

export const SkillCreatorSchema = z.strictObject({
  account: EntityIdSchema,
  address: AddressSchema,
});

const ManifestBase = {
  name: SkillManifestIdSchema,
  version: SemverSchema,
  summary: SkillSummarySchema,
  tool: SkillToolSchema,
  price: SkillPriceSchema,
  split: SkillSplitSchema,
  creator: SkillCreatorSchema,
};

export const SkillManifestSchema = z.discriminatedUnion("runtime", [
  /** Runs in a sealed machine: the gate (ours) and the worker without network (the creator's code). */
  z.strictObject({
    ...ManifestBase,
    runtime: z.literal("sealed"),
    image: PinnedImageSchema,
    permissions: SealedPermissionsSchema,
  }),
  /** Runs on the workstation, with generated instructions only: no image, no creator code. */
  z.strictObject({
    ...ManifestBase,
    runtime: z.literal("local"),
  }),
]);
export type SkillManifest = z.infer<typeof SkillManifestSchema>;

/** The statuses of `SkillRegistry` (spec S1 § 2). */
export const SKILL_STATUSES = ["pending", "verified", "flagged", "rejected", "revoked"] as const;
export const SkillStatusSchema = z.enum(SKILL_STATUSES);
export type SkillStatus = z.infer<typeof SkillStatusSchema>;
