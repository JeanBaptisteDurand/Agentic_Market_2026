/**
 * Builds a machine's compose and checks it (I14).
 *
 *   node enclave/deploy/src/cli/compose.ts --role inference --config enclave/deploy/config/inference.json --out out/inference
 *
 * Writes `docker-compose.yml` (for `phala deploy -c`) and `app-compose.json` (the preview of what
 * dstack measures; sha256 of its bytes is the compose hash), prints the compose hash and the
 * checks, and exits 1 if a check fails.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { fleetHostCompose, gatewayCompose, type BuiltCompose } from "../compose.ts";
import { fail, printJson, readJsonConfigOrFail } from "./args.ts";

const { values } = parseArgs({ options: { role: { type: "string" }, config: { type: "string" }, out: { type: "string" }, skill: { type: "string" } } });
if (!values.role || !values.config || !values.out) fail("usage: compose.ts --role inference|fleet-host|skill [--skill <id>] --config <file.json> --out <dir>");

// A skill machine: the skill base's builder (gate, worker behind its supervisor, its checks), as a
// child process (the skill base depends on this package, not the other way round).
if (values.role === "skill") {
  if (!values.skill) fail("--role skill needs --skill <id> (the config is skills/<id>/machine/compose.json)");
  const cli = fileURLToPath(new URL("../../../skill-base/src/cli/compose.ts", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--skill", values.skill!, "--config", values.config!, "--out", values.out!], { stdio: "inherit" });
  process.exit(result.status ?? 1);
}

const config = readJsonConfigOrFail(values.config!);
let built: BuiltCompose;
try {
  if (values.role === "inference") built = gatewayCompose(config as Parameters<typeof gatewayCompose>[0]);
  else if (values.role === "fleet-host") built = fleetHostCompose(config as Parameters<typeof fleetHostCompose>[0]);
  else fail(`unknown role ${values.role}`);
} catch (error) {
  fail(error instanceof Error ? error.message : "cannot build the compose");
}
mkdirSync(values.out!, { recursive: true });
writeFileSync(join(values.out!, "docker-compose.yml"), built.dockerCompose);
writeFileSync(join(values.out!, "app-compose.json"), built.appComposeJson);
printJson({ role: built.role, composeHash: built.composeHash, check: built.check, files: ["docker-compose.yml", "app-compose.json"] });
if (!built.check.ok) process.exit(1);
