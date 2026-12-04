/**
 * `node ops/scripts/addresses.ts [--dotenv .env]`
 *
 * Prints the EVM address of each key of the `.env` (public data: what the contract scripts,
 * the manifests and the machines' MACHINE_OPERATOR need), never the key: for example
 * MACHINE_VERIFIER_ADDRESS = the address of VERIFIER_KEY. A key that cannot be read is named.
 */
import { parseArgs } from "node:util";
import { Redactor, loadEnv, redactingPrinter } from "../env.ts";
import { KeyError, readPrivateKey } from "../keys.ts";
import type { CliIo } from "./createTopics.ts";

/** Each key setting, and what its address is used for. */
export const KEY_SETTINGS: ReadonlyArray<{ name: string; use: string }> = [
  { name: "PLATFORM_PRIVATE_KEY", use: "the registries' owner" },
  { name: "VAULT_DEPLOYER_PRIVATE_KEY", use: "the vault deployer" },
  { name: "OPERATOR_KEY", use: "MACHINE_OPERATOR in each machine's secrets file" },
  { name: "VERIFIER_KEY", use: "MACHINE_VERIFIER_ADDRESS (DeployPlatform, route C)" },
  { name: "VERIFIER_PRIVATE_KEY", use: "SKILL_VERIFIER_ADDRESS (DeployPlatform, SkillRegistry.verifier)" },
  { name: "SKILL_CREATOR_PRIVATE_KEY", use: "creator.address in each skill manifest" },
  { name: "FAUCET_PRIVATE_KEY", use: "the faucet" },
  { name: "DEMO_RUNNER_PRIVATE_KEY", use: "the demo runner" },
];

export async function addressesCli(argv: string[], io: CliIo = {}): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, strict: true, options: { dotenv: { type: "string" } } }));
  } catch {
    (io.err ?? ((t) => process.stderr.write(t)))("usage: addresses [--dotenv <file>]\n");
    return 2;
  }
  const { env } = loadEnv({ envFile: values.dotenv, ...(io.env ? { shell: io.env } : {}) });
  const print = redactingPrinter(new Redactor(env), io.out, io.err);
  let bad = 0;
  for (const { name, use } of KEY_SETTINGS) {
    try {
      const key = readPrivateKey(env, name);
      print.line(key ? `${name}: ${key.evmAddress}  (${use})` : `${name}: not set`);
    } catch (error) {
      bad++;
      print.line(error instanceof KeyError ? error.message : `${name} cannot be read`);
    }
  }
  return bad ? 1 : 0;
}
