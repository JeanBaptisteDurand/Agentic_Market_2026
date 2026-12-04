/**
 * Publishing a skill (spec S1 § 2, S5 § 2, contracts/README.md, docs/contracts/hcs-messages.md):
 *
 * 1. the creator calls `SkillRegistry.publish((id, version, manifestHash, packageHash, imageId,
 *    price, creatorBps, operatorBps, platformBps))` from the manifest's **exact bytes**:
 *    `manifestHash = keccak256(bytes)` (what the MCP checks, I5), `packageHash` = the verifier's
 *    `packageHashOf(bytes)`, `imageId` = the image **the verifier measured** (I13: else `setStatus`
 *    refuses `verified` and `flagged`), price in micro-USDC, split in basis points;
 * 2. the platform posts the HCS-2 `register` message on the `skills` topic (status `pending`);
 * 3. the verifier (`services/verifier`) sets the status; then `--update` posts the HCS-2 `update`
 *    with the status read on chain.
 */
import {
  SkillManifestSchema,
  SkillsTopicMessageSchema,
  encodeHcsMessage,
  parseUsdc,
  type Deployments,
  type SkillManifest,
  type SkillsTopicMessage,
} from "@am/sdk";
import { manifestHashOf, packageHashOf } from "@am/verifier";
import { decodeFunctionResult, encodeFunctionData, type Abi, type Hex } from "viem";
import skillRegistryAbiJson from "../../contracts/abi/SkillRegistry.json" with { type: "json" };

export const SKILL_REGISTRY_ABI = skillRegistryAbiJson as unknown as Abi;

/** `SkillRegistry.Status`. */
export const SKILL_STATUS = ["none", "pending", "verified", "flagged", "rejected", "revoked"] as const;
export type SkillStatus = (typeof SKILL_STATUS)[number];

const ZERO32 = `0x${"0".repeat(64)}`;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

export type Publication = {
  id: string;
  version: string;
  manifestHash: `0x${string}`;
  packageHash: `0x${string}`;
  imageId: `0x${string}`;
  price: bigint;
  creatorBps: number;
  operatorBps: number;
  platformBps: number;
};

export type Check = { name: string; ok: boolean; detail: string };

/** The fields of the verifier's report we read (docs/contracts/services.md, "Report"). */
type ReportFields = { skill?: unknown; version?: unknown; manifestHash?: unknown; status?: unknown; measured?: { imageId?: unknown; packageHash?: unknown } };

export type PublicationPlan = {
  ok: boolean;
  checks: Check[];
  manifest: SkillManifest | null;
  publication: Publication | null;
  /** The `publish` call (ABI-encoded), when the plan is complete. */
  data: Hex | null;
};

/**
 * Everything checked before any fee. `signer` is the creator key's EVM address and account (null
 * in a dry run without the key: then the creator check only looks at the manifest).
 */
