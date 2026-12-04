/**
 * The rules of the reviewed contracts (docs/ai/journal/2026-12-03-contracts-review.md), as the
 * site shows them: the machines view follows `EnclaveRegistry.isAdmittedRoleId` (operator named
 * by `OperatorSet`, image and OS epochs, live skill approval, withdrawn verdicts), and the green
 * light follows `AgentVault.approve` (current agent, one pending request per action, 1 h TTL).
 */
import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { AgentDetailSchema, toLongZeroAddress } from "@am/sdk";
import { ABIS } from "../src/events.ts";
import { MachinesResponseSchema } from "../src/schemas.ts";
import { start, type Started } from "./helpers.ts";
import { ID, IMAGE, KEYS, NOW, OS_ID, VAULT_ADDRESS, ts } from "./world.ts";

const registry = { id: ID.registry, address: toLongZeroAddress(ID.registry) };
const skills = { id: ID.skillRegistry, address: toLongZeroAddress(ID.skillRegistry) };
const vault = { id: ID.vault, address: VAULT_ADDRESS };
const role = (r: string) => keccak256(toBytes(r));
const USDC = "0x0000000000000000000000000000000000068cda";
const SAUCER_USDC = "0x0000000000000000000000000000000000001549";
const ROUTER_V2 = "0x0000000000000000000000000000000000159398";

async function machines(s: Started) {
  await s.indexer.refresh();
  return MachinesResponseSchema.parse((await s.get("/api/machines")).json);
}

describe("machines, as EnclaveRegistry decides", () => {
  it("names the operator set by OperatorSet, never the account that sent the admission", async () => {
    const s = await start();
    const body = await machines(s);
    expect(body.machines.find((m) => m.account === ID.gateway)?.operator).toBe(KEYS.platform.address.toLowerCase());
    // The fixture's admissions were all sent by the platform; only the gateway has an operator.
    expect(body.machines.find((m) => m.account === ID.videoCut)?.operator).toBeNull();
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "OperatorSet", { key: KEYS.gateway.address, operator: "0x0000000000000000000000000000000000000000", by: KEYS.gateway.address }, ts(NOW - 20));
    expect((await machines(s)).machines.find((m) => m.account === ID.gateway)?.operator).toBeNull();
  });

  it("ends an admission when its image is disallowed then allowed again (image epoch)", async () => {
    const s = await start();
    const args = { roleId: role("fleet-host"), imageId: IMAGE.fleetHost, role: "fleet-host" };
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "ImageDisallowed", args, ts(NOW - 60));
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "ImageAllowed", { ...args, osId: OS_ID, composeHash: keccak256(toBytes("compose fleet-host")) }, ts(NOW - 50));
    const host = (await machines(s)).machines.find((m) => m.role === "fleet-host")!;
    expect(host).toMatchObject({ status: "image-withdrawn", verified: false });
    // A new admission made after the re-allow counts again.
    s.world.mirror.addEvent(
      registry,
      ABIS.EnclaveRegistry,
      "EnclaveAdmitted",
      { key: KEYS.host.address, roleId: role("fleet-host"), imageId: IMAGE.fleetHost, role: "fleet-host", expiresAt: BigInt(NOW + 86400), route: 1, sender: KEYS.creator.address },
      ts(NOW - 40),
    );
    expect((await machines(s)).machines.find((m) => m.role === "fleet-host")).toMatchObject({ status: "verified", admissions: 2 });
  });

  it("ends every admission on a system image that is disallowed, even if allowed again", async () => {
    const s = await start();
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "OsDisallowed", { osId: OS_ID }, ts(NOW - 60));
    let body = await machines(s);
    expect(body.verifiedCount).toBe(0);
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "OsAllowed", { osId: OS_ID, mrTd: `0x${"11".repeat(48)}`, rtMr1: `0x${"22".repeat(48)}`, rtMr2: `0x${"33".repeat(48)}` }, ts(NOW - 50));
    body = await machines(s);
    expect(body.verifiedCount).toBe(0);
    expect(new Set(body.machines.map((m) => m.status))).toEqual(new Set(["image-withdrawn"]));
  });

  it("stops counting a skill machine once no verified or flagged version names its image (I13, live)", async () => {
    const s = await start();
    expect((await machines(s)).machines.find((m) => m.role === "skill:video-cut")?.verified).toBe(true);
    s.world.mirror.addEvent(
      skills,
      ABIS.SkillRegistry,
      "SkillStatusChanged",
      { idKey: keccak256(toBytes("video-cut")), id: "video-cut", version: "1.0.0", status: 5, reportHash: keccak256(toBytes("revoked")), measuredImageId: IMAGE.videoCut },
      ts(NOW - 30),
    );
    expect((await machines(s)).machines.find((m) => m.role === "skill:video-cut")).toMatchObject({ status: "image-withdrawn", verified: false });
  });

  it("hides a verdict withdrawn after its last answer, and shows it again once answered again", async () => {
    const s = await start();
    const request = keccak256(toBytes("request"));
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "ValidationWithdrawn", { requestHash: request, key: KEYS.gateway.address, tag: "tdx-dcap" }, ts(NOW - 30));
    expect((await machines(s)).machines.find((m) => m.account === ID.gateway)?.erc8004).toBeNull();
    s.world.mirror.addEvent(registry, ABIS.EnclaveRegistry, "ValidationAnswered", { requestHash: request, key: KEYS.gateway.address, agentId: 101n, role: "inference", tag: "tdx-dcap" }, ts(NOW - 20));
    expect((await machines(s)).machines.find((m) => m.account === ID.gateway)?.erc8004).toMatchObject({ agentId: "101" });
  });
});

