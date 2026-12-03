import { describe, expect, it } from "vitest";
import { toLongZeroAddress } from "@am/sdk";
import { ABIS } from "../src/events.ts";
import { MachinesResponseSchema } from "../src/schemas.ts";
import { hashscanLinksOk, start } from "./helpers.ts";
import { COMPOSE, ID, IMAGE, KEYS, NOW, ts } from "./world.ts";
import { keccak256, toBytes } from "viem";

const registry = { id: ID.registry, address: toLongZeroAddress(ID.registry) };

describe("GET /api/machines (the proofs page)", () => {
  it("counts the machines verified now, with their admission, expiry, compose hash and system image", async () => {
    const s = await start();
    const r = await s.get("/api/machines");
    const body = MachinesResponseSchema.parse(r.json);
    expect(body.verifiedCount).toBe(3);
    expect(body.routes).toEqual({ A: 3, C: 0 });
    expect(body.registry).toEqual({ address: toLongZeroAddress(ID.registry), contractId: ID.registry, link: `https://hashscan.io/testnet/contract/${ID.registry}` });
    const gateway = body.machines.find((m) => m.role === "inference" && m.verified)!;
    expect(gateway).toMatchObject({
      address: KEYS.gateway.address.toLowerCase(),
      account: ID.gateway,
      status: "verified",
      route: "A",
      admittedAt: "2026-12-04T09:00:00.000Z",
      expiresAt: "2026-12-12T09:00:00.000Z",
      admissionLink: "https://hashscan.io/testnet/transaction/1796374800.000000001",
      imageId: IMAGE.inference,
      composeHash: COMPOSE.inference,
      systemImage: "dstack-0.6.6",
      vmSize: "tdx.small",
      ledgerTopic: ID.gatewayLedger,
      hbarBalance: "24.00",
      erc8004: { agentId: "101", tag: "tdx-dcap", link: "https://hashscan.io/testnet/transaction/1796375100.000000000" },
    });
    expect(gateway.proof).toEqual({ topic: ID.machinesTopic, sequence: 1, link: "https://hashscan.io/testnet/transaction/1796374700.000000000" });
    const old = body.machines.find((m) => m.account === ID.oldGateway)!;
    expect(old).toMatchObject({ status: "expired", verified: false });
    // Verified first.
    expect(body.machines.slice(0, 3).every((m) => m.verified)).toBe(true);
    expect(hashscanLinksOk(r.json)).toEqual({ ok: true, bad: [] });
  });

  it("drops a machine whose key is revoked or whose image is withdrawn", async () => {
    const s = await start();
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "EnclaveRevoked", { key: KEYS.videoCut.address, by: KEYS.platform.address }, ts(NOW - 100));
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "ImageDisallowed", { roleId: keccak256(toBytes("fleet-host")), imageId: IMAGE.fleetHost, role: "fleet-host" }, ts(NOW - 50));
    await s.indexer.refresh();
    const body = MachinesResponseSchema.parse((await s.get("/api/machines")).json);
    expect(body.verifiedCount).toBe(1);
    expect(body.machines.find((m) => m.role === "skill:video-cut")?.status).toBe("revoked");
    expect(body.machines.find((m) => m.role === "fleet-host")?.status).toBe("image-withdrawn");
  });

  it("reads a renewal as a new admission of the same machine", async () => {
    const s = await start();
    s.world.mirror.addEvent(
      registry,
      ABIS.EnclaveRegistry,
      "EnclaveAdmitted",
      { key: KEYS.gateway.address, roleId: keccak256(toBytes("inference")), imageId: IMAGE.inference, role: "inference", expiresAt: BigInt(NOW + 8 * 86400), route: 3, operator: KEYS.platform.address },
      ts(NOW - 10),
    );
    await s.indexer.refresh();
    const body = MachinesResponseSchema.parse((await s.get("/api/machines")).json);
    const gateway = body.machines.find((m) => m.account === ID.gateway)!;
    expect(gateway).toMatchObject({ admissions: 2, route: "C", admittedAt: "2026-12-05T08:21:20.000Z" });
    expect(body.routes).toEqual({ A: 2, C: 1 });
  });
});