export function planPublication(input: {
  manifestBytes: Uint8Array;
  imageId?: string | undefined;
  report?: unknown;
  signer?: { evmAddress: string; accountId: string | null } | null;
}): PublicationPlan {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  let manifest: SkillManifest | null = null;
  let text: string | null = null;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(input.manifestBytes);
    const parsed = SkillManifestSchema.safeParse(JSON.parse(text));
    if (parsed.success) manifest = parsed.data;
    else add("manifest", false, `refused by SkillManifestSchema: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  } catch {
    add("manifest", false, "not UTF-8 JSON");
  }
  if (!manifest) return { ok: false, checks, manifest: null, publication: null, data: null };
  add("manifest", true, `${manifest.name} ${manifest.version}, ${manifest.runtime}`);
  if (manifest.runtime !== "sealed") {
    add("runtime", false, "only sealed skills are published on SkillRegistry (a local skill has no image)");
    return { ok: false, checks, manifest, publication: null, data: null };
  }
  const placeholderImage = /registry\.invalid|pending-verifier-build|@sha256:0{64}$/.test(manifest.image);
  add("image", !placeholderImage, placeholderImage ? "the manifest still names the placeholder image: put the digest the verifier built and pushed" : manifest.image);

  const creator = manifest.creator;
  const placeholderCreator = creator.account === "0.0.0" || creator.address.toLowerCase() === ZERO_ADDRESS;
  if (placeholderCreator) add("creator", false, "the manifest's creator is the placeholder (0.0.0, zero address): put the creator account and its EVM address");
  else if (input.signer) {
    const sameAddress = creator.address.toLowerCase() === input.signer.evmAddress.toLowerCase();
    const sameAccount = input.signer.accountId === null || input.signer.accountId === creator.account;
    add("creator", sameAddress && sameAccount, sameAddress && sameAccount ? "the manifest's creator is the publishing key (SkillRegistry records msg.sender)" : "the manifest's creator is not SKILL_CREATOR_ACCOUNT_ID / SKILL_CREATOR_PRIVATE_KEY (SkillRegistry records msg.sender)");
  } else add("creator", true, "the manifest names a creator (the publishing key is checked against it when sending)");

  const manifestHash = manifestHashOf(input.manifestBytes);
  let packageHash: `0x${string}` | null = null;
  try {
    packageHash = packageHashOf(input.manifestBytes);
    add("packageHash", true, packageHash);
  } catch {
    add("packageHash", false, "the CLI's SKILL.md generator refuses this manifest");
  }

  const report = input.report as ReportFields | undefined;
  const reportImage = typeof report?.measured?.imageId === "string" ? report.measured.imageId : null;
  const imageId = (input.imageId ?? reportImage ?? null)?.toLowerCase() ?? null;
  if (imageId === null) add("imageId", false, "give --image-id or --report (the verifier's measured imageId, I13)");
  else if (!BYTES32.test(imageId) || imageId === ZERO32) add("imageId", false, "the imageId must be 0x + 64 hex digits, not zero");
  else if (input.imageId && reportImage && input.imageId.toLowerCase() !== reportImage.toLowerCase()) add("imageId", false, "--image-id differs from the report's measured imageId");
  else add("imageId", true, imageId);

  if (report !== undefined) {
    const problems: string[] = [];
    if (report.skill !== manifest.name || report.version !== manifest.version) problems.push("another skill or version");
    if (typeof report.manifestHash !== "string" || report.manifestHash.toLowerCase() !== manifestHash) problems.push("another manifest (manifestHash)");
    if (packageHash && (typeof report.measured?.packageHash !== "string" || report.measured.packageHash.toLowerCase() !== packageHash)) problems.push("another package (measured packageHash)");
    if (report.status === "rejected") problems.push("the verifier rejected this package");
    add("report", problems.length === 0, problems.length ? `the verifier's report is for ${problems.join(", ")}` : `matches the manifest; dry-run status ${String(report.status)}`);
  }

  const ok = checks.every((c) => c.ok);
  if (!ok || !packageHash || !imageId) return { ok: false, checks, manifest, publication: null, data: null };
  const publication: Publication = {
    id: manifest.name,
    version: manifest.version,
    manifestHash,
    packageHash,
    imageId: imageId as `0x${string}`,
    price: parseUsdc(manifest.price),
    creatorBps: manifest.split.creator,
    operatorBps: manifest.split.operator,
    platformBps: manifest.split.platform,
  };
  const data = encodeFunctionData({ abi: SKILL_REGISTRY_ABI, functionName: "publish", args: [publication] });
  return { ok, checks, manifest, publication, data };
}

/** The skill as `SkillRegistry.get(id, version)` returns it (the fields we use). */
export type OnChainSkill = {
  status: SkillStatus;
  creator: string;
  price: bigint;
  creatorBps: number;
  operatorBps: number;
  platformBps: number;
  manifestHash: string;
  packageHash: string;
  imageId: string;
  measuredImageId: string;
  reportHash: string;
};

export function getCallData(id: string, version: string): Hex {
  return encodeFunctionData({ abi: SKILL_REGISTRY_ABI, functionName: "get", args: [id, version] });
}

export function decodeGet(result: Hex): OnChainSkill {
  const s = decodeFunctionResult({ abi: SKILL_REGISTRY_ABI, functionName: "get", data: result }) as Record<string, unknown>;
  const status = SKILL_STATUS[Number(s["status"])] ?? "none";
  return {
    status,
    creator: String(s["creator"]).toLowerCase(),
    price: BigInt(s["price"] as bigint),
    creatorBps: Number(s["creatorBps"]),
    operatorBps: Number(s["operatorBps"]),
    platformBps: Number(s["platformBps"]),
    manifestHash: String(s["manifestHash"]).toLowerCase(),
    packageHash: String(s["packageHash"]).toLowerCase(),
    imageId: String(s["imageId"]).toLowerCase(),
    measuredImageId: String(s["measuredImageId"]).toLowerCase(),
    reportHash: String(s["reportHash"]).toLowerCase(),
  };
}

