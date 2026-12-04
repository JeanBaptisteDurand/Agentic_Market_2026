/** The real wiring, offline: a mock TEE, nothing sent (the machine is never funded nor admitted here). */
import { readMachineEnv, silentLogger } from "@am/enclave-kit";
import { ENCLAVE_REGISTRY_ABI } from "@am/skill-base";
import { createMirrorNodeClient, type JsonRpcClient } from "@am/sdk";
import { decodeFunctionData, encodeFunctionResult, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { readDataSellerEnv } from "../src/env.ts";
import { createDataSellerFromEnv, dataSellerServices, summaryChainReads } from "../src/runtime.ts";

const REGISTRY = "0x00000000000000000000000000000000006b1a01";

describe("the data seller's machine, from its environment", () => {
  it("is a kit machine of role data-seller, whose ERC-8004 file names its x402 route, and sells nothing before its admission", async () => {
    const env = readMachineEnv({ TEE: "mock", ENCLAVE_REGISTRY: REGISTRY, PUBLIC_URL: "https://seller.example", IMAGE_VERSION: "0.1.0" });
    const ds = readDataSellerEnv({ GATEWAY_URL: "https://gateway.example", SITE_URL: "https://site.example" });
    const { machine, costs, pricing } = await createDataSellerFromEnv(env, ds, silentLogger);
    try {
      expect(machine.config.role).toBe("data-seller");
      expect(machine.attestation()).toMatchObject({ v: 1, role: "data-seller", address: machine.keys.address });
      const registration = (await (await machine.app.request("/.well-known/agent-registration.json")).json()) as { services: Array<{ name: string; endpoint: string }>; x402Support: boolean; supportedTrust: string[] };
      expect(registration.x402Support).toBe(true);
      expect(registration.supportedTrust).toEqual(["tee-attestation", "reputation"]);
      expect(registration.services).toEqual([
        { name: "x402", endpoint: "https://seller.example/v1/snapshot" },
        { name: "x402-sealed", endpoint: "https://seller.example/sealed/v1" },
        { name: "tee-attestation", endpoint: "https://seller.example/attestation" },
        { name: "web", endpoint: "https://site.example/data-seller" },
      ]);
      // Its agentURI (registered by the kit's ERC-8004 step) is on its public URL too.
      expect(machine.config.publicUrl).toBe("https://seller.example");
      expect((await machine.app.request("/v1/snapshot")).status).toBe(503);
      expect(pricing.price).toBe(20_000n);
    } finally {
      costs.stop();
      machine.stop();
    }
  });

  it("names its public URL's routes and its page on our site in its ERC-8004 file", () => {
    expect(dataSellerServices("https://seller.example/", "https://site.example/")).toEqual([
      { name: "x402", endpoint: "https://seller.example/v1/snapshot" },
      { name: "x402-sealed", endpoint: "https://seller.example/sealed/v1" },
      { name: "tee-attestation", endpoint: "https://seller.example/attestation" },
      { name: "web", endpoint: "https://site.example/data-seller" },
    ]);
    // Without PUBLIC_URL, no route is named (nothing to buy from); without SITE_URL, no page.
    expect(dataSellerServices(null, "https://site.example")).toEqual([{ name: "web", endpoint: "https://site.example/data-seller" }]);
    expect(dataSellerServices(null, null)).toEqual([]);
  });

  it("refuses to start without EnclaveRegistry (it could never be admitted)", async () => {
    await expect(createDataSellerFromEnv(readMachineEnv({ TEE: "mock" }), readDataSellerEnv({}), silentLogger)).rejects.toThrow(/ENCLAVE_REGISTRY/);
  });
});

describe("the purchase's chain reads", () => {
  it("reads the gateway's admitted HPKE key on EnclaveRegistry, and refuses the reads it never needs", async () => {
    const hpke = `0x${"ab".repeat(32)}` as Hex;
    const rpc = {
      async ethCall(call: { to: string; data: Hex }) {
        expect(call.to).toBe(REGISTRY);
        const { functionName } = decodeFunctionData({ abi: ENCLAVE_REGISTRY_ABI, data: call.data });
        expect(functionName).toBe("admissionOf");
        return encodeFunctionResult({
          abi: ENCLAVE_REGISTRY_ABI,
          functionName: "admissionOf",
          result: { imageId: `0x${"00".repeat(32)}`, hpkeKey: hpke, quoteHash: `0x${"00".repeat(32)}`, admittedAt: 1n, expiresAt: 4_000_000_000n, hcsTopic: 0n, hcsSequence: 0n, route: 0 },
        } as never) as Hex;
      },
    } as unknown as JsonRpcClient;
    const reads = summaryChainReads({ rpc, mirror: createMirrorNodeClient({ baseUrl: "https://mirror.invalid" }), enclaveRegistry: REGISTRY });
    expect(await reads.admissionOf("0x1111111111111111111111111111111111111111", "inference")).toEqual({ hpkeKey: hpke, expiresAt: 4_000_000_000 });
    await expect(reads.skill("x", "1.0.0")).rejects.toThrow(/not read/);
  });
});
