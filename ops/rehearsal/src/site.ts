/**
 * The built site served as the VPS serves it (`ops/vps/Caddyfile.sealcell`), on 127.0.0.1, for the
 * strict browser check (`web/scripts/check-site.ts`, `STRICT=1`) against the LOCAL indexer:
 *
 * - the site's block: real files of `web/dist`, any other path answered with `index.html` (SPA
 *   fallback), with the Content-Security-Policy header **read from the Caddyfile itself** (its
 *   `header Content-Security-Policy "…"` line of the site's `handle` block, word for word) and the
 *   Caddyfile's two global headers (`X-Content-Type-Options`, `Referrer-Policy`);
 * - `/.well-known/*`: files only, never the fallback (a missing file is a 404);
 * - `/api/*` to the indexer (no prefix stripped), `/attacker/*` (prefix stripped, no CSP of ours:
 *   its page sends its own) and `/collect/*` to the fake attacker, `/demo-runner/*` (prefix
 *   stripped) to the demo runner; `/attacker` is redirected to `/attacker/` (308);
 * - the faucet's routes (`/api/demo-credit`, before `/api/*`, then `/faucet` and `/faucet/*`): no
 *   faucet runs here, so they answer 404, never the indexer nor the SPA fallback;
 * - `/verify-reports/*` (prefix stripped): files of the verifier's report folder only, when one is
 *   given; a missing file (or no folder) is a 404, never the SPA fallback.
 *
 * Upstreams are on 127.0.0.1 only. Started by `node ops/rehearsal/src/run.ts site` (after `all`).
 */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { Readable } from "node:stream";

