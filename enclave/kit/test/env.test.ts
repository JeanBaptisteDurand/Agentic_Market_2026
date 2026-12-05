/** An empty value means unset (Docker Compose's `${NAME}` with no value), never a default that widens trust. */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { composeServiceEnv, isEmptyEnvValue, parseMachineEnv, withoutEmptyValues } from "../src/env.ts";
import { MACHINE_ENV_REFUSE_EMPTY, machineRelays, readMachineEnv } from "../src/runtime.ts";

const REGISTRY = "0x00000000000000000000000000000000006b1a01";

/** The kit's part of a compose as the deploy builders write it: settings in the clear, optional secrets as `${NAME}`. */
const COMPOSE_ENV = {
  PORT: "8080",
  IMAGE_VERSION: "0.1.0",
  ENCLAVE_REGISTRY: REGISTRY,
  PUBLIC_URL: "${PUBLIC_URL}",
  HEDERA_JSON_RPC_BACKUP_URL: "${HEDERA_JSON_RPC_BACKUP_URL}",
  MACHINE_OPERATOR: "${MACHINE_OPERATOR}",
};

describe("Docker Compose's substitution", () => {
  it("gives an empty string for a secret the env file does not set, and the value otherwise", () => {
    expect(composeServiceEnv(COMPOSE_ENV)).toEqual({ PORT: "8080", IMAGE_VERSION: "0.1.0", ENCLAVE_REGISTRY: REGISTRY, PUBLIC_URL: "", HEDERA_JSON_RPC_BACKUP_URL: "", MACHINE_OPERATOR: "" });
    expect(composeServiceEnv(COMPOSE_ENV, { PUBLIC_URL: "https://m.example" }).PUBLIC_URL).toBe("https://m.example");
  });
});

describe("the machine's environment from a compose", () => {
  it("boots with every optional secret empty (the testnet failure of December 5: PUBLIC_URL, HEDERA_JSON_RPC_BACKUP_URL)", () => {
    const env = readMachineEnv(composeServiceEnv(COMPOSE_ENV));
    expect(env.PUBLIC_URL).toBeUndefined();
    expect(env.HEDERA_JSON_RPC_BACKUP_URL).toBeUndefined();
    expect(env.MACHINE_OPERATOR).toBeUndefined();
    expect(env.ENCLAVE_REGISTRY).toBe(REGISTRY);
    // no keyed backup: the relays are the primary and the sdk's last resort only
    expect(machineRelays(env).some((r) => typeof r !== "string" && r.label === "backup")).toBe(false);
  });

  it("reads the secrets the env file does set", () => {
    const env = readMachineEnv(composeServiceEnv(COMPOSE_ENV, { PUBLIC_URL: "https://m.example", HEDERA_JSON_RPC_BACKUP_URL: "https://296.rpc.thirdweb.com", MACHINE_OPERATOR: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" }));
    expect(env).toMatchObject({ PUBLIC_URL: "https://m.example", HEDERA_JSON_RPC_BACKUP_URL: "https://296.rpc.thirdweb.com", MACHINE_OPERATOR: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" });
  });

  it("still refuses a non-empty invalid value, naming it without its value", () => {
    for (const [name, value] of [["PUBLIC_URL", "not-a-url-secret-value"], ["HEDERA_JSON_RPC_BACKUP_URL", "nope-secret-value"], ["MACHINE_OPERATOR", "0xnot-secret-value"]] as const) {
      const run = () => readMachineEnv(composeServiceEnv(COMPOSE_ENV, { [name]: value }));
      expect(run).toThrow(new RegExp(`^bad environment: ${name}$`));
      expect(() => run()).not.toThrow(/secret-value/);
    }
  });

  it("an empty value never widens trust: an empty registry or facilitator list stops the machine, an empty TEE stays dstack", () => {
    expect(MACHINE_ENV_REFUSE_EMPTY).toEqual(["ENCLAVE_REGISTRY", "FACILITATOR_URLS"]);
    expect(() => readMachineEnv({ ...composeServiceEnv(COMPOSE_ENV), ENCLAVE_REGISTRY: "" })).toThrow(/^bad environment: ENCLAVE_REGISTRY$/);
    expect(() => readMachineEnv({ ...composeServiceEnv(COMPOSE_ENV), ENCLAVE_REGISTRY: "   " })).toThrow(/^bad environment: ENCLAVE_REGISTRY$/);
    expect(() => readMachineEnv({ ...composeServiceEnv(COMPOSE_ENV), FACILITATOR_URLS: "" })).toThrow(/^bad environment: FACILITATOR_URLS$/);
    expect(() => readMachineEnv({ ...composeServiceEnv(COMPOSE_ENV), FACILITATOR_URLS: " , " })).toThrow(/^bad environment: FACILITATOR_URLS$/);
    expect(readMachineEnv({ ...composeServiceEnv(COMPOSE_ENV), TEE: "" }).TEE).toBe("dstack");
    // both refused names are listed at once
    expect(() => readMachineEnv({ ENCLAVE_REGISTRY: "", FACILITATOR_URLS: "" })).toThrow(/^bad environment: ENCLAVE_REGISTRY, FACILITATOR_URLS$/);
  });

  it("an empty value takes the default (the strict one) where there is one", () => {
    const env = readMachineEnv({ ...composeServiceEnv(COMPOSE_ENV), PORT: "", IMAGE_VERSION: "", HEDERA_JSON_RPC_URL: "", MIRROR_NODE_URL: "", VM_COST_MICRO_USD_PER_DAY: "" });
    expect(env).toMatchObject({ PORT: 8080, IMAGE_VERSION: "dev", VM_COST_MICRO_USD_PER_DAY: 1_460_000n });
    expect(env.HEDERA_JSON_RPC_URL).toMatch(/^https:\/\//);
  });
});

describe("parseMachineEnv", () => {
  const Schema = z.object({ API_KEY: z.string().min(8), URL: z.url().optional(), CAP: z.coerce.number().optional() });

  it("keeps a required setting required: empty is missing", () => {
    expect(() => parseMachineEnv(Schema, { API_KEY: "" })).toThrow(/^bad environment: API_KEY$/);
    expect(() => parseMachineEnv(Schema, {})).toThrow(/^bad environment: API_KEY$/);
    expect(parseMachineEnv(Schema, { API_KEY: "12345678", URL: "", CAP: "" })).toEqual({ API_KEY: "12345678" });
  });

  it("refuses an empty name of refuseEmpty even when the schema would accept its absence", () => {
    expect(() => parseMachineEnv(Schema, { API_KEY: "12345678", CAP: "" }, { refuseEmpty: ["CAP"] })).toThrow(/^bad environment: CAP$/);
    expect(parseMachineEnv(Schema, { API_KEY: "12345678" }, { refuseEmpty: ["CAP"] })).toEqual({ API_KEY: "12345678" });
  });

  it("only blanks count as empty", () => {
    expect([isEmptyEnvValue(""), isEmptyEnvValue(" \t"), isEmptyEnvValue("0"), isEmptyEnvValue(undefined)]).toEqual([true, true, false, false]);
    expect(withoutEmptyValues({ A: "", B: "x", C: undefined }, ["A"])).toEqual({ env: { B: "x", C: undefined }, emptyRefused: ["A"] });
  });
});
