// @vitest-environment node
/**
 * The local server of the whole site (`scripts/serve-site.ts`): its routing table, the same as the
 * edge's Caddyfile (checked against the file), and a real run on temporary builds with a fake
 * service behind it (localhost only, offline).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SITE_CSP } from "../csp.ts";
import { FRONT_FILES, FRONT_PAGES, SERVICE_ROUTES, canonicalPath, contentTypeOf, createSiteServer, encodePath, fileUnder, routeOf, splitTarget } from "../scripts/serve-site.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const caddy = readFileSync(join(ROOT, "ops", "vps", "Caddyfile.sealcell"), "utf8");

describe("the site's routing table", () => {
  it("sends /, /chat, its alias /market and /technology (with or without a final /) to the front's page", () => {
    for (const p of ["/", "/chat", "/chat/", "/CHAT", "/market", "/market/", "/MARKET", "/technology", "/technology/", "/Technology", "/technology//"]) expect(routeOf(p), p).toEqual({ kind: "front-page" });
  });

  it("sends the front's files to front/dist, without fallback", () => {
    for (const p of ["/assets/index-abc.js", "/assets/archivo-wdth-x.woff2", "/seal/favicon.png", "/phoque.glb", "/water-still.png", "/measurement/results.json"]) expect(routeOf(p), p).toEqual({ kind: "front-file", file: p });
  });

  it("sends the ten proof URLs (the front's Proofs page, one tab each) to the front's page", () => {
    for (const p of ["/proofs", "/proofs/", "/PROOFS", "/skills", "/skills/", "/skills/video-cut", "/agents", "/agents/dca-1", "/agents/dca-1/", "/templates", "/data-seller", "/data-seller/", "/inference", "/trapped", "/measurement", "/measurement/"]) {
      expect(routeOf(p), p).toEqual({ kind: "front-page" });
    }
  });

  it("keeps every other path on the explorer (its files and its SPA fallback)", () => {
    for (const p of ["/app-assets/index-x.js", "/favicon.svg", "/nowhere", "/market/x", "/marketplace", "/chat/x", "/chatroom", "/index.html", "/api", "/proofsx", "/skillset", "/agentsx", "/templates/x", "/measurement/x.json", "/trapped/x", "/technology/x", "/technologies"]) {
      expect(routeOf(p), p).toEqual({ kind: "site", file: p });
    }
  });

  it("proxies the services as the edge does: prefix kept, stripped or replaced", () => {
    expect(routeOf("/api/health")).toEqual({ kind: "proxy", upstream: "api", path: "/api/health" });
    expect(routeOf("/api/demo-credit")).toEqual({ kind: "proxy", upstream: "faucet", path: "/" });
    expect(routeOf("/api/demo-credit/")).toEqual({ kind: "proxy", upstream: "api", path: "/api/demo-credit/" });
    expect(routeOf("/attacker/")).toEqual({ kind: "proxy", upstream: "attacker", path: "/" });
    expect(routeOf("/attacker/feed")).toEqual({ kind: "proxy", upstream: "attacker", path: "/feed" });
    expect(routeOf("/collect/run-1")).toEqual({ kind: "proxy", upstream: "attacker", path: "/collect/run-1" });
    expect(routeOf("/demo-runner/run")).toEqual({ kind: "proxy", upstream: "demo-runner", path: "/run" });
    expect(routeOf("/faucet")).toEqual({ kind: "proxy", upstream: "faucet", path: "/" });
    expect(routeOf("/faucet/served")).toEqual({ kind: "proxy", upstream: "faucet", path: "/served" });
    expect(routeOf("/attacker")).toEqual({ kind: "redirect", location: "/attacker/" });
  });

  it("serves the discovery files and the reports statically", () => {
    expect(routeOf("/.well-known/ucp")).toEqual({ kind: "well-known", file: "/.well-known/ucp" });
    expect(routeOf("/verify-reports/trapped-demo-1.0.0.json")).toEqual({ kind: "verify-report", file: "/trapped-demo-1.0.0.json" });
    expect(contentTypeOf("/.well-known/ucp")).toBe("application/json");
    expect(contentTypeOf("/.well-known/agent-skills/video-cut/SKILL.md")).toBe("text/markdown; charset=utf-8");
    expect(contentTypeOf("/phoque.glb")).toBe("model/gltf-binary");
  });

  it("routes on the canonical path, as Caddy does (decoded, slashes merged, dot segments resolved)", () => {
    expect(canonicalPath("/market//")).toBe("/market/");
    expect(canonicalPath("//market")).toBe("/market");
    expect(canonicalPath("/%61ssets/x.js")).toBe("/assets/x.js");
    expect(canonicalPath("/.well-known/..%2findex.html")).toBe("/index.html");
    expect(canonicalPath("/assets/..%2f..%2f..%2fetc/passwd")).toBe("/etc/passwd");
    expect(canonicalPath("/%2e%2e/%2e%2e/etc/passwd")).toBe("/etc/passwd");
    expect(canonicalPath("/proofs/.")).toBe("/proofs");
    expect(canonicalPath("/%2561")).toBe("/%61"); // decoded once, never twice
    expect(canonicalPath("/%E0%A4%A")).toBeNull();
    expect(canonicalPath("/a%5cb")).toBe("/a\\b"); // a backslash is a plain character on the edge's Linux
    expect(routeOf("/market//")).toEqual({ kind: "front-page" });
    expect(routeOf("//market")).toEqual({ kind: "front-page" });
    expect(routeOf("/%61ssets/index-1.js")).toEqual({ kind: "front-file", file: "/assets/index-1.js" });
    expect(routeOf("/.well-known/..%2findex.html")).toEqual({ kind: "site", file: "/index.html" });
    expect(routeOf("/assets/..%2findex.html")).toEqual({ kind: "site", file: "/index.html" });
    expect(routeOf("/%61pi/health")).toEqual({ kind: "proxy", upstream: "api", path: "/api/health" });
    expect(routeOf("/api/..%2fproofs")).toEqual({ kind: "front-page" });
    expect(routeOf("/api/..%2fnowhere")).toEqual({ kind: "site", file: "/nowhere" });
    expect(routeOf("/%E0%A4%A")).toEqual({ kind: "bad-request" });
  });

  it("re-encodes a proxied path and reads a request target without taking // for a host", () => {
    expect(encodePath("/api/skills/a b/%/?#")).toBe("/api/skills/a%20b/%25/%3F%23");
    expect(encodePath("/api/fleet")).toBe("/api/fleet");
    expect(splitTarget("//market?x=1")).toEqual({ path: "//market", search: "?x=1" });
    expect(splitTarget("/api/fleet?owner=0.0.1")).toEqual({ path: "/api/fleet", search: "?owner=0.0.1" });
    expect(splitTarget("http://h/market?a")).toEqual({ path: "/market", search: "?a" });
    expect(splitTarget("*")).toBeNull();
  });

  it("never leaves the build folder (the second guard, behind the canonical path)", () => {
    expect(fileUnder("/srv/site", "/a/../../etc/passwd")).toBeNull();
    expect(fileUnder("/srv/site", "/../etc/passwd")).toBeNull();
    expect(fileUnder("/srv/site", "/x\0.js")).toBeNull();
    expect(fileUnder("/srv/site", "/a\\..\\..\\etc")).toBeNull();
    expect(fileUnder("/srv/site", "/app-assets/x.js")).toBe("/srv/site/app-assets/x.js");
    expect(fileUnder("/srv/site", "/%61.js")).toBe("/srv/site/%61.js"); // never decoded again
  });
});

describe("the same routes as the edge (ops/vps/Caddyfile.sealcell)", () => {
  const paths = (name: string): string[] => {
    const line = caddy.split("\n").find((l) => l.trim().startsWith(`@${name} path `));
    return line ? line.trim().split(/\s+/).slice(2) : [];
  };

  it("serves the same front pages and front files", () => {
    expect(paths("front_pages")).toEqual([...FRONT_PAGES]);
    expect(paths("front_files")).toEqual([...FRONT_FILES]);
    expect(caddy).toContain("handle @front_pages {");
    expect(caddy).toContain("handle @front_files {");
    expect(caddy).toMatch(/handle @front_pages \{[^}]*root \* \/srv\/front\n\t\trewrite \* \/index\.html\n\t\tfile_server/);
  });

  it("has every service prefix of the local server, and the redirect, the reports and the discovery files", () => {
    for (const r of SERVICE_ROUTES) expect(caddy, r.match).toContain(r.caddy);
    expect(caddy).toContain("redir /attacker /attacker/ 308");
    expect(caddy).toContain("handle_path /verify-reports/* {");
    expect(caddy).toContain("handle /.well-known/* {");
  });

  it("puts the common headers on Caddy's own error answers too (a 404, a 405, a 502)", () => {
    expect(caddy).toMatch(/handle_errors \{\n\t\theader \{\n\t\t\t-Server\n\t\t\tX-Content-Type-Options nosniff\n\t\t\tReferrer-Policy strict-origin-when-cross-origin\n\t\t\}\n\t\trespond "\{err\.status_code\} \{err\.status_text\}" \{err\.status_code\}\n\t\}/);
  });

  it("mounts both builds read-only into the edge", () => {
    const compose = readFileSync(join(ROOT, "ops", "vps", "compose.yaml"), "utf8");
    expect(compose).toContain("- ../../web/dist:/srv/site:ro");
    expect(compose).toContain("- ../../front/dist:/srv/front:ro");
  });
});

describe("the local server, on temporary builds", () => {
  let dir: string;
  let site: Server;
  let upstream: Server;
  let base: string;
  const seen: Array<{ url: string; headers: IncomingHttpHeaders }> = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "serve-site-"));
    const front = join(dir, "front");
    const web = join(dir, "web");
    mkdirSync(join(front, "assets"), { recursive: true });
    mkdirSync(join(front, "seal"), { recursive: true });
    mkdirSync(join(web, "app-assets"), { recursive: true });
    mkdirSync(join(web, ".well-known"), { recursive: true });
    writeFileSync(join(front, "index.html"), "FRONT");
    writeFileSync(join(front, "assets", "index-1.js"), "front js");
    writeFileSync(join(front, "seal", "favicon.png"), "png");
    writeFileSync(join(web, "index.html"), "EXPLORER");
    writeFileSync(join(web, "app-assets", "index-2.js"), "explorer js");
    writeFileSync(join(web, ".well-known", "ucp"), "{}");
    writeFileSync(join(dir, "secret.txt"), "outside");
    upstream = createServer((req, res) => {
      seen.push({ url: req.url ?? "", headers: req.headers });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ url: req.url }));
    });
    await new Promise<void>((ok) => upstream.listen(0, "127.0.0.1", ok));
    const p = (upstream.address() as AddressInfo).port;
    site = createSiteServer({ frontDist: front, siteDist: web, ports: { api: p, attacker: p, "demo-runner": p, faucet: p } });
    await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((ok) => site.close(ok));
    await new Promise((ok) => upstream.close(ok));
    rmSync(dir, { recursive: true, force: true });
  });

  /** A request sent byte for byte (fetch would resolve `%2e%2e` and `//` itself before sending). */
  const raw = (path: string, method = "GET") =>
    new Promise<{ status: number; body: string; csp: string | undefined }>((ok, fail) => {
      const u = new URL(base);
      const r = request({ host: u.hostname, port: u.port, path, method }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => ok({ status: res.statusCode ?? 0, body, csp: res.headers["content-security-policy"] as string | undefined }));
      });
      r.on("error", fail);
      r.end();
    });

  const get = async (path: string, init?: RequestInit) => {
    const r = await fetch(base + path, { redirect: "manual", ...init });
    return { status: r.status, body: await r.text(), csp: r.headers.get("content-security-policy"), type: r.headers.get("content-type"), headers: r.headers };
  };

  it("answers /, /market, /technology and the proof pages with the front, every other page with the explorer, both under the site's policy", async () => {
    for (const p of ["/", "/?demo=1", "/market", "/market/", "/technology", "/technology/?demo=1", "/proofs", "/skills/video-cut", "/agents/dca-1?owner=0.0.7019100&demo=1", "/measurement"]) {
      const r = await get(p);
      expect([p, r.status, r.body, r.csp]).toEqual([p, 200, "FRONT", SITE_CSP]);
      expect(r.type).toBe("text/html; charset=utf-8");
    }
    for (const p of ["/nowhere", "/proofsx", "/index.html"]) {
      const r = await get(p);
      expect([p, r.status, r.body, r.csp]).toEqual([p, 200, "EXPLORER", SITE_CSP]);
    }
    expect(await get("/assets/index-1.js")).toMatchObject({ status: 200, body: "front js", csp: SITE_CSP, type: "text/javascript; charset=utf-8" });
    expect(await get("/app-assets/index-2.js")).toMatchObject({ status: 200, body: "explorer js", csp: SITE_CSP });
    expect(await get("/seal/favicon.png")).toMatchObject({ status: 200, type: "image/png" });
    // a missing front file is a 404, never the landing
    expect(await get("/assets/missing.js")).toMatchObject({ status: 404, csp: SITE_CSP });
    const r = await get("/proofs");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  it("serves the discovery files without fallback and without the page policy", async () => {
    expect(await get("/.well-known/ucp")).toMatchObject({ status: 200, body: "{}", type: "application/json", csp: null });
    expect(await get("/.well-known/nope")).toMatchObject({ status: 404, csp: null });
    expect(await get("/verify-reports/x.json")).toMatchObject({ status: 404 });
  });

  it("proxies the services with their prefixes, the query kept, one X-Forwarded-For and no policy header added", async () => {
    seen.length = 0;
    expect(JSON.parse((await get("/api/fleet?owner=0.0.1")).body)).toEqual({ url: "/api/fleet?owner=0.0.1" });
    expect(JSON.parse((await get("/demo-runner/run")).body)).toEqual({ url: "/run" });
    expect(JSON.parse((await get("/attacker/feed?run=1")).body)).toEqual({ url: "/feed?run=1" });
    expect(JSON.parse((await get("/api/demo-credit", { method: "POST", body: "{}", headers: { "X-Forwarded-For": "6.6.6.6", "X-Real-IP": "6.6.6.6", Forwarded: "for=6.6.6.6" } })).body)).toEqual({ url: "/" });
    const last = seen.at(-1)!;
    expect(last.headers["x-forwarded-for"]).toBe("127.0.0.1");
    expect(last.headers["x-real-ip"]).toBeUndefined();
    expect(last.headers["forwarded"]).toBeUndefined();
    expect((await get("/api/health")).csp).toBeNull();
    expect(await get("/attacker")).toMatchObject({ status: 308 });
  });

  it("answers paths that are not canonical as the edge does, every page under the site's policy", async () => {
    expect(await raw("/market//")).toEqual({ status: 200, body: "FRONT", csp: SITE_CSP });
    expect(await raw("//market")).toEqual({ status: 200, body: "FRONT", csp: SITE_CSP });
    expect(await raw("/%61ssets/index-1.js")).toEqual({ status: 200, body: "front js", csp: SITE_CSP });
    expect(await raw("/.well-known/..%2findex.html")).toEqual({ status: 200, body: "EXPLORER", csp: SITE_CSP });
    expect(await raw("/assets/..%2findex.html")).toEqual({ status: 200, body: "EXPLORER", csp: SITE_CSP });
    expect(JSON.parse((await raw("/%61pi/x%20y?q=1")).body)).toEqual({ url: "/api/x%20y?q=1" });
    // what the edge's Caddy answered for the same raw paths (ops/vps/README.md, checked in its container)
    expect(await raw("/proofs%00")).toEqual({ status: 200, body: "EXPLORER", csp: SITE_CSP });
    expect(await raw("/proofs%5c")).toEqual({ status: 200, body: "EXPLORER", csp: SITE_CSP });
    expect(await raw("/assets/x%00.js")).toMatchObject({ status: 400 });
    expect(await raw("/%E0%A4%A")).toMatchObject({ status: 400 });
  });

  it("refuses a write to the static files and never serves a file out of the build", async () => {
    expect(await get("/proofs", { method: "POST", body: "x" })).toMatchObject({ status: 405 });
    expect(await raw("/market", "POST")).toMatchObject({ status: 405, csp: SITE_CSP });
    expect(await raw("/assets/index-1.js", "POST")).toMatchObject({ status: 405 });
    expect(await raw("/assets/missing.js", "POST")).toMatchObject({ status: 404 }); // missing first, as file_server
    expect(await raw("/.well-known/nope", "POST")).toMatchObject({ status: 404, csp: undefined });
    // secret.txt sits next to the builds: every escape lands on /secret.txt, which the explorer does not have
    for (const p of ["/assets/..%2f..%2fsecret.txt", "/..%2fsecret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt", "/.well-known/..%2f..%2fsecret.txt"]) {
      expect(await raw(p), p).toEqual({ status: 200, body: "EXPLORER", csp: SITE_CSP });
    }
  });
});
