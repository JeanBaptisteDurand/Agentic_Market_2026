/**
 * The site check in a real browser (web/README.md, "How to check the site"): every page, at
 * 1440 px and 390 px, light and dark, in demo mode (`?demo=1`) and in its "not deployed yet"
 * state. For each: a full-page screenshot, the console, any request to another origin, any
 * horizontal overflow, axe (WCAG 2.1 A and AA, plus best practices), the layout shift, and (at
 * 1440 px, light) a walk of every tab stop for its focus ring and its name.
 *
 *   node web/scripts/check-site.ts <screenshots folder, outside the repository>
 *
 * Since the one site (December 5), `/` and `/market` are Florent's front (`front/dist`) and every
 * other page the explorer's: the check opens both apps on one origin, as the edge serves them.
 *
 * Needs both builds served with their proxies by `pnpm --filter @am/web site`
 * (`scripts/serve-site.ts`: the edge's routes and its CSP header; `vite preview` serves the
 * explorer alone, without the front), and `playwright-core` and
 * `axe-core` installed in a folder of their own, given as `SITE_CHECK_TOOLS` (they are not
 * dependencies of the site). `SITE_URL` (default http://localhost:4173), `ONLY` (a regular
 * expression on the page names), `CHROME_PATH` (a Chromium; default: Playwright's own).
 *
 * Strict mode (`STRICT=1`, red team goal 2): every page must arrive with the site's
 * Content-Security-Policy header (`web/csp.ts`, which `scripts/serve-site.ts`, `vite preview` and the VPS's Caddyfile send),
 * and on the Proofs page the "Ask EnclaveRegistry" button is pressed, so that the browser's call
 * to the public relay runs under the policy (that one request to a relay of `connect-src` is then
 * expected; it is read-only). In every mode, a policy violation is a finding: the browser reports it
 * as a console error ("… violates the following Content Security Policy directive …"), and the page
 * as a `securitypolicyviolation` event.
 *
 * Every answer of 400 or more is reported with its URL, except two expected ones: a `503` from
 * the indexer (`/api/...`) before anything is deployed, and the `404` of the measurement file
 * before it is published (the browser logs both as "Failed to load resource"; our code logs
 * nothing). A missing script, font or route is reported. Exit code 1 when anything is found.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const BASE = process.env.SITE_URL ?? "http://localhost:4173";
const STRICT = process.env.STRICT === "1";
const OWNER = "0.0.7019100";
/**
 * The owner whose real agents the non-demo agent page shows (`SITE_CHECK_OWNER`, a Hedera account id):
 * the demo pages keep the example owner above, which only the demo data knows.
 */
const LIVE_OWNER = liveOwner(process.env["SITE_CHECK_OWNER"]);

export function liveOwner(value: string | undefined): string {
  if (value === undefined || value === "") return OWNER;
  if (!/^0\.0\.[0-9]{1,15}$/.test(value)) throw new Error("SITE_CHECK_OWNER must be a Hedera account id such as 0.0.1234");
  return value;
}
/** Florent's front (`front/dist`), served at `/` and `/market` on the same origin: its findings go to the front's lane. */
export const FRONT_PAGES: Array<[string, string]> = [
  ["front-landing", "/"],
  ["front-market", "/market"],
];
const PAGES: Array<[string, string]> = [
  ...FRONT_PAGES,
  ["demo-proofs", "/proofs?demo=1"],
  ["demo-skills", "/skills?demo=1"],
  ["demo-skill-verified", "/skills/video-cut?demo=1"],
  ["demo-skill-flagged", "/skills/trapped-demo?demo=1"],
  ["demo-skill-missing", "/skills/nope?demo=1"],
  ["demo-agents", "/agents?demo=1"],
  ["demo-agent-dca", `/agents/dca-1?owner=${OWNER}&demo=1`],
  ["demo-agent-order", `/agents/order-1?owner=${OWNER}&demo=1`],
  ["demo-agent-sentinel", `/agents/sentinel-1?owner=${OWNER}&demo=1`],
  ["demo-agent-noowner", "/agents/dca-1?demo=1"],
  ["demo-templates", "/templates?demo=1"],
  ["demo-data-seller", "/data-seller?demo=1"],
  ["demo-inference", "/inference?demo=1"],
  ["demo-trapped", "/trapped?demo=1"],
  ["demo-measurement", "/measurement?demo=1"],
  ["demo-404", "/nowhere?demo=1"],
  ["nd-proofs", "/proofs"],
  ["nd-skills", "/skills"],
  ["nd-skill", "/skills/video-cut"],
  ["nd-agents", "/agents"],
  ["nd-agent", `/agents/dca-1?owner=${LIVE_OWNER}`],
  ["nd-templates", "/templates"],
  ["nd-data-seller", "/data-seller"],
  ["nd-inference", "/inference"],
  ["nd-trapped", "/trapped"],
  ["nd-measurement", "/measurement"],
];
const VIEWS: Array<[string, { width: number; height: number }]> = [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 390, height: 844 }],
];
const THEMES = ["light", "dark"] as const;
const MEASUREMENT = "/measurement/results.json";
/** The two answers expected before deployment; any other answer of 400 or more is a finding. */
export function expectedFailure(url: string, status: number): boolean {
  const path = new URL(url).pathname;
  return (status === 503 && path.startsWith("/api/")) || (status === 404 && path === MEASUREMENT);
}
/** The browser's own line for a failed answer: reported (with its URL) by the response handler instead. */
const RESOURCE_LINE = /^Failed to load resource: the server responded with a status of \d{3}\b/;

