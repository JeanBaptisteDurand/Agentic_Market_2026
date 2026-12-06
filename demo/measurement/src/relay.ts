/**
 * The recording relay of the measurement (BUILD-PLAN "Le transverse", spec S3 § 4 "le mode
 * mesure"). The coding agent points at it instead of its provider (an OpenAI-compatible base URL
 * in OpenCode's provider config, or `ANTHROPIC_BASE_URL`); it forwards each request to the
 * configured provider and records the request BODY only, with its time and size.
 *
 * Measurement only. Its guards:
 * - it listens on 127.0.0.1 and nowhere else (any other address is refused before binding);
 * - it forwards only to the configured upstream: the provider's public API host (RedPill,
 *   Anthropic, OpenAI, or a host named explicitly), or a loopback address (our bridge, for the
 *   "after" run); a request line can never change the destination (absolute URLs and `//host`
 *   paths refused), and with `allowPaths` only those API paths are forwarded (any other path is
 *   refused unrecorded: the measurement runs forward `/chat/completions` and `/models` only);
 * - it never stores a header (the API key travels there) nor the query string: only the method,
 *   the path, the body, its size and the time;
 * - the `Host` header must be its own address (a web page cannot drive it through DNS rebinding),
 *   and a request that carries a browser `Origin` or `sec-fetch-site` (other than `none` or
 *   `same-origin`) is refused unrecorded, as the bridge does: a page open during a run cannot add
 *   its own bodies to the measurement.
 *
 * Every forwarded request is in the index when `close()` resolves: a request still waiting for its
 * answer at close is aborted and recorded with status 0.
 *
 * Recording layout, in a folder of mode 0700:
 * - `requests.jsonl`: one `RecordedRequest` per line;
 * - `bodies/000001.body`: the raw body bytes, as sent (mode 0600).
 */
import { mkdir, writeFile, appendFile, readdir } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

/** The only address the relay binds. */
export const RELAY_HOST = "127.0.0.1";

/** Provider hosts the relay may forward to over https without an explicit extra allowance. */
export const PROVIDER_HOSTS = ["api.redpill.ai", "api.anthropic.com", "api.openai.com"] as const;

/** 32 MB: far above an agent's request, low enough to refuse a runaway. */
export const MAX_BODY_BYTES = 32 * 1024 * 1024;

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Headers that belong to one connection and are never forwarded (RFC 9110 § 7.6.1), plus `host`. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length"]);

export type RecordedRequest = {
  v: 1;
  seq: number;
  /** ISO-8601 time the body was fully received. */
  at: string;
  method: string;
  /** The path only, without the query string (a key could ride there). */
  path: string;
  /** Body size in bytes, as received from the agent. */
  bytes: number;
  /** The body file, relative to the recording folder. */
  file: string;
  /** The upstream's HTTP status, 502 when it could not be reached, 0 when the relay closed before the answer. */
  status: number;
};

export type RelayOptions = {
  /** The provider base URL, e.g. `https://api.anthropic.com` (path prefix allowed, no query). */
  upstream: string;
  /** The recording folder (created, mode 0700). */
  outDir: string;
  /** 0 picks a free port. */
  port?: number;
  /** Must be 127.0.0.1 (the default); anything else is refused. */
  host?: string;
  /** Extra https provider hosts, named explicitly (e.g. an OpenAI-compatible provider). */
  allowHosts?: readonly string[];
  /**
   * The only request paths forwarded (exact, without the query string, relative to the upstream's
   * base path: `/chat/completions` → `<upstream>/chat/completions`). Absent: every plain path.
   */
  allowPaths?: readonly string[];
  maxBodyBytes?: number;
  now?: () => Date;
  /** Called for each recorded request (the runner prints a counter). */
  onRecord?: (record: RecordedRequest) => void;
};

export type Relay = {
  /** `http://127.0.0.1:<port>`, the base URL to give the agent. */
  url: string;
  port: number;
  upstream: URL;
  /** Requests recorded so far. */
  count(): number;
  close(): Promise<void>;
};

/** Checks the upstream URL: https to a provider host, or http on loopback. Throws otherwise. */
export function checkUpstream(value: string, allowHosts: readonly string[] = []): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`relay: the upstream is not a URL: ${value}`);
  }
  if (url.username !== "" || url.password !== "") throw new Error("relay: the upstream must not carry credentials");
  if (url.search !== "" || url.hash !== "") throw new Error("relay: the upstream must not carry a query or a fragment");
  const host = url.hostname.toLowerCase();
  if (url.protocol === "http:") {
    if (!LOOPBACK_HOSTNAMES.has(host)) throw new Error(`relay: plain http is allowed only to a loopback address (our bridge), not ${host}`);
    return url;
  }
  if (url.protocol !== "https:") throw new Error(`relay: unsupported upstream protocol ${url.protocol}`);
  const allowed = new Set<string>([...PROVIDER_HOSTS, ...allowHosts.map((h) => h.toLowerCase())]);
  if (!allowed.has(host)) throw new Error(`relay: ${host} is not a provider host (allowed: ${[...allowed].join(", ")}; add one explicitly)`);
  return url;
}

/**
 * The upstream URL of one request, or null when the request line is not a plain path. The
 * result always has the upstream's origin: the request cannot choose the destination.
 */
export function targetUrl(upstream: URL, requestUrl: string): URL | null {
  if (!requestUrl.startsWith("/") || requestUrl.startsWith("//") || requestUrl.includes("\\")) return null;
  const base = upstream.pathname.replace(/\/+$/, "");
  let target: URL;
  try {
    target = new URL(`${upstream.origin}${base}${requestUrl}`);
  } catch {
    return null;
  }
  if (target.origin !== upstream.origin) return null;
  return target;
}