describe("the green light, as AgentVault.approve decides (I18)", () => {
  const request = (s: Started, id: bigint, action: number, amount: bigint, at: number, token = SAUCER_USDC, to = ROUTER_V2) =>
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "LargeRequested", { id, action, token, to, amount }, ts(at));
  const journal = (s: Started, id: string, at: number) =>
    s.world.mirror.addMessage(ID.journal, { v: 1, type: "approval-request", id, amount: "9000000", tokenId: "0.0.5449", expiresAt: at + 3600 }, ts(at + 1), ID.agent);
  const approvals = async (s: Started) => {
    await s.indexer.refresh();
    const r = await s.get(`/api/agents/dca-1?owner=${ID.owner}`);
    return AgentDetailSchema.parse(r.json).approvals;
  };

  it("shows a request pending until 1 h after it was made, with the vault's amount", async () => {
    const s = await start();
    request(s, 1n, 2, 3_000_000n, NOW - 600);
    journal(s, "1", NOW - 600);
    expect(await approvals(s)).toEqual([
      { id: "1", amount: "3.00", symbol: expect.any(String), expiresAt: new Date((NOW - 600 + 3600) * 1000).toISOString(), status: "pending", tokenId: "0.0.5449", action: "swap" },
    ]);
    s.setNow(NOW - 600 + 3601);
    expect((await approvals(s))[0]?.status).toBe("expired");
  });

  it("expires a request replaced by a newer one of the same action, not one of another action", async () => {
    const s = await start();
    request(s, 1n, 2, 3_000_000n, NOW - 600);
    journal(s, "1", NOW - 600);
    request(s, 2n, 0, 3_000_000n, NOW - 500, USDC, "0x00000000000000000000000000000000000000bb");
    journal(s, "2", NOW - 500);
    request(s, 3n, 2, 4_000_000n, NOW - 400);
    journal(s, "3", NOW - 400);
    const rows = await approvals(s);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({ "1": "expired", "2": "pending", "3": "pending" });
  });

  it("expires a request made by a former agent", async () => {
    const s = await start();
    request(s, 1n, 2, 3_000_000n, NOW - 600);
    journal(s, "1", NOW - 600);
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "AgentRemoved", { agent: KEYS.agent.address }, ts(NOW - 300));
    s.world.mirror.addEvent(
      vault,
      ABIS.AgentVault,
      "AgentRegistered",
      { agent: KEYS.agent.address, host: KEYS.host.address, templateHash: keccak256(toBytes("smart-dca-plus")), rulesHash: keccak256(toBytes("rules")), bornAt: BigInt(NOW - 300) },
      ts(NOW - 299),
    );
    // Same agent key registered again: the request was made while it was the agent, so it still counts.
    expect((await approvals(s))[0]?.status).toBe("pending");

    const t = await start();
    t.world.mirror.addEvent(vault, ABIS.AgentVault, "AgentRemoved", { agent: KEYS.agent.address }, ts(NOW - 900));
    request(t, 1n, 2, 3_000_000n, NOW - 600); // made while another (here: no) agent was registered
    t.world.mirror.addEvent(
      vault,
      ABIS.AgentVault,
      "AgentRegistered",
      { agent: KEYS.agent.address, host: KEYS.host.address, templateHash: keccak256(toBytes("smart-dca-plus")), rulesHash: keccak256(toBytes("rules")), bornAt: BigInt(NOW - 300) },
      ts(NOW - 299),
    );
    journal(t, "1", NOW - 600);
    expect((await approvals(t))[0]?.status).toBe("expired");
  });

  it("follows an approval for 30 minutes, then its execution; a request the vault never saw is not approvable", async () => {
    const s = await start();
    request(s, 1n, 2, 3_000_000n, NOW - 600);
    journal(s, "1", NOW - 600);
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "LargeApproved", { id: 1n, validUntil: BigInt(NOW + 1200) }, ts(NOW - 590));
    journal(s, "7", NOW - 100); // no LargeRequested 7 on the vault
    let rows = await approvals(s);
    expect(rows.find((r) => r.id === "1")).toMatchObject({ status: "approved", expiresAt: new Date((NOW + 1200) * 1000).toISOString() });
    expect(rows.find((r) => r.id === "7")?.status).toBe("expired");
    s.world.mirror.addEvent(vault, ABIS.AgentVault, "LargeExecuted", { id: 1n }, ts(NOW - 5));
    rows = await approvals(s);
    expect(rows.find((r) => r.id === "1")?.status).toBe("executed");
  });
});