/** The check after `publish`: the chain holds exactly what was sent, in `pending`. */
export function checkPublished(onChain: OnChainSkill, p: Publication, creator: string): Check {
  const problems: string[] = [];
  if (onChain.status !== "pending") problems.push(`status ${onChain.status}`);
  if (onChain.creator !== creator.toLowerCase()) problems.push("another creator");
  if (onChain.manifestHash !== p.manifestHash || onChain.packageHash !== p.packageHash || onChain.imageId !== p.imageId) problems.push("other fingerprints");
  if (onChain.price !== p.price || onChain.creatorBps !== p.creatorBps || onChain.operatorBps !== p.operatorBps || onChain.platformBps !== p.platformBps) problems.push("another price or split");
  return { name: "on chain", ok: problems.length === 0, detail: problems.length ? problems.join(", ") : "SkillRegistry.get: pending, same fingerprints, price and split" };
}

/** The HCS-2 record of a skill version (docs/contracts/hcs-messages.md, `skills`). */
export function skillRecord(p: Publication, creator: string, status: Exclude<SkillStatus, "none">, reportHash: string | null, txId: string): NonNullable<Extract<SkillsTopicMessage, { op: "register" }>["skill"]> {
  return {
    id: p.id,
    version: p.version,
    manifestHash: p.manifestHash,
    packageHash: p.packageHash,
    imageId: p.imageId,
    price: p.price.toString(),
    split: { creator: p.creatorBps, operator: p.operatorBps, platform: p.platformBps },
    creator: creator.toLowerCase() as `0x${string}`,
    status,
    reportHash: reportHash && reportHash !== ZERO32 ? (reportHash as `0x${string}`) : null,
    txId,
  };
}

/**
 * The `register` message. `t_id`: the topic the entry points to; until the skill's machine has a
 * ledger topic, the `verify` topic (the proposal of hcs-messages.md, "to confirm by E").
 */
export function registerMessage(p: Publication, creator: string, txId: string, tId: string): Uint8Array {
  return encodeHcsMessage(SkillsTopicMessageSchema, {
    p: "hcs-2",
    op: "register",
    t_id: tId,
    m: `${p.id} ${p.version} pending`,
    skill: skillRecord(p, creator, "pending", null, txId),
  });
}

/** The `update` message after the verifier (or the platform) changed the status. */
export function updateMessage(uid: number, onChain: OnChainSkill, p: Publication, txId: string, tId: string): Uint8Array {
  if (onChain.status === "none") throw new Error("the version is not on SkillRegistry");
  return encodeHcsMessage(SkillsTopicMessageSchema, {
    p: "hcs-2",
    op: "update",
    uid: String(uid),
    t_id: tId,
    m: `${p.id} ${p.version} ${onChain.status}`,
    skill: skillRecord(p, onChain.creator, onChain.status, onChain.reportHash, txId),
  });
}

/** The publication as the chain has it (for `--update`, where the manifest is not re-read). */
export function publicationFromChain(id: string, version: string, s: OnChainSkill): Publication {
  return {
    id,
    version,
    manifestHash: s.manifestHash as `0x${string}`,
    packageHash: s.packageHash as `0x${string}`,
    imageId: s.imageId as `0x${string}`,
    price: s.price,
    creatorBps: s.creatorBps,
    operatorBps: s.operatorBps,
    platformBps: s.platformBps,
  };
}

/** What the plan needs from the deployments file. */
export function publishTargets(deployments: Deployments): { skillRegistry: { address: string; contractId: string } | null; skillsTopic: string | null; verifyTopic: string | null; missing: string[] } {
  const sr = deployments.contracts["SkillRegistry"];
  const missing: string[] = [];
  if (!sr) missing.push("contracts.SkillRegistry (deploy the platform first)");
  else if (!sr.contractId) missing.push("contracts.SkillRegistry.contractId (rerun record-deployment.mjs once the mirror node knows it)");
  const skillsTopic = deployments.topics.skills || null;
  const verifyTopic = deployments.topics.verify || null;
  if (!skillsTopic) missing.push("topics.skills (run create-topics first)");
  if (!verifyTopic) missing.push("topics.verify (run create-topics first)");
  return { skillRegistry: sr && sr.contractId ? { address: sr.address, contractId: sr.contractId } : null, skillsTopic, verifyTopic, missing };
}
