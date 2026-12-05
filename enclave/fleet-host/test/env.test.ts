/**
 * The fleet host boots from its real compose with the optional secrets unset (Docker Compose gives
 * `""`: the testnet failure of December 5), and an empty value never widens trust.
 */
import { fleetHostCompose } from "@am/enclave-deploy";
import { composeServiceEnv, readMachineEnv } from "@am/enclave-kit";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { FLEET_HOST_ENV_REFUSE_EMPTY, readFleetHostEnv } from "../src/env.ts";

function expectUnset(value: object, names: string[]): void {
  for (const name of names) expect((value as Record<string, unknown>)[name], name).toBeUndefined();
}

const OWNERS = ["0.0.7019310", "0.0.7019311"];

function serviceEnvironment(): Record<string, string> {
  const built = fleetHostCompose({
    name: "sealcell-fleet",
    image: `registry.example/sealcell-fleet-host@sha256:${"ab".repeat(32)}`,
    imageVersion: "0.1.0",
    enclaveRegistry: "0x00000000000000000000000000000000006B1A01",
    ownerAllowlist: OWNERS,
    maxAgentsPerOwner: 3,
    extraEnv: { GATEWAY_URL: "https://gateway.example" },
  });
  const doc = parse(built.dockerCompose) as { services: Record<string, { environment: Record<string, string> }> };
  return doc.services["fleet-host"]!.environment;
}

describe("the fleet host's environment from its compose", () => {
  it("boots when the env file sets none of the optional secrets", () => {
    const env = composeServiceEnv(serviceEnvironment());
    expect(env["HEDERA_JSON_RPC_BACKUP_URL"]).toBe("");
    expect(readMachineEnv(env)).toMatchObject({ TEE: "dstack" });
    expectUnset(readMachineEnv(env), ["PUBLIC_URL", "HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR"]);
    expect(readFleetHostEnv(env)).toMatchObject({ GATEWAY_URL: "https://gateway.example", OWNER_ALLOWLIST: OWNERS, MAX_AGENTS_PER_OWNER: 3 });
  });

  it("refuses a non-empty invalid secret, naming it without its value", () => {
    const env = composeServiceEnv(serviceEnvironment(), { HEDERA_JSON_RPC_BACKUP_URL: "nope-secret-value" });
    expect(() => readMachineEnv(env)).toThrow(/^bad environment: HEDERA_JSON_RPC_BACKUP_URL$/);
    expect(() => readMachineEnv(env)).not.toThrow(/secret-value/);
  });

  it("never reads an empty allowlist, gateway pin or AI cap as 'no limit': the host stops", () => {
    const env = composeServiceEnv(serviceEnvironment());
    expect(FLEET_HOST_ENV_REFUSE_EMPTY).toEqual(["OWNER_ALLOWLIST", "GATEWAY_KEY", "AI_DAILY_CAP"]);
    expect(() => readFleetHostEnv({ ...env, OWNER_ALLOWLIST: "" })).toThrow(/^bad environment: OWNER_ALLOWLIST$/);
    expect(() => readFleetHostEnv({ ...env, GATEWAY_KEY: " " })).toThrow(/^bad environment: GATEWAY_KEY$/);
    expect(() => readFleetHostEnv({ ...env, AI_DAILY_CAP: "" })).toThrow(/^bad environment: AI_DAILY_CAP$/);
    // absent (not written in the compose) keeps its documented meaning
    const { OWNER_ALLOWLIST: _omit, ...noList } = env;
    expect(readFleetHostEnv(noList).OWNER_ALLOWLIST).toBeUndefined();
    // the others: empty is unset
    expect(readFleetHostEnv({ ...env, GATEWAY_URL: "", AGENT_PAGE_BASE_URL: "", MAX_AGENTS: "" })).toMatchObject({ MAX_AGENTS: 5 });
    expectUnset(readFleetHostEnv({ ...env, GATEWAY_URL: "", AGENT_PAGE_BASE_URL: "", MAX_AGENTS: "" }), ["GATEWAY_URL", "AGENT_PAGE_BASE_URL"]);
  });
});
