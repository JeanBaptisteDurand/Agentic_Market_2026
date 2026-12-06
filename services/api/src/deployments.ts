/**
 * Reading `deployments/hedera-testnet.json` (lane A writes it; format: docs/contracts/deployments.md)
 * and our public accounts file (the revenue classes, I12).
 *
 * The deployments file may be absent (nothing deployed yet), partial (a contract or a topic not
 * there yet, or written `""`), or broken: each case is a state the routes answer explicitly,
 * never a crash.
 */
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { DeploymentsSchema, EntityIdSchema, type ContractDeployment, type Deployments } from "@am/sdk";
import { ConfirmedExternalSchema, type ConfirmedExternal } from "./schemas.ts";

export type DeploymentState =
  | { kind: "absent"; path: string }
  | { kind: "invalid"; path: string; error: string }
  | { kind: "present"; path: string; deployments: Deployments; mtimeMs: number };

/** Our contracts, by the name used in the deployments file. */
export const CONTRACT_NAMES = ["EnclaveRegistry", "SkillRegistry", "ReceiptVotes", "AgentVaultFactory"] as const;
export type ContractName = (typeof CONTRACT_NAMES)[number];

/** A deployed contract the indexer can read: its address and its `0.0.x` id (the mirror node knows it). */
export type ReadyContract = { name: string; address: `0x${string}`; contractId: string };

