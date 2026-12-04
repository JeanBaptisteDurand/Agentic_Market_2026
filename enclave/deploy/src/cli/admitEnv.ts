/**
 * What `admit.ts` takes from its environment and the deployments file, kept pure so it is tested
 * (the script itself runs at import). Never returns or prints a key's value in a message.
 */
import { existsSync, readFileSync } from "node:fs";
import { DeploymentsSchema } from "@am/sdk";
import type { Route } from "../admission.ts";

export type AdmissionTargets = {
  /** `EnclaveRegistry`'s address, from `ENCLAVE_REGISTRY` or the deployments file. */
  enclaveRegistry?: string;
  /** The `machines` topic, from `--machines-topic` or the deployments file. */
  machinesTopic?: string;
};

/** `ENCLAVE_REGISTRY` and `--machines-topic` first, then the deployments file when it exists and parses. */
export function readAdmissionTargets(input: { env: Record<string, string | undefined>; deploymentsPath: string; machinesTopicFlag?: string | undefined }): AdmissionTargets {
  let enclaveRegistry = input.env["ENCLAVE_REGISTRY"] || undefined;
  let machinesTopic = input.machinesTopicFlag || undefined;
  if (existsSync(input.deploymentsPath)) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(readFileSync(input.deploymentsPath, "utf8"));
    } catch {
      raw = null;
    }
    const deployments = DeploymentsSchema.safeParse(raw);
    if (deployments.success) {
      enclaveRegistry ??= deployments.data.contracts["EnclaveRegistry"]?.address;
      machinesTopic ??= deployments.data.topics?.machines || undefined;
    }
  }
  return { ...(enclaveRegistry ? { enclaveRegistry } : {}), ...(machinesTopic ? { machinesTopic } : {}) };
}

/** The refusal when no `EnclaveRegistry` is known: starts with "not deployed yet" like every other reader. */
export function notDeployedMessage(deploymentsPath: string): string {
  return `not deployed yet: ENCLAVE_REGISTRY is not set and ${deploymentsPath} has no EnclaveRegistry (deploy the contracts and record them first, or use --offline)`;
}

/**
 * The key that signs the `machines` topic messages. The topic's submit key is the platform's or the
 * machine verifier's (`ops/scripts/create-topics.ts`), never the operator's: `MACHINES_TOPIC_KEY`
 * when set; else, in route C, the machine verifier's `VERIFIER_KEY`; else none (the operator's key
 * is used, which the topic accepts only if it was created that way).
 */
export function machinesTopicKeyFrom(env: Record<string, string | undefined>, route: Route): string | undefined {
  const explicit = env["MACHINES_TOPIC_KEY"];
  if (explicit) return explicit;
  if (route === "C" && env["VERIFIER_KEY"]) return env["VERIFIER_KEY"];
  return undefined;
}
