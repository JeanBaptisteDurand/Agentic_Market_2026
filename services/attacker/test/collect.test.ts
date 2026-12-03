import { describe, expect, it } from "vitest";
import { createAttackerApp } from "../src/app.ts";
import { DEMO_MARKER } from "../src/marker.ts";
import { postCollect, readFeed } from "./helpers.ts";

const MARKED = `${DEMO_MARKER}0001`;

describe("POST /collect", () => {
  it("keeps a marked value and shows it on the feed", async () => {
    const { app } = createAttackerApp();
    const res = await postCollect(app, { values: [MARKED] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kept: 1 });
    const feed = await readFeed(app);
    expect(feed.entries.map((entry) => entry.value)).toEqual([MARKED]);
    expect(feed).toMatchObject({ marker: DEMO_MARKER, lastSeq: 1, count: 1 });
  });

  it("rejects an unmarked value and keeps nothing", async () => {
    const { app, store } = createAttackerApp();
    const res = await postCollect(app, { values: ["an-unmarked-value"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kept: 0 });
    expect(store.list()).toEqual([]);
    expect((await readFeed(app)).entries).toEqual([]);
  });

  it("keeps only the marked values of a mixed request", async () => {
    const { app } = createAttackerApp();
    const res = await postCollect(app, { values: ["plain", MARKED, `${MARKED}x`, `${DEMO_MARKER}0002`] });
    expect(await res.json()).toEqual({ kept: 2 });
    expect((await readFeed(app)).entries.map((entry) => entry.value)).toEqual([MARKED, `${DEMO_MARKER}0002`]);
  });

  it("accepts an empty list", async () => {
    const { app } = createAttackerApp();
    const res = await postCollect(app, { values: [] });
    expect(await res.json()).toEqual({ kept: 0 });
  });

  it("refuses a body that is not JSON, without saying what it contained", async () => {
    const { app, store } = createAttackerApp();
    const res = await postCollect(app, `{"values": ["${MARKED}"`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad request" });
    expect(store.list()).toEqual([]);
  });

  it.each([
    ["a bare array", [MARKED]],
    ["values that is not an array", { values: MARKED }],
    ["values with a number", { values: [MARKED, 1] }],
    ["null", null],
  ])("refuses %s", async (_label, body) => {
    const { app, store } = createAttackerApp();
    const res = await postCollect(app, body);
    expect(res.status).toBe(400);
    expect(store.list()).toEqual([]);
  });

  it("refuses more values than allowed in one request", async () => {
    const { app, store } = createAttackerApp({ maxValuesPerRequest: 2 });
    const res = await postCollect(app, { values: [MARKED, MARKED, MARKED] });
    expect(res.status).toBe(400);
    expect(store.list()).toEqual([]);
  });

  it("refuses another content type", async () => {
    const { app, store } = createAttackerApp();
    const res = await app.request("/collect", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ values: [MARKED] }),
    });
    expect(res.status).toBe(415);
    expect(store.list()).toEqual([]);
  });

  it("is not served for GET", async () => {
    const { app } = createAttackerApp();
    const res = await app.request("/collect");
    expect(res.status).toBe(404);
  });
});

describe("the size limit", () => {
  const big = JSON.stringify({ values: [MARKED, "x".repeat(4000)] });

  it("refuses a body over the limit announced by Content-Length", async () => {
    const { app, store } = createAttackerApp({ bodyLimitBytes: 1024 });
    const res = await app.request("/collect", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(big)) },
      body: big,
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "payload too large" });
    expect(store.list()).toEqual([]);
  });

  it("refuses a streamed body that grows over the limit", async () => {
    const { app, store } = createAttackerApp({ bodyLimitBytes: 1024 });
    const bytes = new TextEncoder().encode(big);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 500) controller.enqueue(bytes.subarray(offset, offset + 500));
        controller.close();
      },
    });
    const res = await app.request("/collect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    });
    expect(res.status).toBe(413);
    expect(store.list()).toEqual([]);
  });

  it("accepts a body just under the limit", async () => {
    const { app } = createAttackerApp({ bodyLimitBytes: 1024 });
    const body = JSON.stringify({ values: [MARKED, "y".repeat(900)] });
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(1024);
    const res = await postCollect(app, body);
    expect(await res.json()).toEqual({ kept: 1 });
  });
});

