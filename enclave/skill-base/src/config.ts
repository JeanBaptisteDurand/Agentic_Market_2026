/**
 * The gate's settings for one skill (`skills/<id>/machine/gate.json`), passed in the compose in
 * the clear, so they are measured in the compose hash: which driver runs the worker, where each
 * output is in `/out`, the time and size limits, how the split is computed, and (video-cut) the
 * AI plan purchase.
 *
 * The manifest travels with it (`SKILL_MANIFEST_B64`, its exact bytes): the gate checks at boot,
 * and again every few minutes, that its keccak256 is the hash `SkillRegistry` holds for this
 * id and version (I5), that the status is `verified` or `flagged`, and that the price matches.
 */
import { SkillManifestSchema } from "@am/sdk";
import { keccak256, type Hex } from "viem";
import { z } from "zod";
import type { SealedManifest } from "./inputs.ts";
import { SAFE_FILE_NAME } from "./worker.ts";

const BaseUnits = z.union([z.string().regex(/^\d{1,18}$/), z.number().int().min(0)]).transform((v) => BigInt(v));

export const GateConfigSchema = z.strictObject({
  skill: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
  version: z.string().max(32),
  /** `single`: one worker command (`run`); `video-cut`: analyze, plan purchase, render. */
  driver: z.enum(["single", "video-cut"]),
  /** Each manifest output → its file in `/out`, with a size limit. */
  outputs: z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,31}$/), z.strictObject({ file: z.string().regex(SAFE_FILE_NAME), maxBytes: z.number().int().min(1).max(64 * 1024 * 1024) })),
  worker: z
    .strictObject({
      /** The supervisor's limit per command (ms). */
      timeoutMs: z.number().int().min(1_000).max(300_000).default(120_000),
      /** The mode of the `single` driver. */
      mode: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).default("run"),
    })
    .default({ timeoutMs: 120_000, mode: "run" }),
  /** The whole call, from the payment's check to the answer (ms); video-cut runs two commands. */
  requestTimeoutMs: z.number().int().min(5_000).max(600_000).default(150_000),
  /** Calls waiting for the worker, beyond the one it runs. */
  maxWaiting: z.number().int().min(0).max(32).default(4),
  split: z
    .strictObject({
      /** `net`: the parts are taken on the price less what the call cost on chain (the AI plan); `gross`: on the price. */
      base: z.enum(["net", "gross"]).default("net"),
    })
    .default({ base: "net" }),
  plan: z
    .strictObject({
      /** The one price the gate accepts to pay for a plan (base units): 0.015 USDC. */
      price: BaseUnits.default(15_000n),
      /** At most this much spent on plans per UTC day (base units). */
      dailyCap: BaseUnits.default(1_000_000n),
      /**
       * Plans a payer may leave unpaid per UTC day (bought for a call that was then not charged:
       * the render failed, or the payment did not settle); beyond it, that payer's calls get the
       * fallback plan, so nobody can burn the daily cap for free.
       */
      unpaidPerPayerDaily: z.number().int().min(0).max(1_000).default(3),
      model: z.string().max(120).optional(),
    })
    .optional(),
});
export type GateConfig = z.infer<typeof GateConfigSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

export type LoadedSkill = {
  config: GateConfig;
  manifest: SealedManifest;
  /** The exact bytes, and their keccak256 (what `SkillRegistry` must hold). */
  manifestBytes: Uint8Array;
  manifestHash: Hex;
};

/** Reads the gate config and the manifest, and checks they agree. Throws `ConfigError` with a reason. */
export function loadSkill(configJson: unknown, manifestBytes: Uint8Array): LoadedSkill {
  const config = GateConfigSchema.safeParse(configJson);
  if (!config.success) throw new ConfigError(`bad gate config: ${config.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
  } catch {
    throw new ConfigError("the manifest is not UTF-8 JSON");
  }
  const parsed = SkillManifestSchema.safeParse(raw);
  if (!parsed.success) throw new ConfigError(`the manifest is refused: ${parsed.error.issues[0]?.path.join(".") ?? "?"}`);
  const manifest = parsed.data;
  if (manifest.runtime !== "sealed") throw new ConfigError("only a sealed skill runs on the skill base");
  const c = config.data;
  if (manifest.name !== c.skill || manifest.version !== c.version) throw new ConfigError("the gate config and the manifest name different skills");
  for (const output of manifest.tool.outputs) {
    if (!Object.hasOwn(c.outputs, output.name)) throw new ConfigError(`output ${output.name} has no file in the gate config`);
  }
  for (const name of Object.keys(c.outputs)) {
    if (!manifest.tool.outputs.some((o) => o.name === name)) throw new ConfigError(`the gate config names an output the manifest does not have: ${name}`);
  }
  if (c.driver === "video-cut" && c.plan === undefined) throw new ConfigError("the video-cut driver needs the plan settings");
  return { config: c, manifest, manifestBytes, manifestHash: keccak256(manifestBytes) };
}
