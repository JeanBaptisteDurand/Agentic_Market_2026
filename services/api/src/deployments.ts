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

const AccountListSchema = z.array(EntityIdSchema).max(200).default([]);

/**
 * `services/api/config/accounts.hedera-testnet.json`: public account ids only (no key, no name).
 * - `team`: the accounts of the 5 team members: never external;
 * - `platform`, `operators`, `faucet`, `testAgents`: ours;
 * - `demoRunner`: the demo button's account: its payments are "funded by us".
 * Our machines and the agents of our owners are added by the indexer from public data.
 */
export const OurAccountsSchema = z.object({
  $comment: z.string().optional(),
  team: AccountListSchema,
  platform: AccountListSchema,
  operators: AccountListSchema,
  faucet: AccountListSchema,
  demoRunner: AccountListSchema,
  testAgents: AccountListSchema,
});
export type OurAccounts = z.infer<typeof OurAccountsSchema>;

export const NO_ACCOUNTS: OurAccounts = { team: [], platform: [], operators: [], faucet: [], demoRunner: [], testAgents: [] };

export type AccountsState = { kind: "absent" | "present"; accounts: OurAccounts } | { kind: "invalid"; accounts: OurAccounts; error: string };

export async function loadOurAccounts(path: string): Promise<AccountsState> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent", accounts: NO_ACCOUNTS };
    return { kind: "invalid", accounts: NO_ACCOUNTS, error: "the accounts file cannot be read" };
  }
  try {
    const parsed = OurAccountsSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return { kind: "invalid", accounts: NO_ACCOUNTS, error: "the accounts file does not match its format" };
    return { kind: "present", accounts: parsed.data };
  } catch {
    return { kind: "invalid", accounts: NO_ACCOUNTS, error: "the accounts file is not JSON" };
  }
}
