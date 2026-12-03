import { describe, expect, it } from "vitest";
import { createMirrorNodeClient } from "@am/sdk";
import { createApp } from "../src/app.ts";
import { Indexer } from "../src/indexer.ts";
import { ApiErrorSchema, HealthSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { NOW, buildWorld } from "./world.ts";

const DATA_ROUTES = [
  "/api/machines",
  "/api/skills",
  "/api/skills/video-cut",
  "/api/skills/video-cut/manifest",
  "/api/ledger",
  "/api/revenue",
  "/api/fleet?owner=0.0.7019100",
  "/api/agents/dca-1?owner=0.0.7019100",
  "/api/templates",
  "/api/owners",
];

describe("before anything is deployed", () => {
  it("answers every data route with an explicit not-deployed state, never a crash", async () => {
    const s = await start({ deployments: "absent" });
    for (const path of DATA_ROUTES) {
      const r = await s.get(path);
      expect(r.status, path).toBe(503);
      const body = ApiErrorSchema.parse(r.json);
      expect(body.error).toBe("not-deployed");
      expect(body.missing).toEqual(["deployments/hedera-testnet.json"]);
      expect(body.message).toMatch(/^Not deployed yet/);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    // The mirror node is not even asked.
    expect(s.world.mirror.requests).toEqual([]);
  });

  it("says so in /api/health, with 200", async () => {
    const s = await start({ deployments: "absent" });
    const r = await s.get("/api/health");
    expect(r.status).toBe(200);
    const health = HealthSchema.parse(r.json);
    expect(health.status).toBe("not-deployed");
    expect(health.deployment.file).toBe("absent");
    expect(Object.values(health.components)).toEqual(["not-deployed", "not-deployed", "not-deployed", "not-deployed"]);
  });

  it("names what is missing when only part is deployed", async () => {
    const s = await start({ deployments: "registry-only" });
    expect((await s.get("/api/machines")).status).toBe(200);
    expect((await s.get("/api/revenue")).status).toBe(200);
    for (const path of ["/api/fleet?owner=0.0.7019100", "/api/templates", "/api/owners"]) {
      const r = await s.get(path);
      expect(r.status, path).toBe(503);
      expect(ApiErrorSchema.parse(r.json)).toMatchObject({ error: "not-deployed", missing: ["AgentVaultFactory"] });
    }
    const skills = await s.get("/api/skills");
    expect(ApiErrorSchema.parse(skills.json)).toMatchObject({ error: "not-deployed", missing: ["SkillRegistry"] });
    const health = HealthSchema.parse((await s.get("/api/health")).json);
    expect(health.components).toEqual({ machines: "ok", skills: "not-deployed", ledger: "ok", fleet: "not-deployed" });
  });

  it("refuses a broken deployments file explicitly", async () => {
    const s = await start({ deployments: "invalid" });
    const r = await s.get("/api/machines");
    expect(r.status).toBe(503);
    expect(ApiErrorSchema.parse(r.json).error).toBe("deployment-invalid");
    expect(HealthSchema.parse((await s.get("/api/health")).json).status).toBe("deployment-invalid");
  });

  it("answers warming-up before its first read", async () => {
    const world = await buildWorld();
    const indexer = new Indexer({ config: world.config, mirror: createMirrorNodeClient({ baseUrl: world.config.mirrorNodeUrl, fetch: world.mirror.fetch }), now: () => NOW * 1000 });
    const app = createApp(indexer);
    const r = await app.request("http://api.test/api/fleet?owner=0.0.7019100");
    expect(r.status).toBe(503);
    expect(ApiErrorSchema.parse(await r.json()).error).toBe("warming-up");
    expect(r.headers.get("retry-after")).toBe("5");
    expect(HealthSchema.parse(await (await app.request("http://api.test/api/health")).json()).status).toBe("warming-up");
  });

  it("picks up the deployments file when it appears, without a restart", async () => {
    const s = await start({ deployments: "absent" });
    expect((await s.get("/api/machines")).status).toBe(503);
    const full = await buildWorld();
    const { copyFile } = await import("node:fs/promises");
    await copyFile(full.deploymentsFile, s.world.deploymentsFile);
    await s.indexer.refresh();
    expect((await s.get("/api/machines")).status).toBe(200);
  });
});
