/**
 * The gateway boots from its compose with the optional secrets unset (Docker Compose gives `""`:
 * the testnet failure of December 5), and an empty provider key still stops it.
 */
import { gatewayCompose } from "@am/enclave-deploy";
import { composeServiceEnv, readMachineEnv } from "@am/enclave-kit";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { readGatewayEnv } from "../src/env.ts";

function expectUnset(value: object, names: string[]): void {
  for (const name of names) expect((value as Record<string, unknown>)[name], name).toBeUndefined();
}

const RP_HASH = "cd".repeat(32);

/** The gateway's environment as the real `gatewayCompose` (enclave/deploy) writes it: settings in the clear, secrets as `${NAME}`. */
function serviceEnvironment(redpillAcceptedComposeHashes: string[] = []): Record<string, string> {
  const built = gatewayCompose({
    name: "sealcell-gateway",
    image: `registry.example/sealcell-gateway@sha256:${"ab".repeat(32)}`,
    imageVersion: "0.1.0",
    enclaveRegistry: "0x00000000000000000000000000000000006B1A01",
    redpillAcceptedComposeHashes,
  });
  const doc = parse(built.dockerCompose) as { services: Record<string, { environment: Record<string, string> }> };
  return doc.services["gateway"]!.environment;
}
const COMPOSE_ENV = serviceEnvironment();
const KEY = "rp-test-key-not-real";

describe("the gateway's environment from its compose", () => {
  it("boots with only the provider key set: the empty optional secrets are unset", () => {
    const env = composeServiceEnv(COMPOSE_ENV, { REDPILL_API_KEY: KEY });
    expectUnset(readMachineEnv(env), ["PUBLIC_URL", "HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR"]);
    expect(readGatewayEnv(env)).toMatchObject({ REDPILL_API_KEY: KEY, CREDIT_PROOF: "required", RECEIPT_AUDIT: "sync", REDPILL_ACCEPTED_COMPOSE_HASHES: [] });
  });

  it("the compose passes the provider key and the optional settings as secrets, all empty when unset", () => {
    const env = composeServiceEnv(COMPOSE_ENV);
    for (const name of ["REDPILL_API_KEY", "PUBLIC_URL", "HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR"]) expect(env[name], name).toBe("");
    const pinned = composeServiceEnv(serviceEnvironment([`0x${RP_HASH}`]), { REDPILL_API_KEY: KEY });
    expect(readGatewayEnv(pinned).REDPILL_ACCEPTED_COMPOSE_HASHES).toEqual([RP_HASH]);
  });

  it("stops without the provider key, empty or absent", () => {
    expect(() => readGatewayEnv(composeServiceEnv(COMPOSE_ENV))).toThrow(/^bad environment: REDPILL_API_KEY$/);
    expect(() => readGatewayEnv(composeServiceEnv(COMPOSE_ENV, { REDPILL_API_KEY: "  " }))).toThrow(/^bad environment: REDPILL_API_KEY$/);
  });

  it("an empty setting takes the strict default, a non-empty invalid one is refused without its value", () => {
    const env = { ...composeServiceEnv(COMPOSE_ENV, { REDPILL_API_KEY: KEY }), CREDIT_PROOF: "", RECEIPT_AUDIT: "", PROVIDER_DAILY_BUDGET_USD: "", SITE_URL: "" };
    expect(readGatewayEnv(env)).toMatchObject({ CREDIT_PROOF: "required", RECEIPT_AUDIT: "sync", PROVIDER_DAILY_BUDGET_USD: 20_000_000n });
    expectUnset(readGatewayEnv(env), ["SITE_URL"]);
    expect(() => readGatewayEnv({ ...env, SITE_URL: "http://site-secret-value" })).toThrow(/^bad environment: SITE_URL$/);
    expect(() => readGatewayEnv({ ...env, CREDIT_PROOF: "optional-secret-value" })).not.toThrow(/secret-value/);
    expect(() => readMachineEnv(composeServiceEnv(COMPOSE_ENV, { REDPILL_API_KEY: KEY, PUBLIC_URL: "nope-secret-value" }))).toThrow(/^bad environment: PUBLIC_URL$/);
  });
});
