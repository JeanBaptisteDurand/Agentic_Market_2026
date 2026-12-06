/**
 * The whole site on one local origin, routed as the VPS's edge routes it (`ops/vps/Caddyfile.sealcell`):
 * Florent's front (`front/dist`: the landing at `/`, the Chat at `/chat` (and its old address `/market`), the Technology page at
 * `/technology`, the Proofs page at
 * `/proofs`, `/skills`, `/skills/<id>`, `/agents`, `/agents/<name>?owner=…`, `/templates`,
 * `/data-seller`, `/inference`, `/trapped`, `/measurement`, its files), the explorer (`web/dist`:
 * its own files and every other path, SPA fallback), the discovery files, and the local services behind their prefixes. Every response
 * of both apps carries the site's Content-Security-Policy (`web/csp.ts`), as on the edge. For the
 * filming and for the browser check (`scripts/check-site.ts`); it replaces `vite preview` for
 * showing the whole site.
 *
 *   pnpm --filter @am/front build && pnpm --filter @am/web build
 *   pnpm --filter @am/web site                      # http://localhost:4173
 *
 * Settings (none is a secret): `SITE_HOST` (default `localhost`), `SITE_PORT` (4173), `FRONT_DIST`
 * (default `front/dist`), `SITE_DIST` (`web/dist`), `VERIFY_REPORTS_DIR` (optional: the verifier's
 * reports, served at `/verify-reports/`), and the local services' ports, the names they read
 * themselves: `API_PORT` (8788), `ATTACKER_PORT` (8787), `DEMO_RUNNER_PORT` (8789), `FAUCET_PORT`
 * (8790). A service that is not running answers 502 here; the pages say "not deployed yet".
 *
 * Paths are routed as Caddy routes them: on the canonical path (percent-decoded, repeated slashes
 * merged, dot segments resolved, matched case-insensitively), so `/market//`, `//market`,
 * `/%61ssets/x.js` and `/.well-known/..%2findex.html` land where they land on the edge.
 *
 * What differs from the edge, on purpose: no gzip, no ETag, plain HTTP on localhost only, a 502
 * that names the service that is not running, and a proxied path is sent decoded then re-encoded
 * (`%2F` becomes `/`).
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { STATUS_CODES, request as httpRequest, createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, join, posix, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SITE_CSP } from "../csp.ts";

export type Upstream = "api" | "attacker" | "demo-runner" | "faucet";

/** Where a request goes, decided from its path alone (the same order as the Caddyfile's blocks). */
export type SiteRoute =
  | { kind: "bad-request" }
  | { kind: "proxy"; upstream: Upstream; path: string }
  | { kind: "redirect"; location: string }
  | { kind: "front-page" }
  | { kind: "front-file"; file: string }
  | { kind: "site"; file: string }
  | { kind: "well-known"; file: string }
  | { kind: "verify-report"; file: string };

/**
 * The proof pages, since December 5 the "Proofs" page of the front (one page, eight tabs), at the
 * URLs the README, the video plan and on-chain report links use: `/proofs`, `/skills`,
 * `/skills/<id>`, `/agents`, `/agents/<name>?owner=<0.0.x>`, `/templates`, `/data-seller`,
 * `/inference`, `/trapped`, `/measurement`, each with or without a final `/`
 * (`front/src/pages/proofs/routes.ts` opens the tab of each).
 */
export const PROOF_PAGES = ["/proofs", "/proofs/", "/skills", "/skills/*", "/agents", "/agents/*", "/templates", "/templates/", "/data-seller", "/data-seller/", "/inference", "/inference/", "/trapped", "/trapped/", "/measurement", "/measurement/"] as const;
/** The front's pages (one `index.html`; it picks the page from the path). Caddyfile: `@front_pages`. */
export const FRONT_PAGES = ["/", "/chat", "/chat/", "/market", "/market/", "/technology", "/technology/", "/publish", "/publish/", ...PROOF_PAGES] as const;
/** The front's files (Caddyfile: `@front_files`); a missing one is a 404, never a fallback. */
export const FRONT_FILES = ["/assets/*", "/seal/*", "/phoque.glb", "/water-still.png", "/install.sh", "/measurement/results.json"] as const;

/**
 * The services' prefixes, each with the Caddyfile directive that serves it on the edge (a test
 * checks that every one is in the Caddyfile). `strip`: the prefix is removed before proxying
 * (`handle_path`); `to`: the path is replaced (`rewrite * /`).
 */
