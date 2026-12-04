/**
 * The deployments file the fleet host boots on (`deployments/hedera-testnet.json`, COMMON.md and
 * docs/contracts/deployments.md). Absent, malformed, or without `EnclaveRegistry`: the host answers
 * "not deployed yet" and does not start (nothing of ours is on Hedera testnet to act on).
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DeploymentsSchema, type Deployments } from "@am/sdk";

/** The repository's file, next to this package (copied into the image with the sources). */
export const REPO_DEPLOYMENTS_FILE = fileURLToPath(new URL("../../../deployments/hedera-testnet.json", import.meta.url));

export class NotDeployedYetError extends Error {
  override name = "NotDeployedYetError";
}

/** Reads and checks the deployments file; throws `NotDeployedYetError` (with what is missing) otherwise. */
export async function loadHostDeployments(path: string = REPO_DEPLOYMENTS_FILE): Promise<Deployments> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new NotDeployedYetError(`not deployed yet: ${path} does not exist (deploy the contracts and record them first)`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new NotDeployedYetError(`not deployed yet: ${path} is not valid JSON`);
  }
  const parsed = DeploymentsSchema.safeParse(json);
  if (!parsed.success) throw new NotDeployedYetError(`not deployed yet: ${path} does not match the deployments format (${parsed.error.issues[0]?.path.join(".")})`);
  if (!parsed.data.contracts["EnclaveRegistry"]) throw new NotDeployedYetError("not deployed yet: EnclaveRegistry is not in the deployments file");
  return parsed.data;
}