export async function loadDeployments(path: string): Promise<DeploymentState> {
  let text: string;
  let mtimeMs: number;
  try {
    const info = await stat(path);
    mtimeMs = info.mtimeMs;
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent", path };
    return { kind: "invalid", path, error: "the deployments file cannot be read" };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: "invalid", path, error: "the deployments file is not JSON" };
  }
  const parsed = DeploymentsSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { kind: "invalid", path, error: `the deployments file does not match the format: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim() };
  }
  return { kind: "present", path, deployments: parsed.data, mtimeMs };
}

/** A contract that is deployed and has its `0.0.x` id, or null. */
export function readyContract(deployments: Deployments, name: string): ReadyContract | null {
  const entry = (deployments.contracts as Record<string, ContractDeployment | undefined>)[name];
  if (!entry || !entry.contractId) return null;
  return { name, address: entry.address.toLowerCase() as `0x${string}`, contractId: entry.contractId };
}

/** A topic of the file, or null while it is absent or `""`. */
export function readyTopic(deployments: Deployments, name: "machines" | "skills" | "verify"): string | null {
  return deployments.topics[name] || null;
}

// ---------------------------------------------------------------- our public accounts (I12)

/**
 * The roles of `services/api/config/accounts.hedera-testnet.json` (shape and meaning:
 * `accounts.hedera-testnet.example.json`). Public account ids only, never a key or a name:
 * - `team`: the accounts of the 5 team members: never external;
 * - `platform`: the platform's accounts (deployments, the `machines` and `verify` topics);
 * - `operators`: the operators of our machines;
 * - `verifier`: the verifier's account (`VERIFIER_ACCOUNT_ID`), even if it is the platform's;
 * - `faucet`: the faucet's account (`FAUCET_ACCOUNT_ID`): what it gives is "funded by us";
 * - `demoRunner`: the demo button's account (`DEMO_RUNNER_ACCOUNT_ID`): its payments are "funded by us";
 * - `testAgents`: our own test agents (may be empty).
 * Every role must be present (an empty list is written `[]`), except `verifier`: a file written
 * from docs/contracts/services.md (which puts the verifier under `platform`) is still read, and
 * the classification stays incomplete (no external figure) until `verifier` is listed. Our
 * machines and the agents of our owners are added by the indexer from public data.
 *
 * One optional list is not a role of ours: `confirmedExternal`, the buyers the team confirmed in
 * writing are none of its members' accounts (`{ account, confirmedOn, by, source }`, reviewed by
 * hand). Their payments are published as external even while `team` is incomplete. An account
 * listed both there and in one of our roles makes the whole file invalid (fail closed: nothing is
 * then called external).
 */
export const ACCOUNT_ROLES = ["team", "platform", "operators", "verifier", "faucet", "demoRunner", "testAgents"] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

const AccountListSchema = z.array(EntityIdSchema).max(200);

export const OurAccountsSchema = z.strictObject({
  $comment: z.string().max(4000).optional(),
  team: AccountListSchema,
  platform: AccountListSchema,
  operators: AccountListSchema,
  verifier: AccountListSchema.optional(),
  faucet: AccountListSchema,
  demoRunner: AccountListSchema,
  testAgents: AccountListSchema,
  confirmedExternal: z.array(ConfirmedExternalSchema).max(50).optional(),
});
export type OurAccounts = Omit<z.infer<typeof OurAccountsSchema>, "$comment" | "verifier" | "confirmedExternal"> & {
  verifier: string[];
  confirmedExternal: ConfirmedExternal[];
};

export const NO_ACCOUNTS: OurAccounts = { team: [], platform: [], operators: [], verifier: [], faucet: [], demoRunner: [], testAgents: [], confirmedExternal: [] };

/** The optional key of the accounts file that lists confirmed outside buyers (not a role of ours). */
export const CONFIRMED_EXTERNAL_KEY = "confirmedExternal";

/** The accounts listed both as confirmed outside buyers and in one of our roles. */
function confirmedButOurs(record: Record<string, unknown>): string[] {
  const list = record[CONFIRMED_EXTERNAL_KEY];
  if (!Array.isArray(list)) return [];
  const ours = new Set(ACCOUNT_ROLES.flatMap((r) => (Array.isArray(record[r]) ? (record[r] as unknown[]) : [])));
  return [...new Set(list.flatMap((e) => (e !== null && typeof e === "object" && ours.has((e as { account?: unknown }).account) ? [String((e as { account: unknown }).account)] : [])))];
}

export type AccountsState = { kind: "absent" | "present"; accounts: OurAccounts } | { kind: "invalid"; accounts: OurAccounts; error: string };

/** Why a parsed JSON value is not an accounts file: the missing roles, the unknown keys, the bad entries. */
export function accountsFileProblems(json: unknown): string[] {
  if (json === null || typeof json !== "object" || Array.isArray(json)) return ["it is not a JSON object"];
  const record = json as Record<string, unknown>;
  const problems: string[] = [];
  const missing = ACCOUNT_ROLES.filter((r) => !(r in record));
  if (missing.length > 0) problems.push(`missing roles: ${missing.join(", ")} (write [] for an empty one)`);
  const unknown = Object.keys(record).filter((k) => k !== "$comment" && k !== CONFIRMED_EXTERNAL_KEY && !(ACCOUNT_ROLES as readonly string[]).includes(k));
  if (unknown.length > 0) problems.push(`unknown keys: ${unknown.slice(0, 8).join(", ")}`);
  for (const role of ACCOUNT_ROLES) {
    if (!(role in record)) continue;
    const parsed = AccountListSchema.safeParse(record[role]);
    if (!parsed.success) problems.push(`${role} must be a list of account ids like 0.0.1234 (200 at most)`);
  }
  if ("$comment" in record && typeof record.$comment !== "string") problems.push("$comment must be a string");
  if (CONFIRMED_EXTERNAL_KEY in record && !z.array(ConfirmedExternalSchema).max(50).safeParse(record[CONFIRMED_EXTERNAL_KEY]).success) {
    problems.push(`${CONFIRMED_EXTERNAL_KEY} must be a list of { account, confirmedOn (YYYY-MM-DD), by, source } (50 at most)`);
  }
  const both = confirmedButOurs(record);
  if (both.length > 0) problems.push(`listed both as ours and as confirmed outside buyers: ${both.slice(0, 8).join(", ")}`);
  return problems;
}

export async function loadOurAccounts(path: string): Promise<AccountsState> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent", accounts: NO_ACCOUNTS };
    return { kind: "invalid", accounts: NO_ACCOUNTS, error: "the accounts file cannot be read" };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: "invalid", accounts: NO_ACCOUNTS, error: "the accounts file is not JSON" };
  }
  const parsed = OurAccountsSchema.safeParse(json);
  if (!parsed.success) {
    const problems = accountsFileProblems(json);
    return { kind: "invalid", accounts: NO_ACCOUNTS, error: `the accounts file does not match its format: ${(problems.length > 0 ? problems : ["see accounts.hedera-testnet.example.json"]).join("; ")}` };
  }
  // fail closed: an account cannot be both ours and a confirmed outside buyer
  const both = confirmedButOurs(json as Record<string, unknown>);
  if (both.length > 0) return { kind: "invalid", accounts: NO_ACCOUNTS, error: `the accounts file lists accounts both as ours and as confirmed outside buyers: ${both.slice(0, 8).join(", ")}` };
  const { $comment: _comment, verifier, confirmedExternal, ...rest } = parsed.data;
  return { kind: "present", accounts: { ...rest, verifier: verifier ?? [], confirmedExternal: confirmedExternal ?? [] } };
}
