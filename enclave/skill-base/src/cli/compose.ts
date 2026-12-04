/**
 * Builds a skill machine's compose and checks it (I3, I13, I14).
 *
 *   node enclave/skill-base/src/cli/compose.ts --skill video-cut --config skills/video-cut/machine/compose.json --out out/video-cut
 *
 * Reads the compose settings (images by digest, contracts, URLs), `skills/<id>/machine/gate.json`
 * and the manifest named in the settings (default `skills/<id>/manifest.json`: the exact bytes
 * registered on `SkillRegistry`); writes `docker-compose.yml` and `app-compose.json`, prints the
 * compose hash and the checks, and exits 1 if a check fails.
 *
 * `--worker-template` writes instead `app-compose.template.json`: the same app-compose with the
 * worker image written `{{WORKER_IMAGE}}` (no `workerImage` needed in the settings), the
 * `appCompose` of the verifier's machine template (`VERIFIER_MACHINE_TEMPLATE`, I13).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { skillMachineCompose, skillMachineTemplate, type SkillMachineComposeInput } from "../compose.ts";

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const { values } = parseArgs({ options: { skill: { type: "string" }, config: { type: "string" }, out: { type: "string" }, "worker-template": { type: "boolean", default: false } } });
if (!values.skill || !values.config || !values.out) fail("usage: compose.ts --skill <id> --config <compose.json> --out <dir>");
const skill = values.skill!;
if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(skill)) fail("--skill must be a skill id");
const settings = JSON.parse(readFileSync(values.config!, "utf8")) as Omit<SkillMachineComposeInput, "gateConfig" | "manifestBytes"> & { manifest?: string };
const gateConfig = JSON.parse(readFileSync(join("skills", skill, "machine", "gate.json"), "utf8")) as unknown;
const manifestBytes = new Uint8Array(readFileSync(settings.manifest ?? join("skills", skill, "manifest.json")));
if (values["worker-template"]) {
  const { workerImage: _ignored, ...rest } = settings;
  let template;
  try {
    template = skillMachineTemplate({ ...rest, gateConfig, manifestBytes });
  } catch (error) {
    fail(error instanceof Error ? error.message : "cannot build the template");
  }
  mkdirSync(values.out!, { recursive: true });
  writeFileSync(join(values.out!, "app-compose.template.json"), `${JSON.stringify(template!.appCompose, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ role: template!.role, files: ["app-compose.template.json"] }, null, 2)}\n`);
  process.exit(0);
}
let built;
try {
  built = skillMachineCompose({ ...settings, gateConfig, manifestBytes });
} catch (error) {
  fail(error instanceof Error ? error.message : "cannot build the compose");
}
mkdirSync(values.out!, { recursive: true });
writeFileSync(join(values.out!, "docker-compose.yml"), built!.dockerCompose);
writeFileSync(join(values.out!, "app-compose.json"), built!.appComposeJson);
process.stdout.write(`${JSON.stringify({ role: built!.role, composeHash: built!.composeHash, check: built!.check, files: ["docker-compose.yml", "app-compose.json"] }, null, 2)}\n`);
if (!built!.check.ok) process.exit(1);
