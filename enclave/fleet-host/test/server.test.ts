import type { AddressInfo } from "node:net";
import { deriveHpkeKeyPair, rulesHash, sealRequest } from "@am/sdk";
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ReplayGuard } from "@am/enclave-kit";
import { afterEach, describe, expect, it } from "vitest";
import { ActivateResponseSchema, AgentStatusSchema, HostErrorBodySchema, InnerResponseSchema, LaunchResponseSchema, SEALED_AAD } from "../src/api.ts";
import { agentKeyFromAccount } from "../src/host/agentKey.ts";
import { createFleetHost } from "../src/host/fleetHost.ts";
import type { HostKit } from "../src/kit.ts";
import { createFleetHostServer } from "../src/server.ts";
import { DEPLOYMENTS, fakeHedera, OWNER_ACCOUNT, VAULT } from "./fakeHedera.ts";

const hostAccount = privateKeyToAccount(keccak256(toBytes("server test: host key")));

async function setup(serverOptions: { replays?: boolean; fallback?: (request: Request) => Response | Promise<Response> } = {}) {
  const world = fakeHedera();
  world.admit(hostAccount.address, "fleet-host");
  const kit: HostKit = {
    identity: hostAccount,
    hpke: await deriveHpkeKeyPair(toBytes(keccak256(toBytes("server test: hpke")))),
    attestation: { document: async () => ({ v: 1, role: "fleet-host", address: hostAccount.address.toLowerCase() }) },
    version: "0.0.1-test",
  };
  const host = createFleetHost({
    kit,
    // Launches unsigned here: the owner's signature is tested in hardenFleet.test.ts.
    launchAuth: { required: false, maxAgentsPerOwner: 50 },
    reads: world.reads,
    hcs: world.hcs,
    evm: world.evm,
    deployments: DEPLOYMENTS,
    now: world.now,
    sleep: async () => world.advance(2),
    waitMs: { orders: 0, funding: 0 },
    createKey: () => agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes("server test: agent")))),
  });
  const server = createFleetHostServer({
    host,
    kit,
    ...(serverOptions.replays ? { replays: new ReplayGuard() } : {}),
    ...(serverOptions.fallback ? { fallback: serverOptions.fallback } : {}),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { world, kit, host, server, base };
}

/** The client side of COMMON.md's sealed format (what the MCP does). */
async function sealed(base: string, kit: HostKit, inner: unknown) {
  const request = await sealRequest(kit.hpke.publicKey, new TextEncoder().encode(JSON.stringify(inner)), { aad: SEALED_AAD });
  const response = await fetch(`${base}/sealed/v1`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: request.message });
  expect(response.status).toBe(200);
  const plaintext = await request.openResponse(new Uint8Array(await response.arrayBuffer()));
  return InnerResponseSchema.parse(JSON.parse(new TextDecoder().decode(plaintext)));
}

