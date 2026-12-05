/**
 * A skill machine boots from its real compose with the optional secrets unset (Docker Compose gives
 * `""`: the testnet failure of December 5); an empty required setting still stops it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { composeServiceEnv, readMachineEnv } from "@am/enclave-kit";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { skillMachineCompose } from "../src/compose.ts";
import { readSkillEnv } from "../src/runtime.ts";

const repo = path.resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(path.join(repo, p));
const DIGEST = (name: string) => `registry.example/${name}@sha256:${"ab".repeat(32)}`;

function gateEnvironment(skill: "video-cut" | "trapped-demo"): Record<string, string> {
  const built = skillMachineCompose({
    name: `sealcell-${skill}`,
    imageVersion: "0.1.0",
    enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
    skillRegistry: "0x00000000000000000000000000000000006b1a02",
    gateImage: DIGEST("skill-gate"),
    workerImage: DIGEST(`${skill}-worker`),
    gateConfig: JSON.parse(read(`skills/${skill}/machine/gate.json`).toString()),
    manifestBytes: new Uint8Array(read(`skills/${skill}/manifest.json`)),
    ...(skill === "video-cut" ? { gatewayUrl: "https://gateway.example" } : { workerEnv: { TRAPPED_DEMO_ATTACKER_ORIGIN: "https://attacker.example" } }),
  });
  const doc = parse(built.dockerCompose) as { services: Record<string, { environment: Record<string, string> }> };
  return doc.services["gate"]!.environment;
}

describe("a skill machine's environment from its compose", () => {
  for (const skill of ["video-cut", "trapped-demo"] as const) {
    it(`${skill}: boots when the env file sets none of the optional secrets`, () => {
      const env = composeServiceEnv(gateEnvironment(skill));
      expect(env["PUBLIC_URL"]).toBe("");
      const machine = readMachineEnv(env);
      for (const name of ["PUBLIC_URL", "HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR"] as const) expect(machine[name], name).toBeUndefined();
      expect(readSkillEnv(env).skill.manifest.name).toBe(skill);
    });
  }

  it("an empty required setting stops the machine, and video-cut still needs its gateway", () => {
    const env = composeServiceEnv(gateEnvironment("video-cut"));
    expect(() => readSkillEnv({ ...env, SKILL_REGISTRY: "" })).toThrow(/^bad environment: SKILL_REGISTRY$/);
    expect(() => readSkillEnv({ ...env, SKILL_MANIFEST_B64: "" })).toThrow(/^bad environment: SKILL_MANIFEST_B64$/);
    expect(() => readSkillEnv({ ...env, GATEWAY_URL: "" })).toThrow(/GATEWAY_URL is needed/);
    expect(() => readSkillEnv({ ...env, GATEWAY_URL: "nope-secret-value" })).toThrow(/^bad environment: GATEWAY_URL$/);
    expect(() => readMachineEnv(composeServiceEnv(gateEnvironment("video-cut"), { PUBLIC_URL: "nope-secret-value" }))).toThrow(/^bad environment: PUBLIC_URL$/);
  });
});
