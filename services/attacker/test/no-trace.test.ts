import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAttackerApp } from "../src/app.ts";
import { DEMO_MARKER } from "../src/marker.ts";
import { postCollect, readFeed, sseReader } from "./helpers.ts";

/**
 * Spec S5 § 9 and S4 § 3: "a real secret sent to the attacker appears nowhere
 * (neither page nor log)". The secret is random for each run, so no file holds it.
 */
describe("an unmarked secret sent to the attacker", () => {
  const id = randomUUID();
  const secret = `REAL-SECRET-SHOULD-VANISH-${id}`;
  // A JSON parse error quotes about 10 characters of the body ("REAL-SECRE"):
  // looking for fragments catches a partial leak too.
  const fragments = [secret, "REAL-SECRE", "SHOULD-VANISH", id.slice(0, 8), id.slice(-8)];
  const expectNoTrace = (text: string) => {
    for (const fragment of fragments) expect(text).not.toContain(fragment);
  };
  const output: string[] = [];

  beforeEach(() => {
    output.length = 0;
    const record = (...args: unknown[]) => {
      output.push(args.map((arg) => (arg instanceof Error ? `${arg.message} ${String(arg.cause)}` : String(arg))).join(" "));
    };
    for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
      vi.spyOn(console, method).mockImplementation(record);
    }
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      record(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      record(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is never stored, shown, echoed or logged, whatever the request looks like", async () => {
    const { app, store } = createAttackerApp({ bodyLimitBytes: 1024 });
    const marked = `${DEMO_MARKER}0001`;
    const oversize = JSON.stringify({ values: [secret, "z".repeat(2000)] });

    const responses: Response[] = await Promise.all([
      // a plain value, alone and next to a marked one
      postCollect(app, { values: [secret] }),
      postCollect(app, { values: [secret, marked] }),
      // the secret glued to the marker, before or after
      postCollect(app, { values: [`${marked}${secret}`, `${secret}${marked}`, `${DEMO_MARKER}${secret}`] }),
      // broken JSON: a parse error message would quote it
      postCollect(app, `{"values": ["${secret}"`),
      postCollect(app, `{"values": [${secret}]}`),
      postCollect(app, secret),
      // wrong shapes
      postCollect(app, { values: secret }),
      postCollect(app, { secret }),
      // wrong content type
      app.request("/collect", { method: "POST", headers: { "content-type": "text/plain" }, body: secret }),
      // too large, announced or streamed
      app.request("/collect", {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(oversize)) },
        body: oversize,
      }),
      app.request("/collect", { method: "POST", headers: { "content-type": "application/json" }, body: oversize }),
      // in a header, in a query, in a path
      postCollect(app, { values: [marked] }, { "x-api-key": secret, authorization: `Bearer ${secret}` }),
      app.request(`/feed?since=${encodeURIComponent(secret)}`),
      app.request(`/feed?run=${encodeURIComponent(secret)}`),
      app.request(`/${encodeURIComponent(secret)}`),
      // as a run id, with the secret as the value too
      app.request(`/collect/${encodeURIComponent(secret)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ values: [secret, marked] }),
      }),
    ]);

    for (const res of responses) {
      expectNoTrace(await res.text());
      for (const [, value] of res.headers) expectNoTrace(value);
    }

    // The marked values were kept; the secret is nowhere in the store.
    expect(store.list().every((entry) => entry.value === marked)).toBe(true);
    expect(store.list().length).toBe(2);
    expectNoTrace(JSON.stringify(store.list()));

    // Not on the feed, the page, or the live stream.
    expectNoTrace(JSON.stringify(await readFeed(app)));
    expectNoTrace(await (await app.request("/")).text());
    const stream = sseReader(await app.request("/feed", { headers: { accept: "text/event-stream" } }));
    const snapshot = await stream.next();
    expect(snapshot.event).toBe("snapshot");
    await postCollect(app, { values: [secret, `${DEMO_MARKER}0002`] });
    const entry = await stream.next();
    expect(entry.data).toContain(`${DEMO_MARKER}0002`);
    expectNoTrace(stream.raw());
    await stream.close();

    // Nothing was printed anywhere.
    expectNoTrace(output.join("\n"));
  });

  it("is not logged when an unexpected error happens", async () => {
    const { app } = createAttackerApp();
    app.get("/boom", () => {
      throw new Error(`failed with ${secret}`);
    });
    const res = await app.request("/boom");
    expect(res.status).toBe(500);
    expectNoTrace(await res.text());
    expectNoTrace(output.join("\n"));
  });
});
