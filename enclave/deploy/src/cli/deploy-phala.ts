/**
 * Deploys a machine at Phala, the only way we do it (spec S2 § 3 step 2):
 *
 *   node enclave/deploy/src/cli/deploy-phala.ts --name sealcell-gateway \
 *     --compose out/inference/docker-compose.yml --instance-type tdx.small \
 *     --env-file <path to the secrets env file> [--node <node>] [--dry-run]
 *
 * Always `--image dstack-0.6.6 --no-public-logs --no-public-sysinfo`, never `--dev-os`; the compose
 * passes the I14 checks first. The Phala CLI is `phala` (Phala Cloud CLI 1.2.8: 1.2.9 from npm does not start on Node, docs/rehearsal.md § 7; `PHALA_BIN` to
 * change it) and reads `PHALA_CLOUD_API_KEY` from the environment; it gets only its `PHALA_*` settings
 * and what a tool needs to run (`phalaChildEnv`), never the rest of a loaded `.env`. `--dry-run` prints the command.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { checkDockerCompose } from "../composeCheck.ts";
import { phalaChildEnv, phalaDeployArgs, PhalaDeployError } from "../phala.ts";
import { fail, printJson } from "./args.ts";

const { values } = parseArgs({
  options: {
    name: { type: "string" },
    compose: { type: "string" },
    "instance-type": { type: "string", default: "tdx.small" },
    "env-file": { type: "string" },
    image: { type: "string" },
    node: { type: "string" },
    "disk-size": { type: "string" },
    role: { type: "string" },
    "dev-os": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
});
if (!values.name || !values.compose) fail("usage: deploy-phala.ts --name <cvm> --compose <docker-compose.yml> [--instance-type tdx.small] [--env-file <file>] [--dry-run]");

const check = checkDockerCompose(readFileSync(values.compose!, "utf8"), values.role ? { role: values.role } : {});
if (!check.ok) {
  printJson({ refused: "the compose fails the I14 checks", check });
  process.exit(1);
}
let args: string[];
try {
  args = phalaDeployArgs({
    name: values.name!,
    composePath: values.compose!,
    instanceType: values["instance-type"]!,
    ...(values.image ? { image: values.image } : {}),
    ...(values["env-file"] ? { envFile: values["env-file"] } : {}),
    ...(values.node ? { node: values.node } : {}),
    ...(values["disk-size"] ? { diskSize: values["disk-size"] } : {}),
    devOs: values["dev-os"]!,
  });
} catch (error) {
  fail(error instanceof PhalaDeployError ? error.message : "cannot build the deploy command");
}
// `||`, not `??`: an empty PHALA_BIN (a loaded .env with the line left empty) means the default, never ""
const bin = process.env["PHALA_BIN"] || "phala";
if (values["dry-run"]) {
  printJson({ dryRun: true, command: [bin, ...args].join(" "), check });
  process.exit(0);
}
// Only the CLI's own settings and what a tool needs to run: never the rest of a loaded .env (S8-3).
const result = spawnSync(bin, args, { stdio: "inherit", env: phalaChildEnv(process.env) });
process.exit(result.status ?? 1);
