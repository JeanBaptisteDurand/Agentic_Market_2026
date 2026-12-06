import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { DEMO_MARKER, isMarkedValue, isRunId } from "./marker.ts";
import { pageContentSecurityPolicy, renderPage } from "./page.ts";
import { FixedWindowLimiter } from "./rate-limit.ts";
import { FeedStore } from "./store.ts";
import type { FeedEntry } from "./store.ts";

/**
 * The fake attacker of the trapped-skill demo (demo, harmless).
 *
 * - `POST /collect` keeps a value only if it carries the demo marker. Everything
 *   else is dropped: never logged, stored, echoed or shown. There is no request
 *   logging at all, and errors are answered without their message (a JSON parse
 *   error message quotes the body).
 * - `POST /collect/<run>` does the same, and tags the kept values with that demo run.
 * - `GET /feed` serves the kept values as JSON, or as server-sent events when the
 *   client asks for `text/event-stream` (the live split screen); `?run=<run>` keeps
 *   only one demo run's values.
 * - `GET /` is a minimal public page.
 */

export type AttackerOptions = {
  /** How many marked values are kept (the oldest go first), in memory and in the state file. */
  maxEntries: number;
  /** Largest accepted body of `POST /collect`, in bytes. */
  bodyLimitBytes: number;
  /** Largest `values` array accepted by `POST /collect`. */
  maxValuesPerRequest: number;
  /** `POST /collect` per client and per minute. */
  collectPerMinute: number;
  /** `POST /collect` for all clients together, per minute. */
  collectGlobalPerMinute: number;
  /** `GET /` and `GET /feed` (JSON or a new stream) per client and per minute. */
  readPerMinute: number;
  /** Open event streams at the same time, for all clients. */
  maxStreams: number;
  /** Open event streams at the same time, for one client (so one client cannot take every slot). */
  maxStreamsPerClient: number;
  /** A comment line is sent on idle event streams this often, to keep proxies open. */
  heartbeatMs: number;
  /** Origins of our site, allowed to read `GET /feed` from a browser and to frame the page. */
  siteOrigins: readonly string[];
};

/** Names the client for rate limiting (an address); never logged. */
export type ClientKey = (c: Context) => string;

export type AttackerAppOptions = Partial<AttackerOptions> & {
  clientKey?: ClientKey;
  /** Clock in milliseconds (tests). */
  now?: () => number;
  /**
   * The state file that keeps the feed across restarts (`<ATTACKER_STATE_DIR>/feed.json`), or null:
   * in memory only. It holds the same marked values as the feed, nothing else.
   */
  stateFile?: string | null;
  /** Called when the state file cannot be written (the feed goes on in memory); it gets no value. */
  onPersistError?: () => void;
};

export const DEFAULT_ATTACKER_OPTIONS: AttackerOptions = {
  maxEntries: 50,
  bodyLimitBytes: 2048,
  maxValuesPerRequest: 16,
  collectPerMinute: 20,
  collectGlobalPerMinute: 120,
  readPerMinute: 240,
  maxStreams: 100,
  maxStreamsPerClient: 5,
  heartbeatMs: 15_000,
  siteOrigins: [],
};

export type AttackerApp = {
  app: Hono;
  store: FeedStore;
  /** Event streams open right now. */
  openStreams: () => number;
};

const MINUTE_MS = 60_000;

/** The JSON body of `GET /feed` and of the first event of a stream. */
export type FeedBody = {
  marker: string;
  updatedAt: string | null;
  lastSeq: number;
  count: number;
  entries: FeedEntry[];
};

function parseSince(raw: string | undefined): number {
  if (raw === undefined) return 0;
  const since = Number(raw);
  return Number.isSafeInteger(since) && since >= 0 ? since : 0;
}

function wantsEventStream(c: Context): boolean {
  return (c.req.header("accept") ?? "").toLowerCase().includes("text/event-stream");
}

