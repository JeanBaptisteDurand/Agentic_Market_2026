// @vitest-environment node
/**
 * Optional: the local server (`scripts/serve-site.ts`) against the real edge. Runs the pinned Caddy
 * image of `ops/vps/compose.yaml` with `ops/vps/Caddyfile.sealcell` on the same two temporary builds
 * (`--network none`, everything mounted read-only, the container removed after), sends both the same
 * raw requests, and compares the status, the body, and the CSP, nosniff and Server headers. The
 * services are left out (no network in the container). Skipped unless `SITE_EDGE_PARITY=1` and the
 * image is already on this machine (it is never pulled here):
 *
 *   SITE_EDGE_PARITY=1 pnpm --filter @am/web exec vitest run test/edgeParity.test.ts
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSiteServer } from "../scripts/serve-site.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const IMAGE = /image:\s*(caddy:[^\s]+)/.exec(readFileSync(join(ROOT, "ops", "vps", "compose.yaml"), "utf8"))?.[1] ?? "";
const imageHere = (() => {
  if (process.env.SITE_EDGE_PARITY !== "1" || IMAGE === "") return false;
  try {
    execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** The requests, byte for byte: the canonical paths, the ones that are not, the writes. */
const REQUESTS: Array<[string, string]> = [
  ...["/", "/market", "/market/", "/MARKET", "/market//", "//market", "/market/.", "/technology", "/technology/", "/TECHNOLOGY", "/technology/x", "/proofs", "/proofs/", "/skills/video-cut", "/agents/dca-1?owner=0.0.1", "/nowhere", "/index.html", "/favicon.svg"].map((p) => ["GET", p] as [string, string]),
  ...["/app-assets", "/app-assets/", "/app-assets/x.js", "/assets", "/assets/", "/assets/index-1.js", "/assets/missing.js", "/seal", "/seal/", "/seal/favicon.png", "/%61ssets/index-1.js", "/%61ssets/missing.js"].map((p) => ["GET", p] as [string, string]),
  ...["/.well-known/..%2findex.html", "/assets/..%2findex.html", "/assets/..%2f..%2fsecret.txt", "/..%2fsecret.txt", "/.well-known/ucp", "/.well-known/nope", "/.well-known/", "/verify-reports/x.json", "/attacker"].map((p) => ["GET", p] as [string, string]),
  ...["/proofs%5c", "/proofs%00", "/assets/x%00.js", "/.well-known/x%00"].map((p) => ["GET", p] as [string, string]),
  ["POST", "/market"],
  ["POST", "/technology"],
  ["POST", "/proofs"],
  ["POST", "/assets/index-1.js"],
  ["POST", "/assets/x.js"],
  ["POST", "/.well-known/nope"],
];

type Answer = { status: number; body: string; csp: boolean; nosniff: boolean; server: boolean; location: string | null };

function parse(rawAnswer: string): Answer {
  const split = rawAnswer.indexOf("\r\n\r\n");
  const head = rawAnswer.slice(0, split).split("\r\n");
  const headers = new Map(head.slice(1).map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 1).trim()]));
  return {
    status: Number(head[0]?.split(" ")[1]),
    body: rawAnswer.slice(split + 4),
    csp: headers.has("content-security-policy"),
    nosniff: headers.get("x-content-type-options") === "nosniff",
    server: headers.has("server"),
    location: headers.get("location") ?? null,
  };
}

describe.skipIf(!imageHere)("the local server answers as the edge's Caddy (optional, Docker)", () => {
  let dir: string;
  let site: Server;
  let port: number;
  const name = `site-edge-parity-${process.pid}`;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "edge-parity-"));
    const front = join(dir, "front");
    const web = join(dir, "web");
    for (const d of [join(front, "assets"), join(front, "seal"), join(web, "app-assets"), join(web, ".well-known")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(front, "index.html"), "FRONT");
    writeFileSync(join(front, "assets", "index-1.js"), "front js");
    writeFileSync(join(front, "seal", "favicon.png"), "png");
    writeFileSync(join(web, "index.html"), "EXPLORER");
    writeFileSync(join(web, "favicon.svg"), "<svg/>");
    writeFileSync(join(web, "app-assets", "x.js"), "explorer js");
    writeFileSync(join(web, ".well-known", "ucp"), "{}");
    writeFileSync(join(dir, "secret.txt"), "outside");
    execFileSync("docker", ["run", "-d", "--rm", "--name", name, "--network", "none", "-v", `${join(ROOT, "ops", "vps", "Caddyfile.sealcell")}:/etc/caddy/Caddyfile:ro`, "-v", `${web}:/srv/site:ro`, "-v", `${front}:/srv/front:ro`, IMAGE, "caddy", "run", "--config", "/etc/caddy/Caddyfile"], { stdio: "ignore" });
    for (let i = 0; i < 50; i++) {
      try {
        execFileSync("docker", ["exec", name, "nc", "-z", "127.0.0.1", "8080"], { stdio: "ignore" });
        break;
      } catch {
        await new Promise((ok) => setTimeout(ok, 100));
      }
    }
    site = createSiteServer({ frontDist: front, siteDist: web, ports: { api: 1, attacker: 1, "demo-runner": 1, faucet: 1 } });
    await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
    port = (site.address() as AddressInfo).port;
  }, 30_000);

  afterAll(async () => {
    try {
      execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    } catch {
      // already gone
    }
    if (site) await new Promise((ok) => site.close(ok));
    rmSync(dir, { recursive: true, force: true });
  });

  const edge = (method: string, path: string): Answer =>
    parse(execFileSync("docker", ["exec", name, "sh", "-c", 'printf "%s %s HTTP/1.1\\r\\nHost: x\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n" "$0" "$1" | nc 127.0.0.1 8080', method, path], { encoding: "utf8" }));

  const local = (method: string, path: string) =>
    new Promise<Answer>((ok, fail) => {
      const r = request({ host: "127.0.0.1", port, path, method, headers: { Host: "x", Connection: "close", "Content-Length": "0" } }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => ok({ status: res.statusCode ?? 0, body, csp: "content-security-policy" in res.headers, nosniff: res.headers["x-content-type-options"] === "nosniff", server: "server" in res.headers, location: (res.headers.location as string | undefined) ?? null }));
      });
      r.on("error", fail);
      r.end();
    });

  it("gives the same status, body and headers for every request", async () => {
    for (const [method, path] of REQUESTS) expect(await local(method, path), `${method} ${path}`).toEqual(edge(method, path));
  }, 60_000);
});