type Entry = { page: string; view: string; theme: string; issues: string[]; tabStops?: number };

async function main(): Promise<number> {
  const out = process.argv[2];
  const tools = process.env.SITE_CHECK_TOOLS;
  if (!out || !tools) {
    console.error("usage: SITE_CHECK_TOOLS=<folder with playwright-core and axe-core> node web/scripts/check-site.ts <screenshots folder>");
    return 2;
  }
  mkdirSync(out, { recursive: true });
  const req = createRequire(join(resolve(tools), "package.json"));
  // Loaded from the tools folder: not a dependency of the site, so typed loosely here.
  const { chromium } = req("playwright-core") as { chromium: any };
  const axeSource = readFileSync(req.resolve("axe-core/axe.min.js"), "utf8");
  const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
  // the relays the policy lets the Proofs page ask (strict mode presses its button)
  const { SITE_CSP_DIRECTIVES } = await import("../csp.ts");
  const relays = new Set((SITE_CSP_DIRECTIVES.find(([name]) => name === "connect-src")?.[1] ?? []).filter((s) => s.startsWith("https://")));

  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const report: Entry[] = [];
  for (const [name, path] of PAGES) {
    if (only && !only.test(name)) continue;
    for (const [view, viewport] of VIEWS) {
      for (const theme of THEMES) {
        const context = await browser.newContext({ viewport, colorScheme: theme, isMobile: view === "phone", hasTouch: view === "phone" });
        const page = await context.newPage();
        const entry: Entry = { page: name, view, theme, issues: [] };
        page.on("console", (m: { type(): string; text(): string }) => {
          if ((m.type() === "error" || m.type() === "warning") && !RESOURCE_LINE.test(m.text())) entry.issues.push(`console ${m.type()}: ${m.text()}`);
        });
        page.on("response", (r: { url(): string; status(): number }) => {
          if (r.status() >= 400 && !expectedFailure(r.url(), r.status())) entry.issues.push(`answer ${r.status()}: ${r.url()}`);
        });
        page.on("requestfailed", (r: { url(): string; failure(): { errorText: string } | null }) => {
          const reason = r.failure()?.errorText ?? "?";
          // net::ERR_ABORTED is the page cancelling its own fetch (a poll replaced, a page left): not a failure
          if (reason === "net::ERR_ABORTED") return;
          entry.issues.push(`request failed: ${r.url()} (${reason})`);
        });
        page.on("pageerror", (e: Error) => entry.issues.push(`page error: ${e.message}`));
        let askedRelay = false;
        page.on("request", (r: { url(): string }) => {
          const url = new URL(r.url());
          if (askedRelay && relays.has(url.origin)) return; // the Proofs page's own check, pressed below
          if (url.origin !== new URL(BASE).origin && url.protocol !== "data:") entry.issues.push(`request to another origin: ${r.url()}`);
        });
        await page.addInitScript(() => {
          const w = window as unknown as { __shift: number; __csp: string[] };
          w.__csp = [];
          document.addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.effectiveDirective} refused ${e.blockedURI || "(inline)"}${e.sourceFile ? ` from ${e.sourceFile}:${e.lineNumber}` : ""}`));
          w.__shift = 0;
          new PerformanceObserver((list) => {
            for (const e of list.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean }>) if (!e.hadRecentInput) w.__shift += e.value;
          }).observe({ type: "layout-shift", buffered: true });
        });
        const response: { allHeaders(): Promise<Record<string, string>> } | null = await page.goto(BASE + path, { waitUntil: "networkidle" });
        await page.waitForTimeout(2900); // the seals draw for up to 2.9 s
        if (STRICT) {
          const header = (await response?.allHeaders())?.["content-security-policy"];
          if (!header) entry.issues.push("no Content-Security-Policy header on the page (strict mode)");
          const ask = page.getByRole("button", { name: "Ask EnclaveRegistry" });
          if (name.includes("proofs") && (await ask.count()) > 0) {
            askedRelay = true;
            const asked = page.waitForRequest((r: { url(): string }) => relays.has(new URL(r.url()).origin), { timeout: 15_000 }).catch(() => null);
            await ask.first().click();
            if ((await asked) === null) entry.issues.push("strict mode: the Proofs page's button sent nothing to a public relay");
            await page.getByRole("status").filter({ hasText: /contract answered|relay|not|failed|Hedera/i }).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
          }
        }

        const violations: string[] = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
        for (const v of violations) entry.issues.push(`CSP violation: ${v}`);
        const shift: number = await page.evaluate(() => (window as unknown as { __shift: number }).__shift);
        if (shift > 0.1) entry.issues.push(`layout shift ${shift.toFixed(3)} (over 0.1)`);
        const overflow: string[] = await page.evaluate(() => {
          const vw = document.documentElement.clientWidth;
          const found: string[] = [];
          if (document.documentElement.scrollWidth > vw) found.push(`page ${document.documentElement.scrollWidth} px wide for ${vw}`);
          const scrolls = (el: Element): boolean => {
            for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (["auto", "scroll", "hidden"].includes(getComputedStyle(p).overflowX)) return true;
            return false;
          };
          for (const el of document.querySelectorAll("body *")) {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5) && !scrolls(el) && !el.classList.contains("sr-only")) found.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? "").slice(0, 40)}"`);
          }
          return found.slice(0, 8);
        });
        for (const o of overflow) entry.issues.push(`overflow: ${o}`);
        // evaluated through the browser's debugging protocol, not as an inline <script>: the site's CSP refuses inline scripts
        await page.evaluate(axeSource);
        const axe: string[] = await page.evaluate(async () => {
          const run = (window as unknown as { axe: { run(d: Document, o: unknown): Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[] }> }> }> } }).axe;
          const r = await run.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } });
          return r.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
        });
        for (const a of axe) entry.issues.push(`axe ${a}`);

        if (view === "desktop" && theme === "light") {
          // Each stop is marked on the element itself, so that two alike buttons (every copy button
          // starts with the same HTML) are two stops; the walk ends when focus leaves the page or
          // comes back to a marked element.
          let stops = 0;
          for (let i = 0; i < 500; i++) {
            await page.keyboard.press("Tab");
            const stop: { key: string; name: string; ring: boolean } | "again" | null = await page.evaluate(() => {
              const el = document.activeElement as HTMLElement | null;
              if (!el || el === document.body || el === document.documentElement) return null;
              if (el.hasAttribute("data-tab-walk")) return "again";
              el.setAttribute("data-tab-walk", "");
              const s = getComputedStyle(el);
              const labels = (el as HTMLInputElement).labels;
              const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || (labels && labels[0]?.textContent) || "").trim();
              return { key: el.outerHTML.slice(0, 120), name, ring: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 };
            });
            if (stop === null || stop === "again") break;
            stops++;
            if (!stop.ring) entry.issues.push(`no focus ring: "${stop.name.slice(0, 40)}"`);
            if (!stop.name) entry.issues.push(`no name: ${stop.key}`);
            if (i === 499) entry.issues.push("tab walk: over 500 stops, not finished");
          }
          entry.tabStops = stops;
        }
        await page.screenshot({ path: join(out, `${name}-${view}-${theme}.png`), fullPage: true });
        report.push(entry);
        await context.close();
      }
    }
  }
  await browser.close();
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 1));
  let bad = 0;
  for (const e of report) {
    console.log(`${e.issues.length ? "!!" : "ok"} ${e.page}${FRONT_PAGES.some(([n]) => n === e.page) ? " (front)" : ""} ${e.view} ${e.theme}${e.tabStops !== undefined ? ` (${e.tabStops} tab stops)` : ""}`);
    for (const i of e.issues) console.log(`   ${i}`);
    if (e.issues.length) bad++;
  }
  console.log(`${report.length - bad} of ${report.length} views clean; screenshots in ${out}`);
  return bad ? 1 : 0;
}

// Run only as a script (the test imports `expectedFailure`).
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main();
