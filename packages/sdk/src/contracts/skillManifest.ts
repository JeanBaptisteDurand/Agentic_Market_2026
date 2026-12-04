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
 * only when its extension is here (the same table), so a media type outside it could never be sent.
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
};

/** The families a manifest may accept whole (`video/*`). */
export const SKILL_MEDIA_TYPE_FAMILIES = ["video", "audio", "image", "text", "application"] as const;

const SKILL_MEDIA_TYPES: ReadonlySet<string> = new Set([...Object.values(SKILL_FILE_MEDIA_TYPES), ...SKILL_MEDIA_TYPE_FAMILIES.map((f) => `${f}/*`)]);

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
