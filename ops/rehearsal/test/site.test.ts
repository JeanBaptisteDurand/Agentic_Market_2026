/**
 * The local stand-in of the VPS's Caddy for the strict site check (`ops/rehearsal/src/site.ts`):
 * the policy is the Caddyfile's own line (and so `web/csp.ts`'s SITE_CSP), sent on the site's block
 * only; the routes follow the Caddyfile's `handle` order; no file outside the built site is served;
 * upstreams on this machine only. Real HTTP on 127.0.0.1, a throwaway built site, fake upstreams.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SITE_CSP } from "../../../web/csp.ts";
import { caddyfileCsp, cspFromCaddyfile, siteRoute, startSiteServer } from "../src/site.ts";
import { REPO_ROOT } from "../../test/helpers.ts";

const root = mkdtempSync(join(tmpdir(), "site-csp-"));
const dist = join(root, "dist");
let site: Awaited<ReturnType<typeof startSiteServer>>;
const upstreams: Server[] = [];
const seen: string[] = [];

async function upstream(name: string): Promise<string> {
  const server = createServer((req, res) => {
    seen.push(`${name} ${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "application/json", "content-security-policy": name === "attacker" ? "default-src 'none'" : "" });
    res.end(JSON.stringify({ upstream: name, path: req.url }));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  upstreams.push(server);
  const a = server.address();
  return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
}

beforeAll(async () => {
  mkdirSync(join(dist, "assets"), { recursive: true });
  mkdirSync(join(dist, ".well-known/agent-skills/video-cut"), { recursive: true });
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>site</title>");
  writeFileSync(join(dist, "assets/app.js"), "console.log(1)");
  writeFileSync(join(dist, ".well-known/ucp"), "{}");
  writeFileSync(join(dist, ".well-known/agent-skills/video-cut/SKILL.md"), "# skill");
  writeFileSync(join(root, "secret.txt"), "outside the site");
  mkdirSync(join(root, "reports"));
  writeFileSync(join(root, "reports/r1.json"), '{"report":1}');
  site = await startSiteServer({ root: dist, csp: caddyfileCsp(REPO_ROOT), upstreams: { api: await upstream("api"), attacker: await upstream("attacker"), demoRunner: await upstream("demo") }, verifyReports: join(root, "reports"), port: 0 });
});
afterAll(async () => {
  await site?.close();
  for (const s of upstreams) s.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the site served as the Caddyfile serves it", () => {
  it("reads the policy from the Caddyfile's one CSP line: exactly web/csp.ts's SITE_CSP", () => {
    expect(caddyfileCsp(REPO_ROOT)).toBe(SITE_CSP);
    expect(() => cspFromCaddyfile("handle {\n}\n")).toThrow(/exactly one/);
  });

  it("routes in the Caddyfile's order", () => {
    expect(siteRoute("/attacker")).toEqual({ kind: "redirect", location: "/attacker/" });
    expect(siteRoute("/api/health")).toEqual({ kind: "proxy", upstream: "api", path: "/api/health" });
    expect(siteRoute("/attacker/events")).toEqual({ kind: "proxy", upstream: "attacker", path: "/events" });
    expect(siteRoute("/collect/run-1")).toEqual({ kind: "proxy", upstream: "attacker", path: "/collect/run-1" });
    expect(siteRoute("/demo-runner/status")).toEqual({ kind: "proxy", upstream: "demoRunner", path: "/status" });
    expect(siteRoute("/.well-known/ucp")).toEqual({ kind: "well-known", path: "/.well-known/ucp" });
    expect(siteRoute("/agents/dca-1")).toEqual({ kind: "site", path: "/agents/dca-1" });
    // the faucet's handles: /api/demo-credit before /api/*, then /faucet and /faucet/* (prefix stripped)
    expect(siteRoute("/api/demo-credit")).toEqual({ kind: "faucet", path: "/" });
    expect(siteRoute("/api/demo-credits")).toEqual({ kind: "proxy", upstream: "api", path: "/api/demo-credits" });
    expect(siteRoute("/faucet")).toEqual({ kind: "faucet", path: "/" });
    expect(siteRoute("/faucet/served")).toEqual({ kind: "faucet", path: "/served" });
    expect(siteRoute("/verify-reports/r1.json")).toEqual({ kind: "verify-reports", path: "/r1.json" });
  });

  it("answers the faucet's routes with a 404 (no faucet here): never the indexer, never the SPA fallback", async () => {
    const before = seen.length;
    for (const [method, path] of [["POST", "/api/demo-credit"], ["POST", "/faucet"], ["GET", "/faucet/served"], ["GET", "/faucet/health"]] as const) {
      const r = await fetch(`${site.origin}${path}`, { method });
      expect(r.status, path).toBe(404);
      expect(r.headers.get("content-security-policy"), path).toBeNull();
      expect(await r.text(), path).not.toContain("<title>");
    }
    expect(seen.slice(before)).toEqual([]);
  });

  it("serves /verify-reports/* from the report folder only (404, no fallback, nothing outside it)", async () => {
    const r = await fetch(`${site.origin}/verify-reports/r1.json`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ report: 1 });
    for (const path of ["/verify-reports/none.json", "/verify-reports/..%2fsecret.txt", "/verify-reports/..%2fdist%2findex.html"]) {
      const missing = await fetch(`${site.origin}${path}`);
      expect(missing.status, path).toBe(404);
      const text = await missing.text();
      expect(text, path).not.toContain("<title>");
      expect(text, path).not.toContain("outside the site");
    }
  });

  it("sends the policy on the site's block (files and the SPA fallback), never on the attacker's proxied page", async () => {
    for (const path of ["/", "/agents/dca-1?owner=0.0.5", "/assets/app.js"]) {
      const r = await fetch(`${site.origin}${path}`);
      expect(r.status, path).toBe(200);
      expect(r.headers.get("content-security-policy"), path).toBe(SITE_CSP);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect((await fetch(`${site.origin}/assets/app.js`)).headers.get("content-type")).toMatch(/javascript/);
    expect(await (await fetch(`${site.origin}/agents/dca-1`)).text()).toContain("<title>site</title>");
    const attacker = await fetch(`${site.origin}/attacker/`);
    expect(attacker.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(await attacker.json()).toEqual({ upstream: "attacker", path: "/" });
  });

  it("proxies /api/* as is and strips /demo-runner, keeping the query", async () => {
    expect(await (await fetch(`${site.origin}/api/ledger?kind=revenue`)).json()).toEqual({ upstream: "api", path: "/api/ledger?kind=revenue" });
    expect(await (await fetch(`${site.origin}/demo-runner/status`)).json()).toEqual({ upstream: "demo", path: "/status" });
    expect((await fetch(`${site.origin}/attacker`, { redirect: "manual" })).status).toBe(308);
  });

  it("serves /.well-known files only (404, no fallback), with their types", async () => {
    const ucp = await fetch(`${site.origin}/.well-known/ucp`);
    expect(ucp.headers.get("content-type")).toBe("application/json");
    expect((await fetch(`${site.origin}/.well-known/agent-skills/video-cut/SKILL.md`)).headers.get("content-type")).toMatch(/text\/markdown/);
    const missing = await fetch(`${site.origin}/.well-known/nothing`);
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain("<title>");
  });

  it("never serves a file outside the built site", async () => {
    for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt", "/.well-known/..%2f..%2fsecret.txt"]) {
      const text = await (await fetch(`${site.origin}${path}`)).text();
      expect(text, path).not.toContain("outside the site");
    }
  });

  it("refuses an upstream that is not on this machine", async () => {
    await expect(startSiteServer({ root: dist, csp: SITE_CSP, upstreams: { api: "https://api.example", attacker: "http://127.0.0.1:1", demoRunner: "http://127.0.0.1:2" }, port: 0 })).rejects.toThrow(/not on this machine/);
  });
});