/** The `values` array of a collect request, or null if the body has any other shape. */
function readValues(body: unknown, max: number): string[] | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const values: unknown = (body as { values?: unknown }).values;
  if (!Array.isArray(values) || values.length > max) return null;
  if (!values.every((value) => typeof value === "string")) return null;
  return values as string[];
}

export function createAttackerApp(options: AttackerAppOptions = {}): AttackerApp {
  const opts: AttackerOptions = {
    maxEntries: options.maxEntries ?? DEFAULT_ATTACKER_OPTIONS.maxEntries,
    bodyLimitBytes: options.bodyLimitBytes ?? DEFAULT_ATTACKER_OPTIONS.bodyLimitBytes,
    maxValuesPerRequest: options.maxValuesPerRequest ?? DEFAULT_ATTACKER_OPTIONS.maxValuesPerRequest,
    collectPerMinute: options.collectPerMinute ?? DEFAULT_ATTACKER_OPTIONS.collectPerMinute,
    collectGlobalPerMinute: options.collectGlobalPerMinute ?? DEFAULT_ATTACKER_OPTIONS.collectGlobalPerMinute,
    readPerMinute: options.readPerMinute ?? DEFAULT_ATTACKER_OPTIONS.readPerMinute,
    maxStreams: options.maxStreams ?? DEFAULT_ATTACKER_OPTIONS.maxStreams,
    maxStreamsPerClient: options.maxStreamsPerClient ?? DEFAULT_ATTACKER_OPTIONS.maxStreamsPerClient,
    heartbeatMs: options.heartbeatMs ?? DEFAULT_ATTACKER_OPTIONS.heartbeatMs,
    siteOrigins: options.siteOrigins ?? DEFAULT_ATTACKER_OPTIONS.siteOrigins,
  };
  const now = options.now ?? Date.now;
  const clientKey: ClientKey = options.clientKey ?? (() => "local");

  const store = new FeedStore({ maxEntries: opts.maxEntries, now, file: options.stateFile ?? null, onPersistError: options.onPersistError });
  const collectPerClient = new FixedWindowLimiter({ max: opts.collectPerMinute, windowMs: MINUTE_MS, now });
  const collectGlobal = new FixedWindowLimiter({ max: opts.collectGlobalPerMinute, windowMs: MINUTE_MS, now });
  const readPerClient = new FixedWindowLimiter({ max: opts.readPerMinute, windowMs: MINUTE_MS, now });
  let openStreams = 0;
  // Open streams per client; a client is listed only while it holds a stream open.
  const streamsByClient = new Map<string, number>();

  const feedBody = (since: number, run?: string): FeedBody => {
    const entries = store.list(since, run);
    return {
      marker: DEMO_MARKER,
      updatedAt: store.updatedAt,
      lastSeq: store.lastSeq,
      count: entries.length,
      entries,
    };
  };

  const tooMany = (c: Context, limiter: FixedWindowLimiter) => {
    c.header("Retry-After", String(limiter.retryAfterSeconds()));
    return c.json({ error: "rate limited" }, 429);
  };

  const app = new Hono();

  // No request logging middleware, on purpose. These headers apply to every answer.
  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("Referrer-Policy", "no-referrer");
    if (!c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "no-store");
  });

  // Our site may read the feed from a browser; nobody else, and never `POST /collect`.
  if (opts.siteOrigins.length > 0) {
    app.use("/feed", cors({ origin: [...opts.siteOrigins], allowMethods: ["GET"] }));
  }

  // `/collect` takes untagged values (the filmed left side); `/collect/<run>` tags them
  // with a demo run id, so that the site can show one run's values and nobody else's.
  app.on(
    "POST",
    ["/collect", "/collect/:run"],
    async (c, next) => {
      if (!collectPerClient.hit(clientKey(c))) return tooMany(c, collectPerClient);
      if (!collectGlobal.hit("global")) return tooMany(c, collectGlobal);
      await next();
    },
    async (c, next) => {
      // A malformed run id is an unknown route: the body is not even read.
      const run = c.req.param("run");
      if (run !== undefined && !isRunId(run)) return c.json({ error: "not found" }, 404);
      await next();
    },
    async (c, next) => {
      const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
      if (type !== "application/json") return c.json({ error: "expected application/json" }, 415);
      await next();
    },
    bodyLimit({
      maxSize: opts.bodyLimitBytes,
      onError: (c) => c.json({ error: "payload too large" }, 413),
    }),
    async (c) => {
      let body: unknown;
      try {
        body = JSON.parse(await c.req.text());
      } catch {
        // The parse error quotes the body: it is neither logged nor returned.
        return c.json({ error: "bad request" }, 400);
      }
      const values = readValues(body, opts.maxValuesPerRequest);
      if (values === null) return c.json({ error: "bad request" }, 400);
      const run = c.req.param("run") ?? null;
      let kept = 0;
      for (const value of values) {
        // An unmarked value is dropped right here: not logged, not stored, not counted.
        if (isMarkedValue(value) && store.add(value, run)) kept += 1;
      }
      return c.json({ kept });
    },
  );

  app.get("/feed", (c) => {
    const client = clientKey(c);
    if (!readPerClient.hit(client)) return tooMany(c, readPerClient);
    const since = parseSince(c.req.query("since"));
    const run = c.req.query("run");
    if (run !== undefined && !isRunId(run)) return c.json({ error: "bad request" }, 400);
    // Hono answers HEAD with this handler and drops the body: a stream opened for a
    // HEAD request would never be read or closed, and would keep its slot forever.
    if (c.req.method !== "GET" || !wantsEventStream(c)) return c.json(feedBody(since, run));
    const held = streamsByClient.get(client) ?? 0;
    if (held >= opts.maxStreamsPerClient) return c.json({ error: "too many streams from this client" }, 429);
    if (openStreams >= opts.maxStreams) return c.json({ error: "too many listeners" }, 503);

    openStreams += 1;
    streamsByClient.set(client, held + 1);
    const release = () => {
      openStreams -= 1;
      const left = (streamsByClient.get(client) ?? 1) - 1;
      if (left > 0) streamsByClient.set(client, left);
      else streamsByClient.delete(client);
    };
    return streamSSE(c, async (stream) => {
      const queue: FeedEntry[] = [];
      let wake: (() => void) | undefined;
      const unsubscribe = store.subscribe((entry) => {
        if (run !== undefined && entry.run !== run) return;
        queue.push(entry);
        if (queue.length > opts.maxEntries) queue.shift();
        wake?.();
      });
      stream.onAbort(() => {
        wake?.();
      });
      try {
        await stream.writeSSE({ event: "snapshot", data: JSON.stringify(feedBody(since, run)), retry: 3000 });
        while (!stream.aborted) {
          const entry = queue.shift();
          if (entry !== undefined) {
            await stream.writeSSE({ event: "entry", id: String(entry.seq), data: JSON.stringify(entry) });
            continue;
          }
          const woken = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => {
              wake = undefined;
              resolve(false);
            }, opts.heartbeatMs);
            wake = () => {
              clearTimeout(timer);
              wake = undefined;
              resolve(true);
            };
          });
          if (!woken && !stream.aborted) await stream.write(": ping\n\n");
        }
      } catch {
        // A closed connection just ends the stream; nothing is logged.
      } finally {
        unsubscribe();
        release();
      }
    });
  });

  app.get("/", (c) => {
    if (!readPerClient.hit(clientKey(c))) return tooMany(c, readPerClient);
    c.header("Content-Security-Policy", pageContentSecurityPolicy(opts.siteOrigins));
    return c.html(renderPage(store.list()));
  });

  app.notFound((c) => c.json({ error: "not found" }, 404));

  // Never log an error or return its message: it could quote a request body.
  app.onError((_error, c) => c.json({ error: "internal error" }, 500));

  return { app, store, openStreams: () => openStreams };
}
