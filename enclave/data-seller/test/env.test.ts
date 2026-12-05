/**
 * The data seller boots from its real compose with the optional secrets unset (Docker Compose gives
 * `""`: the testnet failure of December 5); a non-empty invalid value and an empty safety stop are refused.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { composeServiceEnv, readMachineEnv } from "@am/enclave-kit";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { dataSellerCompose, type DataSellerComposeInput } from "../src/compose.ts";
import { DATA_SELLER_ENV_REFUSE_EMPTY, readDataSellerEnv } from "../src/env.ts";

function expectUnset(value: object, names: string[]): void {
  for (const name of names) expect((value as Record<string, unknown>)[name], name).toBeUndefined();
}

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

async function serviceEnvironment(): Promise<Record<string, string>> {
  const config = JSON.parse(await readFile(here("../deploy/data-seller.example.json"), "utf8")) as DataSellerComposeInput & { settings: Record<string, string> };
  const built = dataSellerCompose({
    ...config,
    image: `registry.example/sealcell-data-seller@sha256:${"ab".repeat(32)}`,
    enclaveRegistry: "0x00000000000000000000000000000000006B1A01",
    settings: { ...config.settings, GATEWAY_URL: "https://gateway.example" },
  });
  const doc = parse(built.dockerCompose) as { services: Record<string, { environment: Record<string, string> }> };
  return doc.services["data-seller"]!.environment;
}

describe("the data seller's environment from its compose", () => {
  it("boots when the env file sets none of the optional secrets", async () => {
    const env = composeServiceEnv(await serviceEnvironment());
    expect(env["PUBLIC_URL"]).toBe("");
    expect(readMachineEnv(env)).toMatchObject({ TEE: "dstack" });
    expectUnset(readMachineEnv(env), ["PUBLIC_URL", "HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR"]);
    expect(readDataSellerEnv(env)).toMatchObject({ GATEWAY_URL: "https://gateway.example", SNAPSHOT_PRICE: 20_000n });
    expectUnset(readDataSellerEnv(env), ["STOP_BELOW"]);
  });

  it("refuses a non-empty invalid secret, naming it without its value", async () => {
    const env = composeServiceEnv(await serviceEnvironment(), { PUBLIC_URL: "nope-secret-value" });
    expect(() => readMachineEnv(env)).toThrow(/^bad environment: PUBLIC_URL$/);
    expect(() => readMachineEnv(env)).not.toThrow(/secret-value/);
  });

  it("an empty value is unset, except the safety stop, which stops the machine", async () => {
    const env = composeServiceEnv(await serviceEnvironment());
    expect(readDataSellerEnv({ ...env, GATEWAY_URL: "", SITE_URL: "", PRICE_CAP: "" })).toMatchObject({ PRICE_CAP: 50_000n });
    expectUnset(readDataSellerEnv({ ...env, GATEWAY_URL: "", SITE_URL: "", PRICE_CAP: "" }), ["GATEWAY_URL", "SITE_URL"]);
    expect(DATA_SELLER_ENV_REFUSE_EMPTY).toEqual(["STOP_BELOW"]);
    expect(() => readDataSellerEnv({ ...env, STOP_BELOW: "" })).toThrow(/^bad environment: STOP_BELOW$/);
    expect(readDataSellerEnv({ ...env, STOP_BELOW: "1000" }).STOP_BELOW).toBe(1000n);
  });
});
