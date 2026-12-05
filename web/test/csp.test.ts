/**
 * Red team, goal 2, "What remains" 1: the site's Content-Security-Policy. One list (`web/csp.ts`):
 * the VPS's Caddyfile sends it on the site's blocks only (Florent's front and the explorer, one
 * origin; `scripts/serve-site.ts` does the same locally), `vite preview` sends the same header (the
 * browser check runs under it), and the built page carries it as a meta tag. No `unsafe-eval`, no
 * `unsafe-inline`, no wildcard, no bare scheme but `data:` images; zod's compiled parsers are off (they probe eval).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HEDERA_TESTNET, PUBLIC_RELAYS } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { globalConfig } from "zod/v4/core";
import { SITE_CSP, SITE_CSP_DIRECTIVES, SITE_CSP_META } from "../csp.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const caddy = readFileSync(join(ROOT, "ops", "vps", "Caddyfile.sealcell"), "utf8");

/** The text of the Caddy block that starts at `opener` (up to its matching brace). */
function block(text: string, opener: string): string {
  const start = text.indexOf(opener);
  if (start < 0) return "";
  let depth = 0;
  for (let i = text.indexOf("{", start); i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return "";
}

describe("the site's Content-Security-Policy", () => {
  it("has no unsafe-eval, no unsafe-inline, no wildcard, no plain http origin, and no bare scheme but data: images", () => {
    for (const [name, sources] of SITE_CSP_DIRECTIVES) {
      for (const source of sources) {
        // the one bare scheme: data: images (the front's pixel titles in browsers without a paint worklet, 5/12)
        if (name === "img-src" && source === "data:") continue;
        expect(source, name).not.toMatch(/unsafe-|\*|^[a-z][a-z0-9+.-]*:$|^http:/i);
        expect(source === "'self'" || source === "'none'" || /^https:\/\/[a-z0-9.-]+$/.test(source), `${name} ${source}`).toBe(true);
      }
    }
    expect(SITE_CSP_DIRECTIVES.find(([name]) => name === "img-src")![1]).toEqual(["'self'", "data:"]);
    expect(SITE_CSP).toContain("default-src 'self'");
    expect(SITE_CSP).toContain("script-src 'self';");
    expect(SITE_CSP).toContain("object-src 'none'");
    expect(SITE_CSP).toContain("base-uri 'none'");
    expect(SITE_CSP).toContain("frame-ancestors 'none'");
  });

  it("lets the browser ask the two public relays and the testnet mirror node (the Publish page's wallet), and nothing else outside the site", () => {
    const connect = SITE_CSP_DIRECTIVES.find(([name]) => name === "connect-src")![1];
    expect(connect).toEqual(["'self'", ...PUBLIC_RELAYS.map((r) => new URL(typeof r === "string" ? r : r.url).origin), new URL(HEDERA_TESTNET.mirrorNodeUrl).origin]);
    expect(connect).toEqual(["'self'", "https://testnet.hashio.io", "https://296.rpc.thirdweb.com", "https://testnet.mirrornode.hedera.com"]);
    const others = SITE_CSP_DIRECTIVES.filter(([name]) => name !== "connect-src" && name !== "img-src").flatMap(([, sources]) => sources);
    expect(others.every((s) => s === "'self'" || s === "'none'")).toBe(true);
    // images: the site's own, or data: drawn in the page (never another origin)
    expect(SITE_CSP_DIRECTIVES.find(([name]) => name === "img-src")![1]).toEqual(["'self'", "data:"]);
  });

  it("the Caddyfile sends exactly SITE_CSP, once, on both apps' blocks (front and explorer) and not on the attacker page's nor the services'", () => {
    const line = `header Content-Security-Policy "${SITE_CSP}"`;
    expect(caddy.split(line).length - 1).toBe(1);
    expect(caddy.match(/Content-Security-Policy/g)?.length).toBe(2); // the header, and the comment that names it
    // written once, in a snippet that the three static blocks of the site import
    expect(block(caddy, "(site_csp) {")).toContain(line);
    expect(caddy.match(/^\t\timport site_csp$/gm)?.length).toBe(3);
    const explorer = block(caddy, "\n\thandle {");
    expect(explorer).toContain("import site_csp");
    expect(explorer).toContain("try_files {path} /index.html");
    expect(block(caddy, "handle @front_pages {")).toContain("import site_csp");
    expect(block(caddy, "handle @front_files {")).toContain("import site_csp");
    for (const service of ["handle_path /attacker/*", "handle /api/*", "handle /api/demo-credit", "handle /collect/*", "handle_path /demo-runner/*", "handle /faucet {", "handle_path /faucet/*", "handle /.well-known/*"]) {
      const b = block(caddy, service);
      expect(b, service).not.toBe("");
      expect(b, service).not.toContain("Content-Security-Policy");
      expect(b, service).not.toContain("site_csp");
    }
  });

  it("the meta fallback is the same policy without frame-ancestors (ignored in a meta tag)", () => {
    expect(SITE_CSP_META).not.toContain("frame-ancestors");
    expect(SITE_CSP.startsWith(SITE_CSP_META)).toBe(true);
    const vite = readFileSync(join(ROOT, "web", "vite.config.ts"), "utf8");
    expect(vite).toContain('preview: { headers: { "Content-Security-Policy": SITE_CSP } }');
    expect(vite).toContain('apply: "build"');
  });

  it("zod's compiled parsers are off before anything parses (they probe new Function, which the policy refuses)", async () => {
    const main = readFileSync(join(ROOT, "web", "src", "main.tsx"), "utf8");
    const imports = main.split("\n").filter((l) => l.startsWith("import "));
    expect(imports[0]).toBe('import "./zodConfig.ts";');
    await import("../src/zodConfig.ts");
    expect(globalConfig.jitless).toBe(true);
  });
});