export const SERVICE_ROUTES: ReadonlyArray<{ match: string; upstream: Upstream; strip?: string; to?: string; caddy: string }> = [
  { match: "/api/demo-credit", upstream: "faucet", to: "/", caddy: "handle /api/demo-credit {" },
  { match: "/api/*", upstream: "api", caddy: "handle /api/* {" },
  { match: "/attacker/*", upstream: "attacker", strip: "/attacker", caddy: "handle_path /attacker/* {" },
  { match: "/collect/*", upstream: "attacker", caddy: "handle /collect/* {" },
  { match: "/demo-runner/*", upstream: "demo-runner", strip: "/demo-runner", caddy: "handle_path /demo-runner/* {" },
  { match: "/faucet", upstream: "faucet", to: "/", caddy: "handle /faucet {" },
  { match: "/faucet/*", upstream: "faucet", strip: "/faucet", caddy: "handle_path /faucet/* {" },
];

/** A Caddy path pattern: exact, or a prefix ending in `*`. Caddy matches paths case-insensitively. */
function matches(pattern: string, path: string): boolean {
  const p = path.toLowerCase();
  return pattern.endsWith("*") ? p.startsWith(pattern.slice(0, -1)) : p === pattern;
}

/**
 * The path Caddy matches and serves: percent-decoded, repeated slashes merged, dot segments
 * resolved (never above `/`), the final `/` kept. Null when it cannot be decoded (Go's server
 * refuses such a request with a 400 before Caddy sees it).
 */
export function canonicalPath(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return posix.normalize(decoded.startsWith("/") ? decoded : `/${decoded}`);
}

/**
 * The route of a request path (the path only, still percent-encoded as it came; the query apart).
 * The decision and the files are on its canonical form (`canonicalPath`), as on the edge; proxied
 * paths keep their query: the caller appends it.
 */
export function routeOf(rawPath: string): SiteRoute {
  const pathname = canonicalPath(rawPath);
  if (pathname === null) return { kind: "bad-request" };
  for (const r of SERVICE_ROUTES) {
    if (!matches(r.match, pathname)) continue;
    const path = r.to ?? (r.strip ? pathname.slice(r.strip.length) || "/" : pathname);
    return { kind: "proxy", upstream: r.upstream, path };
  }
  if (pathname.toLowerCase() === "/attacker") return { kind: "redirect", location: "/attacker/" };
  if (matches("/verify-reports/*", pathname)) return { kind: "verify-report", file: pathname.slice("/verify-reports".length) };
  if (matches("/.well-known/*", pathname)) return { kind: "well-known", file: pathname };
  if (FRONT_PAGES.some((p) => matches(p, pathname))) return { kind: "front-page" };
  if (FRONT_FILES.some((p) => matches(p, pathname))) return { kind: "front-file", file: pathname };
  return { kind: "site", file: pathname };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".glb": "model/gltf-binary",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".wasm": "application/wasm",
};

/** The content type of a served file; `/.well-known/ucp` (no extension) is JSON, as on the edge. */
export function contentTypeOf(urlPath: string): string {
  if (urlPath.toLowerCase() === "/.well-known/ucp") return "application/json";
  return TYPES[extname(urlPath).toLowerCase()] ?? "application/octet-stream";
}

/**
 * A file under `root` for a decoded URL path (a route's `file`), or null when it holds a NUL or a
 * backslash or leaves `root`. The routes already resolve dot segments: this is the second guard.
 */
export function fileUnder(root: string, decoded: string): string | null {
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const base = resolve(root);
  const file = resolve(base, `.${decoded.startsWith("/") ? decoded : `/${decoded}`}`);
  return file === base || file.startsWith(base + sep) ? file : null;
}

const isFile = (file: string | null): file is string => {
  if (file === null) return false;
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

export type SiteServerOptions = {
  frontDist: string;
  siteDist: string;
  verifyReportsDir?: string | null;
  ports: Record<Upstream, number>;
  /** The upstreams' host (default 127.0.0.1). */
  upstreamHost?: string;
};

/** A decoded path made safe to send again: percent-encoded, `?` and `#` included. */
export function encodePath(decoded: string): string {
  return encodeURI(decoded).replace(/\?/g, "%3F").replace(/#/g, "%23");
}

/** The path and the query of a request target (origin form `/p?q`, or absolute form), or null. */
export function splitTarget(target: string): { path: string; search: string } | null {
  if (!target.startsWith("/")) {
    try {
      const url = new URL(target);
      return { path: url.pathname, search: url.search };
    } catch {
      return null;
    }
  }
  // never `new URL(target, base)`: `//market` would read as a host
  const q = target.indexOf("?");
  return q < 0 ? { path: target, search: "" } : { path: target.slice(0, q), search: target.slice(q) };
}

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);

/** The headers every answer carries, as the edge's top-level `header` block. */
function common(res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
}

/** A short plain answer; by default the words the edge's `handle_errors` sends (`404 Not Found`). */
function plain(res: ServerResponse, status: number, text = `${status} ${STATUS_CODES[status] ?? ""}`): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end(text);
}

function sendFile(req: IncomingMessage, res: ServerResponse, file: string, urlPath: string): void {
  res.statusCode = 200;
  res.setHeader("Content-Type", contentTypeOf(urlPath));
  res.setHeader("Content-Length", statSync(file).size);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
}