describe("fleet host HTTP server", () => {
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
  });

  it("serves the attestation and health in the clear", async () => {
    const { server, base } = await setup();
    close = () => new Promise((r) => server.close(() => r()));
    expect(await (await fetch(`${base}/attestation`)).json()).toMatchObject({ role: "fleet-host" });
    expect(await (await fetch(`${base}/health`)).json()).toEqual({ v: 1, ok: true, role: "fleet-host", agents: 0, slots: 5, free: 5, open: null, version: "0.0.1-test", aiModel: null, aiPricePerDecision: null });
    // ?owner=: whether that owner may launch now (review of PR #130); a malformed owner is ignored.
    expect(((await (await fetch(`${base}/health?owner=0.0.7`)).json()) as { owner: unknown }).owner).toEqual({ account: "0.0.7", canLaunch: true, code: null, reason: null });
    expect("owner" in ((await (await fetch(`${base}/health?owner=x`)).json()) as object)).toBe(false);
    expect((await fetch(`${base}/nothing`)).status).toBe(404);
  });

  it("launches and activates through the sealed envelope, and shows the public status in the clear", async () => {
    const { server, base, kit, world } = await setup();
    close = () => new Promise((r) => server.close(() => r()));
    world.publishOrder(world.ordersTopic, { v: 1, type: "set-rules", rulesJson: world.rulesJson, rulesHash: rulesHash(world.rules) });
    const launched = await sealed(base, kit, {
      v: 1,
      method: "POST",
      path: "/agents",
      body: { v: 1, name: "dca-1", template: "smart-dca-plus", ownerAccount: OWNER_ACCOUNT, vault: VAULT, ordersTopic: world.ordersTopic, rulesJson: world.rulesJson, aiModel: null, turnSeconds: 3600 },
    });
    expect(launched.status).toBe(201);
    expect(launched.receipt).toBeNull();
    const born = LaunchResponseSchema.parse(launched.body);
    world.fund(born.agent.address, 2_500_000_000n, "0.0.7019501");
    const activated = await sealed(base, kit, { v: 1, method: "POST", path: `/agents/${born.agent.address}/activate` });
    expect(activated.status).toBe(200);
    expect(ActivateResponseSchema.parse(activated.body).agent.account).toBe("0.0.7019501");
    const status = AgentStatusSchema.parse(await (await fetch(`${base}/agents/${born.agent.address}`)).json());
    expect(status).toMatchObject({ name: "dca-1", phase: "active", vault: VAULT, account: "0.0.7019501" });
  });

  it("answers host errors inside the envelope, and envelope errors outside", async () => {
    const { server, base, kit } = await setup();
    close = () => new Promise((r) => server.close(() => r()));
    const missing = await sealed(base, kit, { v: 1, method: "POST", path: "/agents/0x1111111111111111111111111111111111111111/activate" });
    expect(missing.status).toBe(404);
    expect(HostErrorBodySchema.parse(missing.body).error.code).toBe("unknown-agent");
    const malformed = await sealed(base, kit, { hello: "world" });
    expect(malformed.status).toBe(400);
    const garbage = await fetch(`${base}/sealed/v1`, { method: "POST", body: new Uint8Array(80) });
    expect(garbage.status).toBe(400);
    // Sealed for another key: cannot be opened.
    const other = await deriveHpkeKeyPair(toBytes(keccak256(toBytes("server test: another hpke"))));
    const wrong = await sealRequest(other.publicKey, new TextEncoder().encode("{}"), { aad: SEALED_AAD });
    expect((await fetch(`${base}/sealed/v1`, { method: "POST", body: wrong.message })).status).toBe(400);
    const tooBig = await fetch(`${base}/sealed/v1`, { method: "POST", body: new Uint8Array(70 * 1024) });
    expect([400, 413]).toContain(tooBig.status);
  });

  it("refuses a sealed message it has already answered (the kit's replay guard)", async () => {
    const { server, base, kit } = await setup({ replays: true });
    close = () => new Promise((r) => server.close(() => r()));
    const request = await sealRequest(kit.hpke.publicKey, new TextEncoder().encode(JSON.stringify({ v: 1, method: "POST", path: "/agents/0x1111111111111111111111111111111111111111/activate" })), { aad: SEALED_AAD });
    const first = await fetch(`${base}/sealed/v1`, { method: "POST", body: request.message });
    expect(first.status).toBe(200);
    const again = await fetch(`${base}/sealed/v1`, { method: "POST", body: request.message });
    expect(again.status).toBe(400);
    expect(HostErrorBodySchema.parse(await again.json()).error.message).toMatch(/already served/);
  });

  it("passes only the kit's renewal and registration routes to the kit's app", async () => {
    const seen: string[] = [];
    const fallback = (request: Request) => {
      seen.push(`${request.method} ${new URL(request.url).pathname}`);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json", "set-cookie": "x=1" } });
    };
    const { server, base } = await setup({ fallback });
    close = () => new Promise((r) => server.close(() => r()));
    const renew = await fetch(`${base}/attestation/renew`, { method: "POST" });
    expect(renew.status).toBe(200);
    expect(renew.headers.get("set-cookie")).toBeNull();
    expect((await fetch(`${base}/.well-known/agent-registration.json`)).status).toBe(200);
    expect((await fetch(`${base}/attestation/renew`)).status).toBe(404);
    expect((await fetch(`${base}/model-attestation`)).status).toBe(404);
    expect(seen).toEqual(["POST /attestation/renew", "GET /.well-known/agent-registration.json"]);
  });
});
