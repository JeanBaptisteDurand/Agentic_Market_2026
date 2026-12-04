/**
 * The fingerprints the verifier measures (docs/contracts/services.md):
 *
 * - `manifestHash` = keccak256 of the manifest's exact bytes (I5, as `skill_add` checks it);
 * - `packageHash` = sha256 of the canonical JSON `{"format":"<name>-skill-package/1",
 *   "manifest":"<manifest text>","skillMd":"<generated SKILL.md>"}`, where the SKILL.md is the
 *   one the CLI generates (`generateSkillMd`, imported, never copied) with status `verified`.
 *   The package is what installs on a workstation: the manifest and our SKILL.md, no creator code
 *   (spec S5 § 2). The `verified` form is hashed because the status is not known when the creator
 *   publishes; a `flagged` install adds one line of ours to it;
 * - `imageId` = `keccak256(MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ composeHash)` (contracts/README.md),
 *   where `composeHash` is dstack's hash of the skill machine's app-compose with **the worker
 *   image built here** (I13);
 * - `reportHash` = sha256 of the report's canonical JSON (the `verify` topic, `setStatus`).
 */
import { createHash } from "node:crypto";
import { BRAND, canonicalJson } from "@am/sdk";
import { getComposeHash } from "@phala/dstack-sdk/get-compose-hash";
import { concat, keccak256, type Hex } from "viem";
// The CLI's own SKILL.md generator (I4), imported by path until `@am/cli` exports it.
import { generateSkillMd } from "../../../packages/cli/src/mcp/skillMd.ts";

export const PACKAGE_FORMAT = `${BRAND.name}-skill-package/1`;

export const sha256Hex = (bytes: Uint8Array | string): `0x${string}` => `0x${createHash("sha256").update(bytes).digest("hex")}`;

export function manifestHashOf(manifestBytes: Uint8Array): `0x${string}` {
  return keccak256(manifestBytes).toLowerCase() as `0x${string}`;
}

/** The SKILL.md a workstation installs for this manifest (the CLI's generator). */
export function skillMdFor(manifestBytes: Uint8Array, status: "verified" | "flagged"): string {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes);
  return generateSkillMd(JSON.parse(text) as unknown, { manifestHash: manifestHashOf(manifestBytes), status });
}

/** `packageHash` of a sealed skill: throws when the manifest is refused by the generator. */
export function packageHashOf(manifestBytes: Uint8Array): `0x${string}` {
  const manifest = new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes);
  const skillMd = skillMdFor(manifestBytes, "verified");
  return sha256Hex(canonicalJson({ format: PACKAGE_FORMAT, manifest, skillMd }));
}

/** sha256 of the canonical JSON of the report. */
export function reportHashOf(report: unknown): `0x${string}` {
  return sha256Hex(canonicalJson(report));
}

/**
 * The skill machine as it will be measured, minus the worker image (docs/contracts/services.md):
 * the system image's registers for the VM size, and the app-compose that `enclave/deploy`'s
 * `skillCompose()` gives with the worker image replaced by `{{WORKER_IMAGE}}`.
 */
export type MachineTemplate = {
  mrtd: Hex;
  rtmr0: Hex;
  rtmr1: Hex;
  rtmr2: Hex;
  appCompose: Record<string, unknown>;
};

export const WORKER_IMAGE_PLACEHOLDER = "{{WORKER_IMAGE}}";

const REGISTER = /^0x[0-9a-f]{96}$/;

export class MachineTemplateError extends Error {
  override name = "MachineTemplateError";
}

export function parseMachineTemplate(json: unknown): MachineTemplate {
  const t = json as Partial<Record<keyof MachineTemplate, unknown>> | null;
  if (t === null || typeof t !== "object") throw new MachineTemplateError("the machine template must be a JSON object");
  for (const key of ["mrtd", "rtmr0", "rtmr1", "rtmr2"] as const) {
    if (typeof t[key] !== "string" || !REGISTER.test((t[key] as string).toLowerCase())) throw new MachineTemplateError(`${key} must be 0x + 96 hex digits (48 bytes)`);
  }
  if (t.appCompose === null || typeof t.appCompose !== "object" || Array.isArray(t.appCompose)) throw new MachineTemplateError("appCompose must be an object");
  const text = JSON.stringify(t.appCompose);
  const count = text.split(WORKER_IMAGE_PLACEHOLDER).length - 1;
  if (count !== 1) throw new MachineTemplateError(`appCompose must name the worker image exactly once as ${WORKER_IMAGE_PLACEHOLDER}`);
  return {
    mrtd: (t.mrtd as string).toLowerCase() as Hex,
    rtmr0: (t.rtmr0 as string).toLowerCase() as Hex,
    rtmr1: (t.rtmr1 as string).toLowerCase() as Hex,
    rtmr2: (t.rtmr2 as string).toLowerCase() as Hex,
    appCompose: t.appCompose as Record<string, unknown>,
  };
}

/** The pinned worker image reference that goes into the compose. */
const PINNED_IMAGE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?::\d+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+@sha256:[0-9a-f]{64}$/;

/** The composeHash and imageId of the skill machine running `workerImage` (a pushed, pinned image). */
export function machineImageId(template: MachineTemplate, workerImage: string): { composeHash: `0x${string}`; imageId: `0x${string}` } {
  if (!PINNED_IMAGE.test(workerImage)) throw new MachineTemplateError("the worker image must be pushed and pinned (registry/name@sha256:...)");
  const appCompose = JSON.parse(JSON.stringify(template.appCompose).replace(WORKER_IMAGE_PLACEHOLDER, workerImage)) as Parameters<typeof getComposeHash>[0];
  const composeHash = `0x${getComposeHash(appCompose)}` as `0x${string}`;
  const imageId = keccak256(concat([template.mrtd, template.rtmr0, template.rtmr1, template.rtmr2, composeHash])).toLowerCase() as `0x${string}`;
  return { composeHash, imageId };
}
