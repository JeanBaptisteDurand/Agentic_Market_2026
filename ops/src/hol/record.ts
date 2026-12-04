/**
 * The HOL ids, kept next to the deployments: `deployments/hol-hedera-testnet.json` (a file of its
 * own, so the shared deployments format does not change). Each step of a listing is written as
 * soon as it is done, so a run that stops resumes where it stopped and never creates a second
 * account or topic by mistake. Public ids only.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { isEntityId } from "@am/sdk";
import { NetworkRefused, OpsError } from "../env.ts";

export const DEFAULT_HOL_RECORD_FILE = "deployments/hol-hedera-testnet.json";

const Id = z.string().refine(isEntityId, "expected 0.0.x");
const TxId = z.string().regex(/^0\.0\.\d+-\d+-\d+$/, "expected a dash transaction id");

export const HolListingRecordSchema = z.object({
  account: Id.optional(),
  accountTx: TxId.optional(),
  outboundTopicId: Id.optional(),
  inboundTopicId: Id.optional(),
  uaid: z.string().startsWith("uaid:").max(400).optional(),
  profileTopicId: Id.optional(),
  /** sha256 of the exact profile bytes stored on `profileTopicId` (HCS-1 memo). */
  profileSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** The profile topic the account memo points to now. */
  memoProfileTopicId: Id.optional(),
  memoTx: TxId.optional(),
  /** The registry's own id of our request (`transaction_id` of request-register), to confirm it. */
  registryRequestId: z.string().min(1).max(120).optional(),
  registryTopicId: Id.nullable().optional(),
  registrationTx: z.string().max(80).optional(),
  registered: z.boolean().optional(),
  updatedAt: z.string().optional(),
});
export type HolListingRecord = z.infer<typeof HolListingRecordSchema>;

export const HolRecordSchema = z.object({
  network: z.literal("hedera-testnet"),
  chainId: z.literal(296),
  updatedAt: z.string(),
  sdk: z.string(),
  registry: z.string().url(),
  baseAccount: Id,
  listings: z.record(z.string().max(120), HolListingRecordSchema),
});
export type HolRecord = z.infer<typeof HolRecordSchema>;

export function readHolRecord(path: string): HolRecord | null {
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new OpsError(`${path} is not valid JSON`);
  }
  const r = raw as { chainId?: unknown; network?: unknown };
  if (r?.chainId !== 296 || r?.network !== "hedera-testnet") throw new NetworkRefused(`${path} is not for Hedera testnet (chain id 296)`);
  const parsed = HolRecordSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new OpsError(`${path} does not fit the HOL record format: ${issue ? `${issue.path.join(".")}: ${issue.message}` : "invalid"}`);
  }
  return parsed.data;
}

/** Merges `patch` into one listing (re-reading the file first) and writes atomically. */
export function writeHolListing(path: string, base: { sdk: string; registry: string; baseAccount: string }, key: string, patch: HolListingRecord, now: Date = new Date()): HolRecord {
  const current = readHolRecord(path);
  if (current !== null && current.baseAccount !== base.baseAccount) throw new OpsError(`${path} was written for another HOL account: nothing written`);
  const at = now.toISOString();
  const next: HolRecord = {
    network: "hedera-testnet",
    chainId: 296,
    updatedAt: at,
    sdk: base.sdk,
    registry: base.registry,
    baseAccount: base.baseAccount,
    listings: { ...(current?.listings ?? {}), [key]: { ...(current?.listings[key] ?? {}), ...patch, updatedAt: at } },
  };
  HolRecordSchema.parse(next);
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, path);
  return next;
}
