/** The data seller's compose (I14, with the deploy lane's helpers and checks) and its image recipe. */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { readMachineEnv } from "@am/enclave-kit";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { DATA_SELLER_IMAGE_ENTRY, dataSellerCompose, type DataSellerComposeInput } from "../src/compose.ts";
import { readDataSellerEnv } from "../src/env.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const DIGEST = `registry.example/sealcell-data-seller@sha256:${"ab".repeat(32)}`;
const REGISTRY = "0x00000000000000000000000000000000006B1A01";

async function filledExample(): Promise<DataSellerComposeInput> {
  const text = await readFile(here("../deploy/data-seller.example.json"), "utf8");
  expect(text).toMatch(/"image": "TODO/);
  expect(text).toMatch(/"enclaveRegistry": "TODO/);
  const config = JSON.parse(text) as DataSellerComposeInput & { settings: Record<string, string> };
  return { ...config, image: DIGEST, enclaveRegistry: REGISTRY, settings: { ...config.settings, GATEWAY_URL: "https://gateway.example" } };
}

describe("the data seller's compose", () => {
  it("passes the I14 checks and measures its settings in the clear; only the kit's optional secrets are encrypted", async () => {
    const built = dataSellerCompose(await filledExample());
    expect(built.role).toBe("data-seller");
    expect(built.check).toMatchObject({ ok: true, errors: [] });
    expect(built.composeHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(built.appCompose).toMatchObject({ public_logs: false, public_sysinfo: false, public_tcbinfo: true });
    expect(built.appCompose["allowed_envs"]).toEqual(["HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR", "PUBLIC_URL"]);
    const doc = parse(built.dockerCompose) as { services: Record<string, { image: string; environment: Record<string, string>; volumes: string[]; read_only: boolean; cap_drop: string[] }> };
    const service = doc.services["data-seller"]!;
    expect(service.image).toBe(DIGEST);
    expect(service.read_only).toBe(true);
    expect(service.cap_drop).toEqual(["ALL"]);
    expect(service.volumes).toEqual(["/var/run/dstack.sock:/var/run/dstack.sock"]);
    const clear = Object.fromEntries(Object.entries(service.environment).filter(([, v]) => !v.startsWith("${")));
    expect(clear).toMatchObject({ ENCLAVE_REGISTRY: REGISTRY.toLowerCase(), GATEWAY_URL: "https://gateway.example", SNAPSHOT_PRICE: "20000", AI_DAILY_CAP: "360000", PORT: "8080" });
    // what is measured is what the machine reads
    expect(readMachineEnv(clear)).toMatchObject({ ENCLAVE_REGISTRY: REGISTRY.toLowerCase(), TEE: "dstack" });
    expect(readDataSellerEnv(clear)).toMatchObject({ GATEWAY_URL: "https://gateway.example", SNAPSHOT_PRICE: 20_000n });
    // no keyed relay, no mock TEE in the clear
    expect(clear["HEDERA_JSON_RPC_BACKUP_URL"]).toBeUndefined();
    expect(clear["TEE"]).toBeUndefined();
  });

  it("refuses a keyed RPC URL, an encrypted-only setting or a mock TEE in the clear", async () => {
    const config = await filledExample();
    expect(() => dataSellerCompose({ ...config, extraEnv: { HEDERA_JSON_RPC_URL: "https://rpc.example/v1?apikey=abc" } })).toThrow(/keyless public endpoint/);
    expect(() => dataSellerCompose({ ...config, extraEnv: { HEDERA_JSON_RPC_URL: "https://user:pass@rpc.example" } })).toThrow(/keyless public endpoint/);
    expect(() => dataSellerCompose({ ...config, settings: { ...config.settings, GATEWAY_URL: "https://gateway.example/v1?apikey=abc" } })).toThrow(/key or credentials/);
    expect(() => dataSellerCompose({ ...config, extraEnv: { HEDERA_JSON_RPC_BACKUP_URL: "https://rpc.example" } })).toThrow(/never written in the clear/);
    expect(() => dataSellerCompose({ ...config, extraEnv: { TEE: "mock" } })).toThrow(/never written in the clear/);
    expect(() => dataSellerCompose({ ...config, settings: { SNAPSHOT_PRICE: "a lot" } })).toThrow(/bad data seller settings: SNAPSHOT_PRICE/);
  });

  it("refuses a relay or a URL that carries its key as a plain path segment", async () => {
    const config = await filledExample();
    // a keyed provider relay (the key is the last path segment): never the primary relay in the clear
    expect(() => dataSellerCompose({ ...config, settings: { ...config.settings, HEDERA_JSON_RPC_URL: "https://testnet.hedera.validationcloud.io/v1/AbCdEf0123456789abcdef" } })).toThrow(/keyless public endpoint/);
    expect(() => dataSellerCompose({ ...config, extraEnv: { HEDERA_JSON_RPC_URL: "https://my-relay.example/api" } })).toThrow(/keyless public endpoint/);
    expect(() => dataSellerCompose({ ...config, extraEnv: { MIRROR_NODE_URL: "https://mirror.example/AbCdEf0123456789abcdef" } })).toThrow(/keyless public endpoint/);
    // any other URL setting with an opaque key in its path
    expect(() => dataSellerCompose({ ...config, settings: { ...config.settings, GATEWAY_URL: "https://gateway.example/k/AbCdEf0123456789abcdef" } })).toThrow(/key or credentials/);
    expect(() => dataSellerCompose({ ...config, extraEnv: { FACILITATOR_URLS: "https://x402.org/facilitator,https://f.example/0123456789abcdefXYZ" } })).toThrow(/key or credentials/);
    // the keyless public ones pass
    const ok = dataSellerCompose({ ...config, extraEnv: { HEDERA_JSON_RPC_URL: "https://testnet.hashio.io/api", MIRROR_NODE_URL: "https://testnet.mirrornode.hedera.com" } });
    expect(ok.check.ok).toBe(true);
  });

  it("never moves a measured setting out of the compose hash: only the kit's optional secrets are encrypted", async () => {
    const config = await filledExample();
    for (const name of ["AI_DAILY_CAP", "SNAPSHOT_PRICE", "GATEWAY_URL", "ENCLAVE_REGISTRY", "HEDERA_JSON_RPC_URL", "FACILITATOR_URLS", "TEE"]) {
      expect(() => dataSellerCompose({ ...config, secrets: [name] }), name).toThrow(/not one of the machine's secrets/);
    }
    expect(() => dataSellerCompose({ ...config, publicUrl: "https://seller.example", secrets: ["PUBLIC_URL"] })).toThrow(/set in the clear/);
    const built = dataSellerCompose({ ...config, secrets: ["MACHINE_OPERATOR"] });
    expect(built.check.ok).toBe(true);
    expect(built.appCompose["allowed_envs"]).toEqual(["HEDERA_JSON_RPC_BACKUP_URL", "MACHINE_OPERATOR", "PUBLIC_URL"]);
  });

  it("is built from an image pinned by its digest only, with every TODO filled", async () => {
    const config = await filledExample();
    expect(() => dataSellerCompose({ ...config, image: "registry.example/sealcell-data-seller:latest" })).toThrow(/digest/);
    expect(() => dataSellerCompose({ ...config, enclaveRegistry: "TODO" })).toThrow(/TODO/);
  });

  it("names the image's entry point, which the shared machine Dockerfile runs", async () => {
    const dockerfile = await readFile(here("../../deploy/docker/machine.Dockerfile"), "utf8");
    expect(dockerfile).toMatch(/ARG ENTRY/);
    expect(dockerfile).toMatch(/^USER node$/m);
    await expect(readFile(here(`../../../${DATA_SELLER_IMAGE_ENTRY}`), "utf8")).resolves.toMatch(/createDataSellerFromEnv/);
  });
});
