import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, parseOrigins } from "../src/config.ts";
import { DEMO_MARKER } from "../src/marker.ts";
import { startAttacker } from "../src/server.ts";
import type { RunningAttacker } from "../src/server.ts";

// These tests open a server on the loopback interface only: they work offline.
const running: RunningAttacker[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.close()));
});

async function start(options: Parameters<typeof startAttacker>[0] = {}) {
  const server = await startAttacker({ port: 0, ...options });
  running.push(server);
  return server;
}

const collect = (origin: string, values: string[], headers: Record<string, string> = {}) =>
  fetch(`${origin}/collect`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ values }),
  });

describe("the attacker over real HTTP", () => {
  it("keeps a marked value and serves it on the feed", async () => {
    const { origin } = await start();
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const res = await collect(origin, [`${DEMO_MARKER}0001`, "unmarked"]);
    expect(await res.json()).toEqual({ kept: 1 });
    const feed = (await (await fetch(`${origin}/feed`)).json()) as { entries: { value: string }[] };
    expect(feed.entries.map((entry) => entry.value)).toEqual([`${DEMO_MARKER}0001`]);
  });

  it("streams events and still closes with a stream open", async () => {
    const server = await start();
    const res = await fetch(`${server.origin}/feed`, { headers: { accept: "text/event-stream" } });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body?.getReader();
    const first = await reader?.read();
    expect(new TextDecoder().decode(first?.value)).toContain("event: snapshot");
    expect(server.openStreams()).toBe(1);
    await server.close();
    running.splice(running.indexOf(server), 1);
  });

  it("answers HEAD requests for the stream without holding a stream open", async () => {
    const server = await start({ maxStreams: 1 });
    for (let i = 0; i < 3; i += 1) {
      const head = await fetch(`${server.origin}/feed`, { method: "HEAD", headers: { accept: "text/event-stream" } });
      expect(head.status).toBe(200);
    }
    expect(server.openStreams()).toBe(0);
    expect(server.store.listenerCount).toBe(0);
    const res = await fetch(`${server.origin}/feed`, { headers: { accept: "text/event-stream" } });
    expect(res.status).toBe(200);
    await res.body?.cancel();
  });

  it("rate-limits per socket address, ignoring X-Forwarded-For unless told to trust it", async () => {
    const { origin } = await start({ collectPerMinute: 1 });
    expect((await collect(origin, [], { "x-forwarded-for": "192.0.2.1" })).status).toBe(200);
    expect((await collect(origin, [], { "x-forwarded-for": "198.51.100.1" })).status).toBe(429);
  });

  it("behind our proxy, rate-limits per forwarded address", async () => {
    const { origin } = await start({ collectPerMinute: 1, trustProxy: true });
    expect((await collect(origin, [], { "x-forwarded-for": "192.0.2.1" })).status).toBe(200);
    expect((await collect(origin, [], { "x-forwarded-for": "192.0.2.1" })).status).toBe(429);
    expect((await collect(origin, [], { "x-forwarded-for": "203.0.113.9, 198.51.100.1" })).status).toBe(200);
  });
});

describe("settings from the environment", () => {
  it("has safe defaults: loopback, port 8787, no CORS, no proxy trust, feed in memory only", () => {
    expect(loadConfig({})).toEqual({ host: "127.0.0.1", port: 8787, trustProxy: false, stateFile: null, siteOrigins: [] });
  });

  it("reads numbers and origins", () => {
    const config = loadConfig({
      ATTACKER_PORT: "9000",
      ATTACKER_SITE_ORIGINS: "https://site.example, http://localhost:5173",
      ATTACKER_MAX_ENTRIES: "20",
      ATTACKER_BODY_LIMIT_BYTES: "4096",
      ATTACKER_TRUST_PROXY: "1",
      ATTACKER_MAX_STREAMS_PER_CLIENT: "3",
    });
    expect(config).toMatchObject({
      port: 9000,
      siteOrigins: ["https://site.example", "http://localhost:5173"],
      maxEntries: 20,
      bodyLimitBytes: 4096,
      trustProxy: true,
      maxStreamsPerClient: 3,
    });
  });

  it("refuses numbers out of range", () => {
    expect(() => loadConfig({ ATTACKER_PORT: "70000" })).toThrow(RangeError);
    expect(() => loadConfig({ ATTACKER_MAX_ENTRIES: "0" })).toThrow(RangeError);
    expect(() => loadConfig({ ATTACKER_BODY_LIMIT_BYTES: "1.5" })).toThrow(RangeError);
  });

  it("accepts bare origins only", () => {
    expect(parseOrigins(" https://a.example ,https://b.example")).toEqual(["https://a.example", "https://b.example"]);
    for (const bad of ["https://a.example/", "https://a.example/path", "a.example", "ftp://a.example"]) {
      expect(() => parseOrigins(bad)).toThrow(TypeError);
    }
  });
});
