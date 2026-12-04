/**
 * `deployments/hedera-testnet.json` (format fixed by the lead, docs/contracts/deployments.md):
 * read and checked with the sdk's `DeploymentsSchema`; the topics script changes `topics.<name>`
 * only and leaves every other byte of meaning as it was.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { DeploymentsSchema, HEDERA_TESTNET_EXTERNAL, type Deployments } from "@am/sdk";
import { NetworkRefused, OpsError } from "./env.ts";

export const DEFAULT_DEPLOYMENTS_FILE = "deployments/hedera-testnet.json";

export type TopicName = "machines" | "skills" | "verify";
export const TOPIC_NAMES: readonly TopicName[] = ["machines", "skills", "verify"];

export class DeploymentsFileError extends OpsError {
  override name = "DeploymentsFileError";
}

/** Reads and checks the file; a clear "not deployed yet" when it does not exist. */
export function readDeployments(path: string): { raw: Record<string, unknown>; deployments: Deployments } {
  if (!existsSync(path)) throw new DeploymentsFileError(`not deployed yet: ${path} does not exist (contracts/script/deploy.sh platform writes it)`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new DeploymentsFileError(`${path} is not valid JSON`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new DeploymentsFileError(`${path} is not a JSON object`);
  const r = raw as Record<string, unknown>;
  if (r["chainId"] !== 296 || r["network"] !== "hedera-testnet") throw new NetworkRefused(`${path} is not for Hedera testnet (chain id 296)`);
  const parsed = DeploymentsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DeploymentsFileError(`${path} does not fit the shared format: ${issue ? `${issue.path.join(".")}: ${issue.message}` : "invalid"}`);
  }
  return { raw: r, deployments: parsed.data };
}

/** The differences between the file's `external` block and the fixed public constants (empty = equal). */
export function externalDifferences(deployments: Deployments): string[] {
  const out: string[] = [];
  const walk = (expected: unknown, actual: unknown, path: string): void => {
    if (typeof expected === "object" && expected !== null) {
      for (const [k, v] of Object.entries(expected)) walk(v, (actual as Record<string, unknown> | undefined)?.[k], path ? `${path}.${k}` : k);
      return;
    }
    const same = typeof expected === "string" && typeof actual === "string" ? expected.toLowerCase() === actual.toLowerCase() : expected === actual;
    if (!same) out.push(`external.${path}`);
  };
  walk(HEDERA_TESTNET_EXTERNAL, deployments.external, "");
  return out;
}

/**
 * Sets `topics.<name>` for the given topics, re-reading the file first (another script may have
 * written it), and changes nothing else: same keys, same values, same order. Written atomically.
 */
export function writeTopicIds(path: string, ids: Partial<Record<TopicName, string>>): void {
  const { raw } = readDeployments(path);
  const topics = { ...((raw["topics"] as Record<string, unknown> | undefined) ?? {}) };
  for (const [name, id] of Object.entries(ids)) topics[name] = id;
  const next = { ...raw, topics };
  if (!DeploymentsSchema.safeParse(next).success) throw new DeploymentsFileError("the topic ids would not fit the shared format: nothing written");
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, path);
}