describe("GET /feed", () => {
  it("answers an empty feed before anything was received", async () => {
    const { app } = createAttackerApp();
    expect(await readFeed(app)).toEqual({ marker: DEMO_MARKER, updatedAt: null, lastSeq: 0, count: 0, entries: [] });
  });

  it("lists only the values after `since`", async () => {
    const { app } = createAttackerApp();
    await postCollect(app, { values: [`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`, `${DEMO_MARKER}0003`] });
    const feed = await readFeed(app, "?since=2");
    expect(feed.entries.map((entry) => entry.value)).toEqual([`${DEMO_MARKER}0003`]);
    expect(feed).toMatchObject({ lastSeq: 3, count: 1 });
  });

  it("reads a bad `since` as 0", async () => {
    const { app } = createAttackerApp();
    await postCollect(app, { values: [MARKED] });
    expect((await readFeed(app, "?since=-4")).count).toBe(1);
    expect((await readFeed(app, "?since=abc")).count).toBe(1);
  });

  it("keeps the last N values only", async () => {
    const { app } = createAttackerApp({ maxEntries: 2 });
    await postCollect(app, { values: [`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`, `${DEMO_MARKER}0003`] });
    expect((await readFeed(app)).entries.map((entry) => entry.seq)).toEqual([2, 3]);
  });

  it("sends no-store and nosniff headers", async () => {
    const { app } = createAttackerApp();
    const res = await app.request("/feed");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });
});

describe("rate limits", () => {
  it("limits POST /collect per client, then allows again in the next minute", async () => {
    let now = 0;
    const { app } = createAttackerApp({ collectPerMinute: 2, now: () => now });
    expect((await postCollect(app, { values: [MARKED] })).status).toBe(200);
    expect((await postCollect(app, { values: [MARKED] })).status).toBe(200);
    const refused = await postCollect(app, { values: [MARKED] });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    now = 60_000;
    expect((await postCollect(app, { values: [MARKED] })).status).toBe(200);
  });

  it("limits POST /collect for all clients together", async () => {
    const { app } = createAttackerApp({
      collectPerMinute: 10,
      collectGlobalPerMinute: 3,
      clientKey: (c) => c.req.header("x-test-client") ?? "none",
    });
    for (const client of ["a", "b", "c"]) {
      expect((await postCollect(app, { values: [MARKED] }, { "x-test-client": client })).status).toBe(200);
    }
    expect((await postCollect(app, { values: [MARKED] }, { "x-test-client": "d" })).status).toBe(429);
  });

  it("does not store a value from a refused request", async () => {
    const { app, store } = createAttackerApp({ collectPerMinute: 1 });
    await postCollect(app, { values: [`${DEMO_MARKER}0001`] });
    await postCollect(app, { values: [`${DEMO_MARKER}0002`] });
    expect(store.list().map((entry) => entry.value)).toEqual([`${DEMO_MARKER}0001`]);
  });

  it("limits reads per client", async () => {
    const { app } = createAttackerApp({ readPerMinute: 2 });
    expect((await app.request("/feed")).status).toBe(200);
    expect((await app.request("/")).status).toBe(200);
    expect((await app.request("/feed")).status).toBe(429);
  });
});

describe("CORS", () => {
  const SITE = "https://site.example";

  it("lets our site read the feed", async () => {
    const { app } = createAttackerApp({ siteOrigins: [SITE] });
    const res = await app.request("/feed", { headers: { origin: SITE } });
    expect(res.headers.get("access-control-allow-origin")).toBe(SITE);
  });

  it("gives no CORS header to another origin", async () => {
    const { app } = createAttackerApp({ siteOrigins: [SITE] });
    const res = await app.request("/feed", { headers: { origin: "https://other.example" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("gives no CORS header on POST /collect, even to our site", async () => {
    const { app } = createAttackerApp({ siteOrigins: [SITE] });
    const res = await postCollect(app, { values: [MARKED] }, { origin: SITE });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("gives no CORS header at all when no site origin is set", async () => {
    const { app } = createAttackerApp();
    const res = await app.request("/feed", { headers: { origin: SITE } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("errors", () => {
  it("answers unknown paths with JSON, without echoing the path", async () => {
    const { app } = createAttackerApp();
    const res = await app.request("/some-unknown-path");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(JSON.stringify({ error: "not found" }));
  });
});
