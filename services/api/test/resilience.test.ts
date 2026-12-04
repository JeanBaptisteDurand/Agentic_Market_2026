import { describe, expect, it } from "vitest";
import { FleetResponseSchema, createMirrorNodeClient, templateHash, toLongZeroAddress } from "@am/sdk";
import { createApp } from "../src/app.ts";
import { ABIS } from "../src/events.ts";
import { Indexer, VAULTS_ACTIVE_MAX, VAULTS_IDLE_PER_REFRESH } from "../src/indexer.ts";
import { ApiErrorSchema, HealthSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { ID, KEYS, NOW, RULES_HASH, VAULT_ADDRESS, buildWorld, ts } from "./world.ts";

describe("when the mirror node fails", () => {
  it("keeps serving the last good snapshot and says so in /api/health", async () => {
    const s = await start();
    const before = (await s.get(`/api/fleet?owner=${ID.owner}`)).json;
    s.world.mirror.failWith = 503;
    s.setNow(NOW + 8);
    await s.indexer.refresh();
    const after = await s.get(`/api/fleet?owner=${ID.owner}`);
    expect(after.status).toBe(200);
    expect(after.json).toEqual(before); // its updatedAt ages: the panel shows "updated 8 s ago"
    const health = HealthSchema.parse((await s.get("/api/health")).json);
    expect(health.status).toBe("degraded");
    expect(health.lastRefresh?.ok).toBe(false);
    expect(health.lastRefresh?.error).toMatch(/^the mirror node could not be read/);
    expect(health.lastRefresh?.error).not.toContain("https://");
    s.world.mirror.failWith = null;
    await s.indexer.refresh();
    expect(HealthSchema.parse((await s.get("/api/health")).json).status).toBe("ok");
  });

  it("answers unavailable when the very first read fails", async () => {
    const world = await buildWorld();
    world.mirror.failWith = 429;
    const indexer = new Indexer({ config: world.config, mirror: createMirrorNodeClient({ baseUrl: world.config.mirrorNodeUrl, fetch: world.mirror.fetch }), now: () => NOW * 1000 });
    await indexer.refresh();
    const r = await createApp(indexer).request("http://api.test/api/machines");
    expect(r.status).toBe(503);
    expect(ApiErrorSchema.parse(await r.json()).error).toBe("unavailable");
  });

  it("refreshes one at a time", async () => {
    const s = await start();
    const count = s.world.mirror.requests.length;
    await Promise.all([s.indexer.refresh(), s.indexer.refresh(), s.indexer.refresh()]);
    const perRefresh = s.world.mirror.requests.length - count;
    await s.indexer.refresh();
    expect(s.world.mirror.requests.length - count - perRefresh).toBeLessThanOrEqual(perRefresh);
  });
});

describe("vaults anyone can create", () => {
  const spam = (n: number) => `0x${(0xabc000 + n).toString(16).padStart(40, "0")}`;

  it("reads a bounded number of empty vaults per refresh, in rotation, and always the vaults with an agent", async () => {
    const s = await start();
    const factory = { id: ID.factory, address: toLongZeroAddress(ID.factory) };
    for (let i = 0; i < 40; i++) {
      s.world.mirror.addEvent(factory, ABIS.AgentVaultFactory, "VaultCreated", { owner: spam(1000 + i), vault: spam(i), rulesHash: RULES_HASH }, ts(NOW - 3000 + i));
    }
    const read = new Set<string>();
    for (let round = 0; round < 5; round++) {
      const before = s.world.mirror.requests.length;
      await s.indexer.refresh();
      const logs = s.world.mirror.requests.slice(before).filter((p) => /^\/api\/v1\/contracts\/0x[0-9a-f]{40}\/results\/logs/.test(p));
      const spamRead = logs.filter((p) => !p.includes(VAULT_ADDRESS)).map((p) => p.split("/")[4]!);
      expect(spamRead.length).toBeLessThanOrEqual(VAULTS_IDLE_PER_REFRESH);
      spamRead.forEach((a) => read.add(a));
      // The vault with an agent is read every time, and its agent is still served.
      expect(logs.some((p) => p.includes(VAULT_ADDRESS))).toBe(true);
      expect(FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents.map((a) => a.name)).toEqual(["dca-1"]);
    }
    // In rotation: after 5 refreshes, every one of the 40 empty vaults was read once.
    expect(read.size).toBe(40);
  });

  it("always reads the demo and team owners' vaults, however many vaults with an agent others register (docs/load.md)", async () => {
    const s = await start();
    const factory = { id: ID.factory, address: toLongZeroAddress(ID.factory) };
    // more vaults with an agent than a refresh reads (the cap and three idle batches more), all newer than the demo agent's, of other owners
    for (let i = 0; i < VAULTS_ACTIVE_MAX + 3 * VAULTS_IDLE_PER_REFRESH; i++) {
      const vault = { id: `0.0.${7_600_000 + i}`, address: spam(i) };
      s.world.mirror.addContract(vault.id, vault.address);
      s.world.mirror.addEvent(factory, ABIS.AgentVaultFactory, "VaultCreated", { owner: spam(1000 + i), vault: vault.address, rulesHash: RULES_HASH }, ts(NOW - 3000 + i));
      s.world.mirror.addEvent(vault, ABIS.AgentVault, "AgentRegistered", { agent: spam(2000 + i), host: KEYS.host.address, templateHash: templateHash("smart-dca-plus"), rulesHash: RULES_HASH, bornAt: BigInt(NOW - 3000 + i) }, ts(NOW - 2900 + i));
    }
    // every refresh, once those vaults are known to have an agent, still serves the demo fleet
    for (let round = 0; round < 20; round++) {
      s.setNow(NOW + 8 * (round + 1));
      await s.indexer.refresh();
      expect((await s.get(`/api/agents/dca-1?owner=${ID.owner}`)).status).toBe(200);
      expect(FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json).agents.map((a) => a.name)).toEqual(["dca-1"]);
    }
  });

  it("keeps an agent's last read when only its vault fails, and goes on with the rest", async () => {
    const s = await start();
    const before = (await s.get(`/api/fleet?owner=${ID.owner}`)).json;
    s.world.mirror.failWhen = (p) => p.includes(`/contracts/${VAULT_ADDRESS}/`);
    s.setNow(NOW + 8);
    await s.indexer.refresh();
    expect(s.indexer.lastRefresh?.ok).toBe(true);
    const after = FleetResponseSchema.parse((await s.get(`/api/fleet?owner=${ID.owner}`)).json);
    expect(after.agents.map((a) => a.name)).toEqual(["dca-1"]);
    expect(after.updatedAt).not.toBe((before as { updatedAt: string }).updatedAt);
    expect(s.indexer.snapshot?.issues.some((i) => i.includes("its last read is shown"))).toBe(true);
  });
});
