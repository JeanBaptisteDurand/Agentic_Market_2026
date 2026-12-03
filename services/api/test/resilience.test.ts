import { describe, expect, it } from "vitest";
import { createMirrorNodeClient } from "@am/sdk";
import { createApp } from "../src/app.ts";
import { Indexer } from "../src/indexer.ts";
import { ApiErrorSchema, HealthSchema } from "../src/schemas.ts";
import { start } from "./helpers.ts";
import { ID, NOW, buildWorld } from "./world.ts";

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