/** The Caddyfile's site-wide headers (its `:8080 { header { … } }` block), for every answer. */
export const GLOBAL_HEADERS: Readonly<Record<string, string>> = { "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };

/** The site block's Content-Security-Policy of the Caddyfile (the last `handle {` block that sends one). */
export function cspFromCaddyfile(text: string): string {
  const lines = [...text.matchAll(/^\s*header Content-Security-Policy "([^"]+)"\s*$/gm)].map((m) => m[1]!);
  if (lines.length !== 1) throw new Error(`expected exactly one Content-Security-Policy header line in the Caddyfile, found ${lines.length}`);
  return lines[0]!;
}

export type SiteRoute =
  | { kind: "redirect"; location: string }
  | { kind: "proxy"; upstream: "api" | "attacker" | "demoRunner"; path: string }
  | { kind: "well-known"; path: string }
  | { kind: "faucet"; path: string }
  | { kind: "verify-reports"; path: string }
  | { kind: "site"; path: string };

/** The Caddyfile's `handle` order, for a request path (query kept by the caller). */
export function siteRoute(path: string): SiteRoute {
  if (path === "/api/demo-credit") return { kind: "faucet", path: "/" };
  if (path.startsWith("/api/")) return { kind: "proxy", upstream: "api", path };
  if (path === "/attacker") return { kind: "redirect", location: "/attacker/" };
  if (path.startsWith("/attacker/")) return { kind: "proxy", upstream: "attacker", path: path.slice("/attacker".length) };
  if (path.startsWith("/collect/")) return { kind: "proxy", upstream: "attacker", path };
  if (path.startsWith("/demo-runner/")) return { kind: "proxy", upstream: "demoRunner", path: path.slice("/demo-runner".length) };
  if (path === "/faucet") return { kind: "faucet", path: "/" };
  if (path.startsWith("/faucet/")) return { kind: "faucet", path: path.slice("/faucet".length) };
  if (path.startsWith("/verify-reports/")) return { kind: "verify-reports", path: path.slice("/verify-reports".length) };
  if (path.startsWith("/.well-known/")) return { kind: "well-known", path };
  return { kind: "site", path };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".webmanifest": "application/manifest+json",
};

/** A file under `root` for a URL path, or null (never outside `root`, never a folder). */
export function fileUnder(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const full = resolve(root, `.${normalize(`/${decoded}`)}`);
  if (full !== root && !full.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) return null;
  return existsSync(full) && statSync(full).isFile() ? full : null;
}

export type SiteServerOptions = {
  /** The built site (`web/dist`). */
  root: string;
  /** The Content-Security-Policy of the site's block. */
  csp: string;
  upstreams: { api: string; attacker: string; demoRunner: string };
  /** The verifier's report folder (`/verify-reports/*`); none: every such path is a 404. */
  verifyReports?: string;
  port: number;
};

function local(url: string): string {
  const u = new URL(url);
  if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") throw new Error(`upstream ${url} is not on this machine`);
  return u.origin;
}

export async function startSiteServer(options: SiteServerOptions): Promise<{ origin: string; server: Server; close(): Promise<void> }> {
  const root = resolve(options.root);
  if (!existsSync(join(root, "index.html"))) throw new Error(`${root}/index.html is missing: build the site first (pnpm --filter @am/web build)`);
  const upstreams = { api: local(options.upstreams.api), attacker: local(options.upstreams.attacker), demoRunner: local(options.upstreams.demoRunner) };

  const sendFile = (res: ServerResponse, file: string, status: number, headers: Record<string, string>) => {
    res.writeHead(status, { ...GLOBAL_HEADERS, "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", ...headers, "content-length": String(statSync(file).size) });
    createReadStream(file).pipe(res);
  };

  const proxy = async (req: IncomingMessage, res: ServerResponse, origin: string, path: string, search: string) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined || ["host", "connection", "content-length", "transfer-encoding"].includes(name)) continue;
      headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    headers.set("x-forwarded-for", req.socket.remoteAddress ?? "127.0.0.1");
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const upstream = await fetch(`${origin}${path}${search}`, {
      method: req.method ?? "GET",
      headers,
      redirect: "manual",
      ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}),
    } as RequestInit);
    const out: Record<string, string> = { ...GLOBAL_HEADERS };
    upstream.headers.forEach((value, name) => {
      if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name)) out[name] = value;
    });
    res.writeHead(upstream.status, out);
    res.flushHeaders();
    if (upstream.body === null) return void res.end();
    // streamed as it comes (the attacker's feed is server-sent events: Caddy's flush_interval -1)
    Readable.fromWeb(upstream.body as never).pipe(res);
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const route = siteRoute(url.pathname);
    const done = (error: unknown) => {
      if (!res.headersSent) res.writeHead(502, { ...GLOBAL_HEADERS, "content-type": "text/plain" });
      res.end(error instanceof Error ? `bad gateway: ${error.message}` : "bad gateway");
    };
    try {
      if (route.kind === "redirect") {
        res.writeHead(308, { ...GLOBAL_HEADERS, location: route.location });
        return void res.end();
      }
      if (route.kind === "proxy") return void proxy(req, res, upstreams[route.upstream], route.path, url.search).catch(done);
      const notFound = (text: string) => {
        res.writeHead(404, { ...GLOBAL_HEADERS, "content-type": "text/plain" });
        res.end(text);
      };
      // no faucet runs in the local stand-in: its routes are not the indexer's, nor the site's
      if (route.kind === "faucet") return notFound("no faucet in the local stand-in");
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { ...GLOBAL_HEADERS, allow: "GET, HEAD" });
        return void res.end();
      }
      if (route.kind === "verify-reports") {
        const file = options.verifyReports === undefined ? null : fileUnder(resolve(options.verifyReports), route.path);
        return file === null ? notFound("not found") : sendFile(res, file, 200, {});
      }
      if (route.kind === "well-known") {
        const file = fileUnder(root, route.path);
        if (file === null) return notFound("not found");
        const ucp: Record<string, string> = route.path === "/.well-known/ucp" ? { "content-type": "application/json" } : {};
        return sendFile(res, file, 200, ucp);
      }
      // the site's block: the policy on every answer of it, a real file or index.html
      const file = (route.path !== "/" ? fileUnder(root, route.path) : null) ?? join(root, "index.html");
      sendFile(res, file, 200, { "content-security-policy": options.csp });
    } catch (error) {
      done(error);
    }
  });
  await new Promise<void>((ok, ko) => {
    server.once("error", ko);
    server.listen(options.port, "127.0.0.1", () => ok());
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : options.port;
  return { origin: `http://127.0.0.1:${port}`, server, close: () => new Promise((ok) => server.close(() => ok())) };
}

/** The Caddyfile of the VPS, read from the repository. */
export function caddyfileCsp(repoRoot: string): string {
  return cspFromCaddyfile(readFileSync(join(repoRoot, "ops/vps/Caddyfile.sealcell"), "utf8"));
}
