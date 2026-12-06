/**
 * The fleet host booted on the real enclave kit, offline: the kit's test machine (mock TEE, mock
 * Hedera, registries) and the host's fake Hedera. The host key is the machine's key, the sealed
 * endpoint opens with the machine's HPKE key, and the kit's renewal route is served on the host's
 * port.
 */
import type { AddressInfo } from "node:net";
import { copyFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DeploymentsSchema, rulesHash, sealRequest, verifyBirthCertificate, type Deployments } from "@am/sdk";
import type { Machine } from "@am/enclave-kit";
import { createTestMachine } from "@am/enclave-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { InnerResponseSchema, LaunchResponseSchema, SEALED_AAD } from "../src/api.ts";
import { bootFleetHost, BootError, type BootedFleetHost } from "../src/boot.ts";
import { loadHostDeployments, NotDeployedYetError } from "../src/deployments.ts";
import { FleetHostEnvSchema, readFleetHostEnv } from "../src/env.ts";
import { DEPLOYMENTS, fakeHedera, OWNER_ACCOUNT, signedLaunch, VAULT } from "./fakeHedera.ts";

const EXAMPLE = fileURLToPath(new URL("../../../deployments/hedera-testnet.example.json", import.meta.url));

/** The example file with the fake world's `EnclaveRegistry` (the external block is the same). */
async function deploymentsForTest(): Promise<Deployments> {
  const example = DeploymentsSchema.parse(JSON.parse(await readFile(EXAMPLE, "utf8")));
  return { ...example, contracts: { ...example.contracts, EnclaveRegistry: { address: DEPLOYMENTS.enclaveRegistry, contractId: "", deployTx: `0x${"00".repeat(31)}01` } } };
}

const running: Array<{ machine: Machine; booted: BootedFleetHost | null }> = [];
afterEach(async () => {
  for (const r of running.splice(0)) {
    r.machine.stop();
    await r.booted?.close();
  }
});

async function boot(envOverrides: Record<string, string> = {}, machineOptions: Parameters<typeof createTestMachine>[0] = {}) {
  const t = await createTestMachine({ role: "fleet-host", ...machineOptions });
  const entry: { machine: Machine; booted: BootedFleetHost | null } = { machine: t.machine, booted: null };
  running.push(entry);
  const world = fakeHedera();
  world.admit(t.machine.keys.address, "fleet-host");
  const booted = await bootFleetHost({
    machine: t.machine,
    deployments: await deploymentsForTest(),
    env: FleetHostEnvSchema.parse({ POLL_MS: "600000", ...envOverrides }),
    port: 0,
    hostname: "127.0.0.1",
    relays: ["http://127.0.0.1:9/never-called"],
    mirrorNodeUrl: "http://127.0.0.1:9/never-called",
    log: { info() {}, warn() {}, error() {}, addSecret() {} },
    adapters: { reads: world.reads, hcs: world.hcs, evm: world.evm },
    now: world.now,
  });
  entry.booted = booted;
  const base = `http://127.0.0.1:${(booted.server.address() as AddressInfo).port}`;
  return { t, world, booted, base };
}

