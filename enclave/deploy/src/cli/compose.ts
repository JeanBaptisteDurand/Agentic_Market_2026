/**
 * Builds a machine's compose and checks it (I14).
 *
 *   node enclave/deploy/src/cli/compose.ts --role inference --config enclave/deploy/config/inference.json --out out/inference
 *
 * Writes `docker-compose.yml` (for `phala deploy -c`) and `app-compose.json` (the preview of what
 * dstack measures; sha256 of its bytes is the compose hash), prints the compose hash and the
 * checks, and exits 1 if a check fails.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fleetHostCompose, gatewayCompose, skillCompose, type BuiltCompose } from "../compose.ts";
import { fail, printJson, readJsonConfig } from "./args.ts";

const { values } = parseArgs({ options: { role: { type: "string" }, config: { type: "string" }, out: { type: "string" } } });
if (!values.role || !values.config || !values.out) fail("usage: compose.ts --role inference|fleet-host|skill --config <file.json> --out <dir>");

const config = readJsonConfig(values.config!);
let built: BuiltCompose;
try {
  if (values.role === "inference") built = gatewayCompose(config as Parameters<typeof gatewayCompose>[0]);
  else if (values.role === "fleet-host") built = fleetHostCompose(config as Parameters<typeof fleetHostCompose>[0]);
  else if (values.role === "skill") built = skillCompose(config as Parameters<typeof skillCompose>[0]);
  else fail(`unknown role ${values.role}`);
} catch (error) {
  fail(error instanceof Error ? error.message : "cannot build the compose");
}
mkdirSync(values.out!, { recursive: true });
writeFileSync(join(values.out!, "docker-compose.yml"), built.dockerCompose);
writeFileSync(join(values.out!, "app-compose.json"), built.appComposeJson);
printJson({ role: built.role, composeHash: built.composeHash, check: built.check, files: ["docker-compose.yml", "app-compose.json"] });
if (!built.check.ok) process.exit(1);
