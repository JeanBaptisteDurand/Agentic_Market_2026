/**
 * The worker image measured once (decision A6, option a).
 *
 * A Docker build is not reproducible (layer dates, the apt step's network), so a live run that
 * rebuilt the image would measure another digest than the one the creator published from the dry
 * run, and `setStatus` would revert (I13). Instead, the live run may reuse the image its own dry
 * run built and pushed (`--worker-image <repo>@sha256:<digest>`), and only after checking that this
 * image was built here from this exact package:
 *
 * - the dry run wrote a record (`<out>/<id>-<version>.worker-image.json`) with the image's digest
 *   and the hash of its **build inputs**: the regenerated Dockerfile (with our wrapper stage), the
 *   build context (every file, path and sha256), the supervisor, the build's network;
 * - the live run recomputes those inputs from the package as it is now: they must be equal, and
 *   the record must name exactly the image given, in our own push repository;
 * - the image itself carries the same hash in a label of ours (set by our build), read from the
 *   image pinned by digest (content-addressed: the bytes are the ones the dry run pushed).
 *
 * Any difference refuses the reuse (a `VerifierError`: no status is given, nothing goes on chain).
 * The proof stays the same: the verifier built that image from source.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BRAND, canonicalJson } from "@am/sdk";
import { sha256Hex } from "./hashes.ts";
import type { BuildInputs, VerifyReport } from "./types.ts";

export const BUILD_INPUTS_FORMAT = `${BRAND.name}-worker-build-inputs/1`;
/** The image label our build sets: the hash of its build inputs. */
export const BUILD_INPUTS_LABEL = `${BRAND.name}.verifier.build-inputs`;

const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

/** The build inputs of one build: what the image is made of, as hashes. */
export async function buildInputsOf(input: { contextDir: string; files: readonly string[]; dockerfile: string; supervisorSha256: string; network: "none" | "default" }): Promise<BuildInputs> {
  const files: { path: string; sha256: string }[] = [];
  for (const path of [...input.files].sort()) files.push({ path, sha256: sha256(await readFile(join(input.contextDir, path))) });
  const parts = {
    format: BUILD_INPUTS_FORMAT,
    dockerfileSha256: sha256(input.dockerfile),
    contextSha256: sha256(canonicalJson(files)),
    supervisorSha256: input.supervisorSha256,
    network: input.network,
  };
  return { ...parts, hash: sha256Hex(canonicalJson(parts)) };
}

/** The record the CLI writes next to the report (`<id>-<version>.worker-image.json`), from the report alone. */
export function workerImageRecord(report: VerifyReport): Record<string, unknown> | null {
  const { workerImage, workerDigest, composeHash, imageId, supervisorSha256, buildInputs } = report.measured;
  if (workerImage === null) return null;
  return { skill: report.skill, version: report.version, workerImage, workerDigest, composeHash, imageId, supervisorSha256, buildInputs, modes: report.checks.template.modes, status: report.status };
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const PART_NAMES: [keyof BuildInputs, string][] = [
  ["dockerfileSha256", "the regenerated Dockerfile"],
  ["contextSha256", "the build context (the package's files)"],
  ["supervisorSha256", "the supervisor"],
  ["network", "the build's network"],
  ["format", "the build inputs' format"],
];

/**
 * Why the image given cannot be reused for this package (empty: it can). Checks the image's name
 * and the dry run's record; the image's own label is checked by the caller (it needs Docker).
 */
export function reuseProblems(input: { imageRef: string; record: unknown; pushRepository: string | null; skill: string; version: string; buildInputs: BuildInputs }): string[] {
  const problems: string[] = [];
  if (input.pushRepository === null) return ["VERIFIER_PUSH_REPOSITORY is not set: only an image our dry run pushed there can be reused"];
  const pinned = new RegExp(`^${escapeRegExp(input.pushRepository)}@sha256:([0-9a-f]{64})$`).exec(input.imageRef);
  if (pinned === null) return [`--worker-image must be pinned in our repository (${input.pushRepository}@sha256:<64 hex digits>)`];
  const digest = pinned[1] as string;
  const record = input.record as Partial<Record<string, unknown>> | null;
  if (record === null || typeof record !== "object" || Array.isArray(record)) return ["the dry run's record is not a JSON object"];
  if (record["skill"] !== input.skill || record["version"] !== input.version) problems.push("the dry run's record is for another skill or version");
  if (record["workerImage"] !== input.imageRef || record["workerDigest"] !== digest) problems.push("the dry run's record names another image");
  const recorded = record["buildInputs"] as Partial<Record<keyof BuildInputs, unknown>> | null | undefined;
  if (recorded === null || typeof recorded !== "object") {
    problems.push("the dry run's record has no build inputs (written by an older verifier): run the dry run again");
    return problems;
  }
  const changed = PART_NAMES.filter(([key]) => recorded[key] !== input.buildInputs[key]).map(([, name]) => name);
  if (changed.length > 0) problems.push(`changed since the dry run: ${changed.join(", ")}`);
  else if (recorded.hash !== input.buildInputs.hash) problems.push("the dry run's record has another build inputs hash");
  return problems;
}
