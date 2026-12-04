/**
 * The fleet's local files in `~/.config/<name>/`:
 * - `owner.json`: the owner wallet (spec S3 § 3), separate from the `init` wallet (`wallet.json`),
 *   which the fleet tools never read (I11). Its key is never returned, printed or logged;
 * - `agents.json`: the owner's agents (`AgentsJsonSchema`), public data only, written by
 *   `fleet_launch` with mode 0600, read by the MCP only (never by the panel's mod);
 * - `fleet-drafts.json`: the drafts of `fleet_plan` (public data, mode 0600).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AgentsJsonSchema, DraftSchema, emptyAgentsJson, EntityIdSchema, type AgentsJson, type AgentsJsonAgent, type Draft } from "@am/sdk";
import { z } from "zod";

export const OWNER_FILE = "owner.json";
export const AGENTS_FILE = "agents.json";
export const DRAFTS_FILE = "fleet-drafts.json";

export class FleetFileError extends Error {
  override name = "FleetFileError";
}

/** Writes a file atomically with mode 0600 (and its folder with 0700). */
export function writePrivateFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

// ---------------------------------------------------------------- owner.json

/**
 * `owner.json` (proposed format; lane D's `wallet` command creates it):
 * `{ "version": 1, "accountId": "0.0.x", "keyType": "ecdsa" | "ed25519", "privateKey": "<hex or DER>" }`.
 */
export const OwnerWalletFileSchema = z.object({
  version: z.literal(1),
  accountId: EntityIdSchema,
  keyType: z.enum(["ecdsa", "ed25519"]),
  privateKey: z.string().min(32).max(400),
});
export type OwnerWalletFile = z.infer<typeof OwnerWalletFileSchema>;

/** The owner's public account, or null when there is no owner wallet. Reads no key into the result. */
export function readOwnerAccount(configDir: string): string | null {
  const wallet = readOwnerWallet(configDir);
  return wallet === null ? null : wallet.accountId;
}

/**
 * The owner wallet, or null when `owner.json` does not exist. Refuses a file that others can read
 * (it holds a key). Never falls back to `wallet.json` (I11).
 */
export function readOwnerWallet(configDir: string): OwnerWalletFile | null {
  const path = join(configDir, OWNER_FILE);
  if (!existsSync(path)) return null;
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o077) !== 0) throw new FleetFileError(`${OWNER_FILE} can be read by other users (mode ${mode.toString(8)}): run chmod 600 on it`);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new FleetFileError(`${OWNER_FILE} is not JSON`);
  }
  const parsed = OwnerWalletFileSchema.safeParse(json);
  // Never echo the file's content in the error: it holds a key.
  if (!parsed.success) throw new FleetFileError(`${OWNER_FILE} is not in the expected format (version, accountId, keyType, privateKey)`);
  return parsed.data;
}

// ---------------------------------------------------------------- agents.json

export function readAgentsFile(configDir: string): AgentsJson {
  const path = join(configDir, AGENTS_FILE);
  if (!existsSync(path)) return emptyAgentsJson(null);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new FleetFileError(`${AGENTS_FILE} is not JSON`);
  }
  const parsed = AgentsJsonSchema.safeParse(json);
  if (!parsed.success) throw new FleetFileError(`${AGENTS_FILE} is malformed: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

export function writeAgentsFile(configDir: string, file: AgentsJson): void {
  const valid = AgentsJsonSchema.parse(file);
  writePrivateFile(join(configDir, AGENTS_FILE), `${JSON.stringify(valid, null, 2)}\n`);
}

/** Adds (or replaces, by `id`) an agent. */
export function upsertAgent(configDir: string, owner: string | null, agent: AgentsJsonAgent): AgentsJson {
  const file = readAgentsFile(configDir);
  const agents = file.agents.filter((a) => a.id !== agent.id);
  agents.push(agent);
  const next: AgentsJson = { version: 1, owner: owner ?? file.owner, agents };
  writeAgentsFile(configDir, next);
  return next;
}

export function findAgent(configDir: string, id: string): AgentsJsonAgent | null {
  return readAgentsFile(configDir).agents.find((a) => a.id === id) ?? null;
}

// ---------------------------------------------------------------- drafts

/** What the MCP keeps of a draft (the card is `draft`; the rest is for `fleet_launch`). */
export const StoredDraftSchema = z.object({
  draft: DraftSchema,
  templateId: z.string(),
  name: z.string(),
  aiModelId: z.string().nullable(),
  turnSeconds: z.number().int(),
  days: z.number().int(),
  /** Budget in base units: SaucerSwap USDC, Circle USDC, tinybars. */
  budget: z.object({ saucerUsdc: z.string(), circleUsdc: z.string(), hbar: z.string() }),
  /** The Sentinel's watched agents (their `agents.json` ids). */
  watch: z.array(z.string()).default([]),
  /** The recipe's params sent to the fleet host at launch (the threshold order: `{ thresholdBps }`); `{}` = defaults. */
  params: z.record(z.string(), z.number().int()).default({}),
  /** A fixed end date (unix seconds, "until Sunday"); null: `days` counted from the launch. */
  endsAt: z.number().int().nullable().default(null),
  createdAt: z.string(),
});
export type StoredDraft = z.infer<typeof StoredDraftSchema>;

const DraftsFileSchema = z.object({ version: z.literal(1), drafts: z.array(StoredDraftSchema).max(32) });

export function readDrafts(configDir: string, nowMs: number): StoredDraft[] {
  const path = join(configDir, DRAFTS_FILE);
  if (!existsSync(path)) return [];
  try {
    const parsed = DraftsFileSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    if (!parsed.success) return [];
    return parsed.data.drafts.filter((d) => Date.parse(d.draft.expiresAt) > nowMs - 7 * 86_400_000);
  } catch {
    return [];
  }
}

export function saveDraft(configDir: string, stored: StoredDraft, nowMs: number): void {
  const drafts = readDrafts(configDir, nowMs).filter((d) => d.draft.draftId !== stored.draft.draftId);
  drafts.push(stored);
  writePrivateFile(join(configDir, DRAFTS_FILE), `${JSON.stringify({ version: 1, drafts: drafts.slice(-32) }, null, 2)}\n`);
}

export function removeDraft(configDir: string, draftId: string, nowMs: number): void {
  const drafts = readDrafts(configDir, nowMs).filter((d) => d.draft.draftId !== draftId);
  writePrivateFile(join(configDir, DRAFTS_FILE), `${JSON.stringify({ version: 1, drafts }, null, 2)}\n`);
}

export type { Draft };