function proxy(req: IncomingMessage, res: ServerResponse, options: SiteServerOptions, upstream: Upstream, path: string, search: string): void {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name)) continue;
    headers[name] = value;
  }
  // as the edge: exactly one X-Forwarded-For entry, the client; nothing else a service would trust
  delete headers["x-real-ip"];
  delete headers["forwarded"];
  headers["x-forwarded-for"] = (req.socket.remoteAddress ?? "127.0.0.1").replace(/^::ffff:/, "");
  const out = httpRequest(
    { host: options.upstreamHost ?? "127.0.0.1", port: options.ports[upstream], method: req.method, path: path + search, headers },
    (answer) => {
      res.statusCode = answer.statusCode ?? 502;
      for (const [name, value] of Object.entries(answer.headers)) if (value !== undefined && !HOP_BY_HOP.has(name)) res.setHeader(name, value);
      answer.pipe(res);
    },
  );
  out.on("error", () => {
    if (!res.headersSent) plain(res, 502, `${upstream} is not running on port ${options.ports[upstream]}\n`);
    else res.destroy();
  });
  req.pipe(out);
}

/** The server (not listening yet): the routes of `routeOf`, the files of the two builds, the proxies. */
export function createSiteServer(options: SiteServerOptions): Server {
  return createServer((req, res) => {
    common(res);
    const target = splitTarget(req.url ?? "/");
    const route = target === null ? ({ kind: "bad-request" } as const) : routeOf(target.path);
    if (route.kind === "bad-request" || target === null) {
      plain(res, 400);
      return;
    }
    if (route.kind === "proxy") {
      proxy(req, res, options, route.upstream, encodePath(route.path), target.search);
      return;
    }
    if (route.kind === "redirect") {
      res.statusCode = 308;
      res.setHeader("Location", route.location);
      res.end();
      return;
    }
    // the site's two apps carry the policy (the edge's `import site_csp`); the discovery files and the reports do not
    if (route.kind === "front-page" || route.kind === "front-file" || route.kind === "site") res.setHeader("Content-Security-Policy", SITE_CSP);
    // as Caddy's file_server: a static file route answers 404 for a missing file (400 for a NUL in
    // its path) whatever the method, then 405 for anything but GET and HEAD
    const refuseWrite = (): boolean => {
      if (req.method === "GET" || req.method === "HEAD") return false;
      res.setHeader("Allow", "GET, HEAD");
      plain(res, 405);
      return true;
    };
    switch (route.kind) {
      case "front-page":
        if (!refuseWrite()) sendFile(req, res, join(options.frontDist, "index.html"), "/index.html");
        return;
      case "front-file":
      case "well-known":
      case "verify-report": {
        const root = route.kind === "front-file" ? options.frontDist : route.kind === "well-known" ? options.siteDist : options.verifyReportsDir;
        const file = root ? fileUnder(root, route.file) : null;
        if (route.file.includes("\0")) plain(res, 400);
        else if (!isFile(file)) plain(res, 404);
        else if (!refuseWrite()) sendFile(req, res, file, route.file);
        return;
      }
      case "site": {
        // try_files {path} /index.html: a real file of the explorer, or its index.html
        const file = fileUnder(options.siteDist, route.file);
        if (!refuseWrite()) sendFile(req, res, isFile(file) ? file : join(options.siteDist, "index.html"), isFile(file) ? route.file : "/index.html");
        return;
      }
    }
  });
}

function port(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${name} must be a port number`);
  return n;
}

function main(): void {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const frontDist = resolve(process.env.FRONT_DIST || join(repo, "front", "dist"));
  const siteDist = resolve(process.env.SITE_DIST || join(repo, "web", "dist"));
  for (const [dir, build] of [
    [frontDist, "pnpm --filter @am/front build"],
    [siteDist, "pnpm --filter @am/web build"],
  ] as const) {
    if (!existsSync(join(dir, "index.html"))) {
      console.error(`${dir}/index.html is missing: run \`${build}\` first`);
      process.exit(1);
    }
  }
  const ports = { api: port("API_PORT", 8788), attacker: port("ATTACKER_PORT", 8787), "demo-runner": port("DEMO_RUNNER_PORT", 8789), faucet: port("FAUCET_PORT", 8790) };
  const host = process.env.SITE_HOST || "localhost";
  const listen = port("SITE_PORT", 4173);
  const server = createSiteServer({ frontDist, siteDist, verifyReportsDir: process.env.VERIFY_REPORTS_DIR || null, ports });
  server.listen(listen, host, () => {
    console.log(`the site on http://${host}:${listen}: the front from ${frontDist}, the explorer from ${siteDist}`);
    console.log(`proxies: /api → ${ports.api}, /attacker/ and /collect/ → ${ports.attacker}, /demo-runner/ → ${ports["demo-runner"]}, /faucet and /api/demo-credit → ${ports.faucet}`);
  });
}

// Run only as a script (the test imports the routing table).
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
