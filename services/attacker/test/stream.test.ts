import { describe, expect, it } from "vitest";
import { createAttackerApp } from "../src/app.ts";
import type { FeedBody } from "../src/app.ts";
import { DEMO_MARKER } from "../src/marker.ts";
import type { FeedEntry } from "../src/store.ts";
import { postCollect, sseReader, tick } from "./helpers.ts";

const STREAM = { headers: { accept: "text/event-stream" } };

describe("GET /feed as server-sent events (the live split screen)", () => {
  it("starts with a snapshot, then sends each new marked value", async () => {
    const { app, openStreams } = createAttackerApp();
    await postCollect(app, { values: [`${DEMO_MARKER}0001`] });

    const res = await app.request("/feed", STREAM);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const stream = sseReader(res);

    const snapshot = await stream.next();
    expect(snapshot.event).toBe("snapshot");
    expect(snapshot.retry).toBe("3000");
    const body = JSON.parse(snapshot.data ?? "") as FeedBody;
    expect(body.entries.map((entry) => entry.value)).toEqual([`${DEMO_MARKER}0001`]);
    expect(openStreams()).toBe(1);

    // An unmarked value sends nothing: the next event is the next marked value.
    await postCollect(app, { values: ["unmarked-value"] });
    await postCollect(app, { values: [`${DEMO_MARKER}0002`] });
    const entry = await stream.next();
    expect(entry.event).toBe("entry");
    expect(entry.id).toBe("2");
    expect((JSON.parse(entry.data ?? "") as FeedEntry).value).toBe(`${DEMO_MARKER}0002`);
    expect(stream.raw()).not.toContain("unmarked-value");

    await stream.close();
    await tick();
    expect(openStreams()).toBe(0);
  });

  it("starts the snapshot after `since`", async () => {
    const { app } = createAttackerApp();
    await postCollect(app, { values: [`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`] });
    const stream = sseReader(await app.request("/feed?since=1", STREAM));
    const body = JSON.parse((await stream.next()).data ?? "") as FeedBody;
    expect(body.entries.map((entry) => entry.seq)).toEqual([2]);
    await stream.close();
  });

  it("sends a heartbeat comment when idle", async () => {
    const { app } = createAttackerApp({ heartbeatMs: 20 });
    const stream = sseReader(await app.request("/feed", STREAM));
    await stream.next();
    const heartbeat = await stream.next();
    expect(heartbeat.comment).toBe(true);
    expect(heartbeat.event).toBeUndefined();
    await stream.close();
  });

  it("refuses a stream over the limit of open streams, and frees a slot on close", async () => {
    const { app, openStreams } = createAttackerApp({ maxStreams: 1 });
    const first = sseReader(await app.request("/feed", STREAM));
    await first.next();
    const second = await app.request("/feed", STREAM);
    expect(second.status).toBe(503);
    await first.close();
    await tick();
    expect(openStreams()).toBe(0);
    const third = await app.request("/feed", STREAM);
    expect(third.status).toBe(200);
    await third.body?.cancel();
  });

  it("caps the streams one client may hold open, so it cannot take every slot", async () => {
    const { app, openStreams } = createAttackerApp({
      maxStreamsPerClient: 2,
      clientKey: (c) => c.req.header("x-test-client") ?? "unknown",
    });
    const as = (client: string) => ({ headers: { accept: "text/event-stream", "x-test-client": client } });
    const first = sseReader(await app.request("/feed", as("hog")));
    const second = sseReader(await app.request("/feed", as("hog")));
    await first.next();
    await second.next();
    const third = await app.request("/feed", as("hog"));
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ error: "too many streams from this client" });
    expect(openStreams()).toBe(2);

    // Another viewer (our site's split screen) still gets a live stream.
    const site = sseReader(await app.request("/feed", as("site")));
    expect((await site.next()).event).toBe("snapshot");

    // When the client closes one of its streams, it may open another.
    await first.close();
    await tick();
    const again = await app.request("/feed", as("hog"));
    expect(again.status).toBe(200);
    await again.body?.cancel();
    await second.close();
    await site.close();
    await tick();
    expect(openStreams()).toBe(0);
  });

  it("answers HEAD with headers only, without taking a stream slot", async () => {
    const { app, store, openStreams } = createAttackerApp({ maxStreams: 1 });
    for (let i = 0; i < 3; i += 1) {
      const head = await app.request("/feed", { method: "HEAD", headers: { accept: "text/event-stream" } });
      expect(head.status).toBe(200);
      expect(head.body).toBeNull();
    }
    await tick();
    expect(openStreams()).toBe(0);
    expect(store.listenerCount).toBe(0);
    // The only slot is still free for a real listener.
    const stream = sseReader(await app.request("/feed", STREAM));
    expect((await stream.next()).event).toBe("snapshot");
    await stream.close();
  });

  it("lets our site open the stream from a browser", async () => {
    const site = "https://site.example";
    const { app } = createAttackerApp({ siteOrigins: [site] });
    const res = await app.request("/feed", { headers: { accept: "text/event-stream", origin: site } });
    expect(res.headers.get("access-control-allow-origin")).toBe(site);
    await res.body?.cancel();
  });
});