describe("the fleet host on the enclave kit", () => {
  it("says in its public health the AI model it buys decisions from (AI_MODEL), so drafts name it", async () => {
    const { base } = await boot({ GATEWAY_URL: "https://gateway.invalid", AI_MODEL: "z-ai/glm-5.3", AI_MAX_PRICE: "50000" });
    const health = (await (await fetch(`${base}/health`)).json()) as Record<string, unknown>;
    expect(health["aiModel"]).toBe("z-ai/glm-5.3");
    // and the price of one decision at most (AI_MAX_PRICE), so the MCP prices the AI cap for that model
    expect(health["aiPricePerDecision"]).toBe("0.05");
    // public: no gateway URL, no key, nothing else of the settings
    expect(Object.keys(health).sort()).toEqual(["agents", "aiModel", "aiPricePerDecision", "free", "ok", "open", "role", "slots", "v", "version"]);
    // No allowlist: the open policy is on by default, one live agent per owner outside the team (review of PR #130).
    expect(health["open"]).toEqual({ slots: 5, free: 5, perOwner: 1 });
    const { base: noGateway } = await boot();
    const bare = (await (await fetch(`${noGateway}/health`)).json()) as Record<string, unknown>;
    expect(bare["aiModel"]).toBeNull();
    expect(bare["aiPricePerDecision"]).toBeNull();
  });


  it("serves the kit's attestation for role fleet-host, its health, and the kit's renewal and registration routes", async () => {
    const { t, base } = await boot();
    const doc = (await (await fetch(`${base}/attestation`)).json()) as { role: string; address: string; hpkePublicKey: string };
    expect(doc).toMatchObject({ v: 1, role: "fleet-host", address: t.machine.keys.address, hpkePublicKey: t.machine.keys.hpkePublicKey });
    expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ ok: true, role: "fleet-host", agents: 0, slots: 5, version: "0.1.0-test", aiModel: null });
    const renewed = await fetch(`${base}/attestation/renew`, { method: "POST" });
    expect(renewed.status).toBe(200);
    expect(((await renewed.json()) as { quote: string }).quote).not.toBe((doc as unknown as { quote: string }).quote);
    expect((await fetch(`${base}/.well-known/agent-registration.json`)).status).toBe(200);
  });

  it("opens launches with the machine's HPKE key, signs the birth certificate with the machine's key, and refuses a replay", async () => {
    const { t, world, base } = await boot();
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
    const body = { v: 1, name: "dca-1", template: "smart-dca-plus", ownerAccount: OWNER_ACCOUNT, vault: VAULT, vaultId: "0.0.7019502", ordersTopic: world.ordersTopic, rulesJson: world.rulesJson, aiModel: null, turnSeconds: 3600 };
    // The booted host requires the owner's signature (red team goal 6): unsigned, refused before any chain read.
    const unsigned = await sealRequest(t.machine.keys.hpke.publicKey, new TextEncoder().encode(JSON.stringify({ v: 1, method: "POST", path: "/agents", body })), { aad: SEALED_AAD });
    const refused = await fetch(`${base}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: unsigned.message });
    const refusal = InnerResponseSchema.parse(JSON.parse(new TextDecoder().decode(await unsigned.openResponse(new Uint8Array(await refused.arrayBuffer())))));
    expect(refusal).toMatchObject({ status: 401, body: { error: { code: "unauthorized" } } });
    const inner = { v: 1, method: "POST", path: "/agents", body: signedLaunch(body, t.machine.keys.address, Math.floor(world.now() / 1000)) };
    const request = await sealRequest(t.machine.keys.hpke.publicKey, new TextEncoder().encode(JSON.stringify(inner)), { aad: SEALED_AAD });
    const response = await fetch(`${base}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: request.message });
    expect(response.status).toBe(200);
    const opened = InnerResponseSchema.parse(JSON.parse(new TextDecoder().decode(await request.openResponse(new Uint8Array(await response.arrayBuffer())))));
    expect(opened.status).toBe(201);
    const born = LaunchResponseSchema.parse(opened.body);
    const verified = await verifyBirthCertificate(born.agent.certificate, { expectedHost: t.machine.keys.address, expectedVault: VAULT, expectedRulesHash: rulesHash(world.rules) });
    expect(verified.ok).toBe(true);
    const replay = await fetch(`${base}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: request.message });
    expect(replay.status).toBe(400);
  });

  it("decides by the rule alone without a gateway, and buys its decisions from the gateway when one is set", async () => {
    expect((await boot()).booted.ai).toBeNull();
    const withGateway = await boot({ GATEWAY_URL: "https://gateway.example" });
    expect(withGateway.booted.ai?.model).toBe("deepseek/deepseek-v4.1-flash-1017");
  });

  it("refuses another role, or a registry other than the deployments file's", async () => {
    await expect(boot({}, { role: "inference" })).rejects.toBeInstanceOf(BootError);
    await expect(boot({}, { config: { enclaveRegistry: "0x00000000000000000000000000000000000000e1" } })).rejects.toThrow(/ENCLAVE_REGISTRY/);
  });
});

describe("the deployments file", () => {
  it("answers not deployed yet when the file is absent, malformed, or has no EnclaveRegistry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fleet-deployments-"));
    await expect(loadHostDeployments(join(dir, "hedera-testnet.json"))).rejects.toThrow(/^not deployed yet: .*does not exist/);
    await writeFile(join(dir, "bad.json"), "{");
    await expect(loadHostDeployments(join(dir, "bad.json"))).rejects.toBeInstanceOf(NotDeployedYetError);
    const example = JSON.parse(await readFile(EXAMPLE, "utf8")) as { contracts: Record<string, unknown> };
    delete example.contracts["EnclaveRegistry"];
    await writeFile(join(dir, "partial.json"), JSON.stringify(example));
    await expect(loadHostDeployments(join(dir, "partial.json"))).rejects.toThrow(/EnclaveRegistry is not in the deployments file/);
  });

  it("reads the example's format (placeholders only: no 0.0.x id for our contracts, no topic)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fleet-deployments-"));
    await copyFile(EXAMPLE, join(dir, "hedera-testnet.json"));
    const d = await loadHostDeployments(join(dir, "hedera-testnet.json"));
    for (const name of ["EnclaveRegistry", "SkillRegistry", "ReceiptVotes", "AgentVaultFactory"]) {
      expect(d.contracts[name]?.contractId).toBe("");
      expect(d.contracts[name]?.address).toMatch(/^0x0{38}e[1-4]$/);
    }
    expect(d.topics).toEqual({ machines: "", skills: "", verify: "" });
  });

  it("reads the host's environment with its defaults, and names a bad variable without its value", () => {
    const env = readFleetHostEnv({});
    expect(env).toMatchObject({ MAX_AGENTS: 5, POLL_MS: 5000, AI_MAX_PRICE: 15_000n });
    expect(env.AI_DAILY_CAP).toBeUndefined();
    expect(env.DEPLOYMENTS_FILE).toMatch(/deployments\/hedera-testnet\.json$/);
    expect(() => readFleetHostEnv({ GATEWAY_URL: "http://secret-host.example" })).toThrow(/^bad environment: GATEWAY_URL$/);
  });
});
