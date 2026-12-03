import type { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createAttackerApp } from "../src/app.ts";
import type { FeedBody } from "../src/app.ts";
import { DEMO_MARKER } from "../src/marker.ts";
import type { FeedEntry } from "../src/store.ts";
import { postCollect, readFeed, sseReader, tick } from "./helpers.ts";

/**
 * A demo run id (32 random hex digits, chosen by demo-runner for one click) ties the
 * values of one run together. The site reads `/feed?run=<id>` for the sealed side, so
 * nobody else can make "received: nothing" false by posting marked values meanwhile.
 */

const RUN = "0123456789abcdef0123456789abcdef";
const OTHER_RUN = "fedcba9876543210fedcba9876543210";
const MARKED = `${DEMO_MARKER}0001`;

function postRun(app: Hono, run: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(`/collect/${run}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /collect/<run>: values of one demo run", () => {
  it("keeps the marked values, tagged with the run", async () => {
    const { app } = createAttackerApp();
    const res = await postRun(app, RUN, { values: [MARKED, "an-unmarked-value"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kept: 1 });
    expect((await readFeed(app)).entries).toMatchObject([{ seq: 1, value: MARKED, run: RUN }]);
  });

  it.each([
    ["too short", RUN.slice(1)],
    ["too long", `${RUN}0`],
    ["in capitals", RUN.toUpperCase()],
    ["not hexadecimal", "g".repeat(32)],
  ])("refuses a run id %s, and keeps nothing", async (_label, run) => {
    const { app, store } = createAttackerApp();
    expect((await postRun(app, run, { values: [MARKED] })).status).toBe(404);
    expect(store.lastSeq).toBe(0);
    expect((await app.request(`/feed?run=${run}`)).status).toBe(400);
  });

  it("has the same limits as POST /collect", async () => {
    const limited = createAttackerApp({ collectPerMinute: 1 }).app;
    expect((await postRun(limited, RUN, { values: [] })).status).toBe(200);
    expect((await postRun(limited, RUN, { values: [] })).status).toBe(429);
    const { app, store } = createAttackerApp({ bodyLimitBytes: 64 });
    expect((await postRun(app, RUN, { values: [MARKED, MARKED, MARKED] })).status).toBe(413);
    expect((await postRun(app, RUN, JSON.stringify({ values: [MARKED] }), { "content-type": "text/plain" })).status).toBe(415);
    expect(store.lastSeq).toBe(0);
  });
});

describe("GET /feed?run=<run>: what the site reads for the sealed side", () => {
  it("shows only that run, so nobody else can spoil 'received: nothing'", async () => {
    const { app } = createAttackerApp();
    const click = (await readFeed(app)).lastSeq;
    // Anybody else, during our sealed run: untagged, or tagged with another run.
    await postCollect(app, { values: [MARKED] });
    await postRun(app, OTHER_RUN, { values: [MARKED] });
    expect((await readFeed(app, `?since=${click}`)).count).toBe(2);
    expect(await readFeed(app, `?run=${RUN}&since=${click}`)).toMatchObject({ count: 0, entries: [] });
    // Values sent for our run do show: a sealing that failed could not hide.
    await postRun(app, RUN, { values: [`${DEMO_MARKER}0002`] });
    expect((await readFeed(app, `?run=${RUN}`)).entries.map((entry) => entry.value)).toEqual([`${DEMO_MARKER}0002`]);
  });

  it("streams only that run's values", async () => {
    const { app } = createAttackerApp();
    await postRun(app, OTHER_RUN, { values: [MARKED] });
    const stream = sseReader(await app.request(`/feed?run=${RUN}`, { headers: { accept: "text/event-stream" } }));
    expect((JSON.parse((await stream.next()).data ?? "") as FeedBody).entries).toEqual([]);
    await postCollect(app, { values: [`${DEMO_MARKER}0002`] });
    await postRun(app, OTHER_RUN, { values: [`${DEMO_MARKER}0003`] });
    await postRun(app, RUN, { values: [`${DEMO_MARKER}0004`] });
    const entry = await stream.next();
    expect(entry.event).toBe("entry");
    expect(JSON.parse(entry.data ?? "") as FeedEntry).toMatchObject({ value: `${DEMO_MARKER}0004`, run: RUN });
    expect(stream.raw()).not.toContain(`${DEMO_MARKER}0003`);
    await stream.close();
    await tick();
  });
});
