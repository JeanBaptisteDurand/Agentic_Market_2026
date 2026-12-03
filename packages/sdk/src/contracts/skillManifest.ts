/**
 * The manifest of a skill (ARCHITECTURE § 5.1, spec S5 § 1). The validator of spec S5 § 1
 * is this schema: it refuses an unsafe `summary` (I4), a split that does not sum to
 * 10 000, a price above 1 USDC, an image not pinned by sha256, and any permission other
 * than `network: none` and `files: in/out` for a sealed skill.
 *
 * No other free text from the creator: the generated `SKILL.md` uses the summary only.
 */
import { z } from "zod";
import { USDC_DECIMALS, parseUsdc, tryParseUnits } from "../amounts.ts";
import { checkSummary } from "../textFilter.ts";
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
const MediaTypeSchema = z.string().regex(/^[a-z]+\/[a-z0-9.+*-]+$/, "expected a media type like video/mp4 or video/*");

/** One input of the skill's tool: files or a short text, with their limits. */
export const SkillToolInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    name: IdentifierSchema,
    type: z.literal("files"),
    mediaTypes: z.array(MediaTypeSchema).min(1).max(8),
    maxCount: z.number().int().min(1).max(20),
    maxTotalBytes: z.number().int().min(1).max(100 * 1024 * 1024),
  }),
  z.strictObject({
    name: IdentifierSchema,
    type: z.literal("text"),
    maxLength: z.number().int().min(1).max(2000),
  }),
]);
export type SkillToolInput = z.infer<typeof SkillToolInputSchema>;

/** One output of the skill's tool. */
export const SkillToolOutputSchema = z.discriminatedUnion("type", [
  z.strictObject({ name: IdentifierSchema, type: z.literal("file"), mediaType: MediaTypeSchema }),
  z.strictObject({ name: IdentifierSchema, type: z.literal("text"), maxLength: z.number().int().min(1).max(20000) }),
]);
export type SkillToolOutput = z.infer<typeof SkillToolOutputSchema>;

/** The tool that `skill_run` exposes; the MCP tool and the generated `SKILL.md` come from it. */
export const SkillToolSchema = z
  .strictObject({
    name: IdentifierSchema,
    inputs: z.array(SkillToolInputSchema).min(1).max(8),
    outputs: z.array(SkillToolOutputSchema).min(1).max(4),
  })
  .refine((tool) => new Set(tool.inputs.map((i) => i.name)).size === tool.inputs.length, "input names must be unique");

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
  name: SkillIdSchema,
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