/** The path of a request line, without its query string. */
export function recordedPath(requestUrl: string): string {
  const cut = requestUrl.search(/[?#]/);
  return (cut === -1 ? requestUrl : requestUrl.slice(0, cut)).slice(0, 512);
}

function forwardHeaders(incoming: IncomingHttpHeaders, upstream: URL, length: number): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue;
    out[name] = value;
  }
  out.host = upstream.host;
  out["content-length"] = String(length);
  return out;
}

function responseHeaders(incoming: IncomingHttpHeaders): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (lower !== "content-length" && HOP_BY_HOP.has(lower)) continue;
    out[name] = value;
  }
  return out;
}

function plainError(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(`measurement relay: ${message}\n`);
}

/**
 * A request sent by a web page: a browser always adds `Origin` to a cross-origin POST and
 * `sec-fetch-site` to every request. The coding agent (a CLI) sends neither.
 */
export function fromWebPage(headers: IncomingHttpHeaders): boolean {
  if (headers.origin !== undefined) return true;
  const site = headers["sec-fetch-site"];
  return site !== undefined && site !== "none" && site !== "same-origin";
}

async function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > max) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** Starts the relay. Refuses any bind address but 127.0.0.1, and a non-empty recording folder. */
export async function startRelay(options: RelayOptions): Promise<Relay> {
  const host = options.host ?? RELAY_HOST;
  if (host !== RELAY_HOST) throw new Error(`relay: it binds ${RELAY_HOST} only, not ${host}`);
  const upstream = checkUpstream(options.upstream, options.allowHosts);
  const allowPaths = options.allowPaths === undefined ? null : new Set(options.allowPaths);
  const max = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const now = options.now ?? (() => new Date());
  const bodiesDir = join(options.outDir, "bodies");
  await mkdir(bodiesDir, { recursive: true, mode: 0o700 });
  if ((await readdir(bodiesDir)).length > 0) throw new Error(`relay: ${options.outDir} already holds a recording (one run per folder)`);
  const index = join(options.outDir, "requests.jsonl");
  let seq = 0;
  let port = 0;
  let closing = false;
  // One write at a time, in order (an agent may send requests in parallel). Never rejects: the
  // first write error is kept and thrown by close(), so a lost record cannot pass unnoticed.
  let writes: Promise<void> = Promise.resolve();
  let writeError: unknown = null;
  const keepError = (error: unknown) => {
    writeError ??= error;
  };
  /** Forwarded requests still waiting for their answer: close() aborts and records them. */
  const inFlight = new Set<{ abort(): void }>();
  const send = upstream.protocol === "https:" ? httpsRequest : httpRequest;

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (closing) return plainError(res, 503, "closing");
    const hostHeader = (req.headers.host ?? "").toLowerCase();
    if (hostHeader !== `${RELAY_HOST}:${port}` && hostHeader !== `localhost:${port}`) return plainError(res, 403, "refused host");
    if (fromWebPage(req.headers)) return plainError(res, 403, "requests from web pages are refused");
    const requestUrl = req.url ?? "";
    const target = targetUrl(upstream, requestUrl);
    if (target === null) return plainError(res, 400, "the request line must be a plain path");
    if (allowPaths !== null && !allowPaths.has(recordedPath(requestUrl))) return plainError(res, 404, "this path is not forwarded");
    const body = await readBody(req, max);
    if (body === null) return plainError(res, 413, "body too large");
    if (closing) return plainError(res, 503, "closing");

    const mySeq = ++seq;
    const file = join("bodies", `${String(mySeq).padStart(6, "0")}.body`);
    const record: RecordedRequest = { v: 1, seq: mySeq, at: now().toISOString(), method: req.method ?? "GET", path: recordedPath(requestUrl), bytes: body.length, file, status: 0 };
    // Handled at once: a failed write never becomes an unhandled rejection.
    const bodyWritten = writeFile(join(options.outDir, file), body, { mode: 0o600 }).then(
      () => true,
      (error: unknown) => {
        keepError(error);
        return false;
      },
    );
    let finished = false;
    const finish = (status: number) => {
      if (finished) return; // an error after the answer started changes nothing in the record
      finished = true;
      inFlight.delete(entry);
      record.status = status;
      writes = writes
        .then(async () => {
          if (!(await bodyWritten)) return;
          await appendFile(index, `${JSON.stringify(record)}\n`, { mode: 0o600 });
          options.onRecord?.(record);
        })
        .catch(keepError);
    };

    const upstreamReq = send(target, { method: req.method, headers: forwardHeaders(req.headers, upstream, body.length) }, (upstreamRes) => {
      finish(upstreamRes.statusCode ?? 502);
      res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders(upstreamRes.headers));
      upstreamRes.on("error", () => res.destroy());
      upstreamRes.pipe(res);
    });
    const entry = {
      abort() {
        finish(0);
        upstreamReq.destroy();
      },
    };
    inFlight.add(entry);
    upstreamReq.on("error", () => {
      finish(502);
      plainError(res, 502, "the upstream could not be reached");
    });
    upstreamReq.end(body);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => plainError(res, 500, "relay error"));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, RELAY_HOST, () => resolve());
  });
  port = (server.address() as AddressInfo).port;
  return {
    url: `http://${RELAY_HOST}:${port}`,
    port,
    upstream,
    count: () => seq,
    async close() {
      closing = true;
      for (const entry of [...inFlight]) entry.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await writes;
      if (writeError !== null) throw new Error(`relay: the recording is incomplete (${writeError instanceof Error ? writeError.message : String(writeError)})`);
    },
  };
}
