/**
 * The front's check in a real browser, under the site's Content-Security-Policy (web/csp.ts, sent by `vite preview`
 * as a header and carried by the built page as a meta tag): `/`, `/chat` (the old `/market` is its alias) and `/technology`, at 1440 px and 390 px, with the live
 * data, the example data (`?demo=1`) and each forced state (`?api=`). For each view: every console error or
 * warning, every policy violation (`securitypolicyviolation`), every request to another origin, any horizontal
 * overflow, axe (WCAG 2.1 A and AA), and a full-page screenshot. On `/market`, the trapped skill is run through
 * the (fake) demo runner and its result must appear. `market-tour` opens `/market` as a first visit: the guided tour
 * (driver.js) must start by itself, walk every step to the end, then open again from the "Tour" button, close with
 * Escape and give the focus back to that button, all under the same policy. The other views mark the tour as seen.
 * Also: the working folder panel is opened and fed files; and one
 * question goes to the private AI, sealed in the page to a fake gateway (test/fakeGateway.ts) whose admission the
 * page reads from Hedera's public relays: those two relays are answered here by Playwright (`page.route`, nothing
 * leaves this machine), and the answer must come back with its receipt checked. In `market-write`, the browser's
 * folder picker is replaced by an in-memory folder (`showDirectoryPicker`, the Chrome and Edge API): the folder opens
 * to edit, the fake gateway proposes an `edit_file`, its change card is shown (a screenshot), Apply writes the change
 * into that in-memory folder, and the answer comes back with its receipts checked. In `market-code`, the chat works like
 * a coding assistant in a terminal: "/" opens the command menu (a screenshot), /help, /model, /agents and /launch answer
 * in the thread (a launch with no fleet host behind the fake demo runner says browser launches are closed),
 * then a question gets a plan, glob and grep rows (one compact row each, one expanded), a proposed edit applied, the
 * status line counting the sealed answers; Escape on a question waiting for the gateway stops it.
 *
 *   pnpm --filter @am/front build
 *   CHECK_TOOLS=<folder with playwright-core and axe-core> node front/check/check-front.ts <screenshots folder>
 *
 * It starts, on this machine, a fake indexer, demo runner and attacker that answer the API's real shapes
 * (front/test/fixtures.ts), then `vite preview` with its proxies pointed at them. Playwright and axe are not
 * dependencies of the front: install them in a folder of their own, for example
 *   npm install --prefix /tmp/front-check playwright-core@1.63.0 axe-core@4.11.0
 *   npx --prefix /tmp/front-check playwright-core install chromium-headless-shell
 * Exit code 1 when anything is found.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fleet, health, ledger, machines, skills } from "../test/fixtures.ts";
import { aiHealth, createFakeGateway, fakeRelayAnswer, type FakeGateway } from "../test/fakeGateway.ts";
import deployments from "../../deployments/hedera-testnet.json" with { type: "json" };

const FRONT = resolve(import.meta.dirname, "..");
/** CHECK_PORT_OFFSET=<n> moves every port by n, so two checks can run on one machine at once. */
const OFF = Number(process.env.CHECK_PORT_OFFSET ?? 0) || 0;
const PORTS = { api: 18788 + OFF, attacker: 18787 + OFF, runner: 18789 + OFF, site: 4321 + OFF };
const RUN = "0123456789abcdef0123456789abcdef";

const PAGES: Array<[string, string]> = [
  ["landing", "/"],
  ["market", "/chat"],
  ["landing-demo", "/?demo=1"],
  ["market-demo", "/chat?demo=1"],
  ["market-loading", "/chat?api=loading&demo=0"],
  ["market-empty", "/chat?api=empty&demo=0"],
  ["market-error", "/chat?api=error&demo=0"],
  ["market-tour", "/chat"],
  ["technology", "/technology"],
  ["technology-demo", "/technology?demo=1"],
  ["technology-error", "/technology?api=error&demo=0"],
  ["landing-empty", "/?api=empty&demo=0"],
  // the three argument chapters (src/sections/Args.tsx): a failed read, and the step scroller walked by the wheel
  ["landing-error", "/?api=error&demo=0"],
  ["landing-steps", "/"],
  // the private AI of the chat: the folder panel, a real sealed answer (fake gateway), and its forced states
  ["market-folder", "/chat?demo=0"],
  ["market-ai", "/chat?demo=0"],
  ["market-ai-thinking", "/chat?ai=thinking&demo=0"],
  ["market-ai-answer", "/chat?ai=answer&demo=0"],
  ["market-ai-error", "/chat?ai=error&demo=0"],
  // the folder Sealy may edit: a proposed change, applied by a click (an in-memory folder stands for the disk)
  ["market-write", "/chat?demo=0"],
  // the chat as a coding assistant in a terminal: the slash menu, commands, tool rows, the plan, the status line, Esc
  ["market-code", "/chat?demo=0"],
  // still positions of the landing (`?s=`, src/lib/clock.ts), for the screenshots of each chapter
  ["at-demo", "/?s=demo@0.02"],
  ["at-private-ai", "/?s=private-ai@0.45"],
  ["at-rules", "/?s=rules@0.45"],
  ["at-open-market", "/?s=open-market@0.45"],
  ["at-receipts", "/?s=live@0.5"],
  ["at-verify", "/?s=proof@0.45"],
  ["at-end", "/?s=end@0.9"],
];
/** The browser's own GPU messages (headless Chromium's GL driver), not the page's: listed apart, never a finding. */
const BROWSER_NOISE = /GL Driver Message|GPU stall due to ReadPixels/;
/** CHECK_PAGES=market,market-tour: only these views (by name), to check one page again. */
const ONLY = process.env.CHECK_PAGES ? process.env.CHECK_PAGES.split(",").map((x) => x.trim()) : null;
const VIEWS: Array<[string, { width: number; height: number }]> = [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 390, height: 844 }],
];

function json(res: import("node:http").ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** The public relays' origins (web/csp.ts `connect-src`): answered by the fake registry, never reached. */
const RELAYS = /^https:\/\/(?:testnet\.hashio\.io|296\.rpc\.thirdweb\.com)\//;
const REGISTRY = deployments.contracts.EnclaveRegistry.address;

/** The fake services, in the real shapes. The indexer lists the fake gateway as the admitted `inference` machine. */
function startFakes(gw: FakeGateway): Server[] {
  const listed = structuredClone(machines);
  (listed.registry as { address: string }).address = REGISTRY;
  const inference = listed.machines.find((m) => m.role === "inference");
  if (inference) inference.address = gw.address;
  const api = createServer((req, res) => {
    const url = req.url ?? "";
    if (url === "/api/machines") return json(res, 200, listed);
    if (url === "/api/skills") return json(res, 200, skills);
    if (url.startsWith("/api/ledger")) return json(res, 200, ledger);
    if (url === "/api/health") return json(res, 200, health);
    if (url.startsWith("/api/fleet")) return json(res, 200, fleet);
    if (url === "/api/templates") return json(res, 200, { updatedAt: new Date().toISOString(), templates: [{ id: "smart-dca", name: "Smart DCA+", sentence: "Buy 1 USDC of HBAR every day, within my caps", paysFor: "its AI decisions, 0.015 USDC each, via x402", protections: ["vault caps per token"], pricePerAction: "0.015", aiModel: "DeepSeek V4.1 Flash", liveAgentUrl: null }] });
    return json(res, 404, { error: "not-found", message: "No such route." });
  }).listen(PORTS.api, "127.0.0.1");
  let polls = 0;
  const runner = createServer((req, res) => {
    // the AI relay (services/demo-runner/src/ai.ts): status, a credit for one hash, the sealed bytes relayed
    if (req.url === "/ai/health") return json(res, 200, aiHealth(gw.address));
    if (req.url === "/health") return json(res, 200, { ok: true, configured: true, account: "0.0.11735547" });
    if (req.method === "POST" && (req.url === "/ai/credit" || req.url === "/ai/sealed")) {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        if (req.url === "/ai/credit") {
          void gw.credit(JSON.parse(body.toString("utf8")) as { bodySha256: string; sealedBytes: number }).then((c) => json(res, 200, c));
          return;
        }
        void gw.sealed(new Uint8Array(body)).then((r) => { res.writeHead(r.status, r.headers ?? {}); res.end(Buffer.from(r.body)); });
      });
      return;
    }
    if (req.method === "POST" && req.url === "/run") { polls = 0; return json(res, 202, { runId: RUN, status: "running", startedAt: new Date().toISOString() }); }
    if (req.url === `/run/${RUN}`) {
      polls++;
      return json(res, 200, polls < 2 ? { runId: RUN, status: "running" } : { runId: RUN, status: "done", result: { bytesLeaked: 0, delivered: false, reason: "network unreachable", attempted: true, markedValues: 3 }, paymentLink: "https://hashscan.io/testnet/transaction/0.0.7162784-1796428922-375975995" });
    }
    return json(res, 404, { error: "not found" });
  }).listen(PORTS.runner, "127.0.0.1");
  const attacker = createServer((req, res) => {
    if (req.url?.startsWith("/feed")) return json(res, 200, { marker: "SEALCELL_FAKE_KEY_", updatedAt: null, lastSeq: 0, count: 0, entries: [] });
    return json(res, 404, { error: "not found" });
  }).listen(PORTS.attacker, "127.0.0.1");
  return [api, runner, attacker];
}

/**
 * Runs in the page (Playwright `addInitScript`): `showDirectoryPicker` answers with an in-memory folder shaped like
 * `FileSystemDirectoryHandle` (the part src/ai/workspace.ts uses), whose files are the strings of `window.__fakeFolder`.
 */
function installFakeFolder() {
  type T = { [k: string]: string | T };
  const root: T = { "README.md": "# check\nA small project.\n", src: { "main.ts": "// TODO: return the answer\nexport const main = () => 42;\n" } };
  (window as unknown as { __fakeFolder: T }).__fakeFolder = root;
  const err = (name: string) => Object.assign(new Error(name), { name });
  const file = (t: T, n: string) => ({
    kind: "file", name: n,
    async getFile() { const v = t[n]; if (typeof v !== "string") throw err("NotFoundError"); return new File([v], n); },
    async createWritable() { let d = ""; return { write: async (x: string) => { d += x; }, close: async () => { t[n] = d; } }; },
  });
  const dir = (t: T, n: string): unknown => ({
    kind: "directory", name: n,
    async *values() { for (const [k, v] of Object.entries(t)) yield typeof v === "string" ? file(t, k) : dir(v, k); },
    async getDirectoryHandle(k: string, o?: { create?: boolean }) { if (t[k] === undefined) { if (!o?.create) throw err("NotFoundError"); t[k] = {}; } return dir(t[k] as T, k); },
    async getFileHandle(k: string, o?: { create?: boolean }) { if (t[k] === undefined) { if (!o?.create) throw err("NotFoundError"); t[k] = ""; } return file(t, k); },
    async removeEntry(k: string) { delete t[k]; },
  });
  (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () => dir(root, "check-project");
}

async function waitFor(url: string, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${url} did not answer`);
}

async function main() {
  const out = process.argv[2];
  const tools = process.env.CHECK_TOOLS;
  if (!out || !tools) {
    console.error("usage: CHECK_TOOLS=<folder with playwright-core and axe-core> node front/check/check-front.ts <screenshots folder>");
    process.exit(2);
  }
  mkdirSync(out, { recursive: true });
  const req = createRequire(join(resolve(tools), "package.json"));
  const { chromium } = req("playwright-core") as typeof import("playwright-core");
  const axeSource = readFileSync(req.resolve("axe-core/axe.min.js"), "utf8");

  const gw = await createFakeGateway({ answer: (body) => {
    const edits = Array.isArray(body.tools) && body.tools.some((t) => (t as { function?: { name?: string } }).function?.name === "edit_file");
    // market-code: a plan, glob and grep, then an edit, then the answer (the question names it)
    const question = String([...body.messages].reverse().find((m) => m.role === "user")?.content ?? "");
    if (edits && question.startsWith("Find the TODO")) {
      const fn = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
      const tools = body.messages.filter((m) => m.role === "tool").length;
      if (tools === 0) return { object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "I look for the TODO first.", tool_calls: [fn("p1", "update_plan", { steps: [{ text: "Find the TODO", status: "in_progress" }, { text: "Fix it", status: "pending" }] }), fn("g1", "glob", { pattern: "**/*.ts" }), fn("g2", "grep", { pattern: "TODO" })] }, finish_reason: "tool_calls" }] };
      if (tools === 3) return { object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [fn("p2", "update_plan", { steps: [{ text: "Find the TODO", status: "done" }, { text: "Fix it", status: "in_progress" }] }), fn("e2", "edit_file", { path: "src/main.ts", old_string: "// TODO: return the answer\n", new_string: "" })] }, finish_reason: "tool_calls" }] };
      return { object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "I removed the TODO from src/main.ts. Sealed answer from the fake gateway of the browser check." }, finish_reason: "stop" }] };
    }
    if (question.startsWith("Wait for me")) return new Promise<never>(() => {});
    // a writable folder: first an edit of main.ts proposed to the visitor, then the answer once they chose
    if (edits && body.messages.at(-1)?.role === "user") {
      return { object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "edit-1", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "src/main.ts", old_string: "() => 42", new_string: "() => 43" }) } }] }, finish_reason: "tool_calls" }] };
    }
    if (edits) return { object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: `I changed src/main.ts to return 43 (${String(body.messages.at(-1)?.content ?? "").includes('"applied":true') ? "you applied it" : "you skipped it"}). Sealed answer from the fake gateway of the browser check.` }, finish_reason: "stop" }] };
    return { object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: `Your folder holds ${String(body.messages[0]?.content ?? "").includes("=== main.ts") ? "src/main.ts, a small TypeScript entry point" : "nothing I can see"}. Sealed answer from the fake gateway of the browser check.` }, finish_reason: "stop" }] };
  } });
  const fakes = startFakes(gw);
  const preview = spawn("pnpm", ["exec", "vite", "preview", "--port", String(PORTS.site), "--strictPort"], {
    cwd: FRONT,
    env: { ...process.env, API_PORT: String(PORTS.api), ATTACKER_PORT: String(PORTS.attacker), DEMO_RUNNER_PORT: String(PORTS.runner) },
    stdio: "ignore",
  });
  const base = `http://localhost:${PORTS.site}`;
  const findings: string[] = [];
  try {
    await waitFor(`${base}/`);
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    for (const [vname, viewport] of VIEWS) {
      for (const [pname, path] of PAGES) {
        if (ONLY && !ONLY.includes(pname)) continue;
        const ctx = await browser.newContext({ viewport, reducedMotion: "no-preference" });
        const page = await ctx.newPage();
        // a loaded machine (several checks at once) can be slow: actions wait up to 90 s
        page.setDefaultTimeout(90_000);
        const issues: string[] = [];
        // the tour starts by itself on a first visit: every view but market-tour opens as a return visit
        if (pname !== "market-tour") await page.addInitScript(() => { try { localStorage.setItem("sealcell-tour-seen", "1"); } catch { /* none */ } });
        await page.addInitScript(() => {
          const w = window as unknown as { __csp: string[] };
          w.__csp = [];
          document.addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.effectiveDirective} refused ${e.blockedURI || "(inline)"}${e.sourceFile ? ` from ${e.sourceFile}:${e.lineNumber}` : ""}`));
        });
        const noise: string[] = [];
        page.on("console", (m) => {
          if (m.type() !== "error" && m.type() !== "warning") return;
          if (BROWSER_NOISE.test(m.text())) noise.push(m.text());
          else issues.push(`console ${m.type()}: ${m.text().slice(0, 300)}`);
        });
        page.on("pageerror", (e) => issues.push(`page error: ${e.message}`));
        // the public relays are answered here, on this machine, for the AI views only (the page reads the gateway's admission)
        const relayed = pname.startsWith("market-ai") || pname === "market-folder" || pname === "market-write" || pname === "market-code";
        // the folder picker of Chrome and Edge, answered by an in-memory folder (window.__fakeFolder) the page can write
        if (pname === "market-write" || pname === "market-code") await page.addInitScript(installFakeFolder);
        if (relayed) {
          await page.route(RELAYS, (route) => route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(fakeRelayAnswer(JSON.parse(route.request().postData() ?? "{}"), { registry: REGISTRY, address: gw.address, hpkeHex: gw.hpkeHex, admitted: true, expiresAt: Math.floor(Date.now() / 1000) + 86_400 })) }));
        }
        page.on("request", (r) => { const u = new URL(r.url()); if (u.origin !== base && !["data:", "blob:"].includes(u.protocol) && !(relayed && RELAYS.test(r.url()))) issues.push(`request to another origin: ${r.url()}`); });
        page.on("response", (r) => { if (r.status() >= 400) issues.push(`HTTP ${r.status()} ${r.url()}`); });
        const res = await page.goto(base + path, { waitUntil: "load" });
        if (!res?.headers()["content-security-policy"]?.includes("img-src 'self'")) issues.push("the page arrived without the site's Content-Security-Policy header");
        await page.waitForTimeout(2500);
        if (pname === "landing") await page.screenshot({ path: join(out, `landing-top-${vname}.png`) });
        // the landing: walk down every chapter, so that every title builds and every section reads its data
        if ((pname.startsWith("landing") && pname !== "landing-steps") || pname.startsWith("technology")) {
          const h = await page.evaluate(() => document.documentElement.scrollHeight);
          for (let y = 0; y < h; y += Math.round(viewport.height * 0.7)) { await page.mouse.wheel(0, viewport.height * 0.7); await page.waitForTimeout(220); }
          await page.waitForTimeout(1200);
        }
        // the step scroller (src/lib/steps.ts): one wheel notch, one stop, all the way down; the pointer rests where the
        // argument chapters put their text and sheet, so the wheel over them must move the page too. Every chapter
        // must hold the middle of the screen at least once, and the walk must reach the bottom. On the two schemas
        // (The fix, Built for Hedera), a notch plays the schema's next step instead (6/12): that counts as progress.
        if (pname === "landing-steps") {
          const all: string[] = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("[data-chapter]")).map((c) => c.id));
          const seen = new Set<string>();
          const overArg = new Set<string>();
          const schemaSteps = () => page.evaluate(() => `${document.getElementById("demo")?.dataset.step}|${document.getElementById("hedera")?.dataset.step}`);
          let stuck = 0;
          for (let i = 0; i < 160 && stuck < 3; i++) {
            const before = await page.evaluate(() => window.scrollY);
            const stepsBefore = await schemaSteps();
            const at = await page.evaluate(() => {
              const mid = window.innerHeight / 2;
              const ch = Array.from(document.querySelectorAll<HTMLElement>("[data-chapter]")).find((c) => { const r = c.getBoundingClientRect(); return r.top <= mid && r.bottom > mid; });
              // the pointer over the argument's sheet when one is on screen, else over the left of the page
              const parts = ch ? Array.from(ch.querySelectorAll<HTMLElement>(".arg-sheet, .arg-schema, .arg-body, .arg-copy .ch-para")) : [];
              const r = parts.map((p) => p.getBoundingClientRect()).find((b) => b.width > 0 && b.height > 0 && b.top >= 0 && b.bottom <= window.innerHeight);
              // else a point of the page outside a row that scrolls by itself (the receipts at 390 px keep their gesture)
              const x = window.innerWidth * 0.25;
              const free = [0.6, 0.3, 0.8, 0.45, 0.2].map((k) => window.innerHeight * k).find((y) => !document.elementFromPoint(x, y)?.closest(".receipts")) ?? window.innerHeight * 0.6;
              return { id: ch?.id ?? "", x: r ? r.left + r.width / 2 : x, y: r ? r.top + Math.min(r.height / 2, 40) : free, on: !!r };
            });
            if (at.id) seen.add(at.id);
            await page.mouse.move(at.x, at.y);
            await page.mouse.wheel(0, 120);
            await page.waitForTimeout(1500);
            const after = await page.evaluate(() => window.scrollY);
            if (at.on) { if (after > before) overArg.add(at.id); else issues.push(`the wheel over the ${at.id} chapter's text did not move the page`); }
            stuck = after > before || (await schemaSteps()) !== stepsBefore ? 0 : stuck + 1;
          }
          const bottom = await page.evaluate(() => window.scrollY >= document.documentElement.scrollHeight - window.innerHeight - 4);
          const missed = all.filter((c) => !seen.has(c) && c !== "end");
          if (missed.length) issues.push(`the step scroller never held these chapters: ${missed.join(", ")}`);
          if (!bottom) issues.push("the step scroller did not reach the bottom of the landing");
          for (const c of ["private-ai", "rules", "open-market"]) if (!overArg.has(c)) issues.push(`the wheel was never tried over the ${c} chapter's text`);
          console.log(`     steps (${vname}): ${[...seen].join(" > ")}`);
        }
        // the Market: run the trapped skill for real (through the fake runner) and wait for its result
        if (pname === "market" || pname === "market-demo") {
          if (vname === "phone") await page.click("#mk-tab-services");
          await page.click('button[aria-label="Run trapped-demo for real, sealed"]');
          try {
            // a loaded machine types Sealy's lines slowly: up to 90 s
            await page.waitForSelector("text=nothing received", { timeout: 90_000 });
          } catch {
            const log = await page.evaluate(() => document.querySelector(".mk-log")?.textContent?.slice(-400) ?? "");
            issues.push(`the trapped run's result did not appear (the chat ends with: ${log})`);
          }
          await page.waitForTimeout(1500);
        }
        // the guided tour: it starts by itself, walks to its end, opens again from its button, closes with Escape
        if (pname === "market-tour") {
          try {
            await page.waitForSelector(".driver-popover.tour", { timeout: 45_000 });
            await page.screenshot({ path: join(out, `market-tour-first-${vname}.png`) });
            const titles: string[] = [];
            for (let i = 0; i < 20; i++) {
              const pop = await page.$(".driver-popover.tour");
              if (!pop) break;
              const t = (await page.textContent(".driver-popover.tour .driver-popover-title")) ?? "";
              if (titles[titles.length - 1] !== t) titles.push(t);
              if (/trapped/i.test(t)) await page.screenshot({ path: join(out, `market-tour-trapped-${vname}.png`) });
              if (/That's the Chat/i.test(t)) await page.screenshot({ path: join(out, `market-tour-end-${vname}.png`) });
              await page.click(".driver-popover.tour .driver-popover-next-btn");
              await page.waitForTimeout(700);
            }
            console.log(`     tour steps (${vname}): ${titles.join(" | ")}`);
            if (titles.length < 7) issues.push(`the tour showed ${titles.length} steps`);
            if (await page.$(".driver-popover.tour")) issues.push("the tour did not close at its end");
            if (!(await page.evaluate(() => localStorage.getItem("sealcell-tour-seen") === "1"))) issues.push("the tour did not remember it was seen");
            await page.click("[data-tour-button]");
            await page.waitForSelector(".driver-popover.tour", { timeout: 5_000 });
            await page.keyboard.press("ArrowRight");
            await page.waitForTimeout(700);
            await page.keyboard.press("Escape");
            await page.waitForTimeout(500);
            if (await page.$(".driver-popover.tour")) issues.push("Escape did not close the tour");
            if (!(await page.evaluate(() => document.activeElement?.hasAttribute("data-tour-button") ?? false))) issues.push("the focus did not come back to the Tour button");
            // open again and leave it open: axe and the screenshot below see the page with the tour on it
            await page.click("[data-tour-button]");
            await page.waitForSelector(".driver-popover.tour", { timeout: 5_000 });
            await page.waitForTimeout(700);
          } catch (e) {
            issues.push(`the tour failed: ${(e as Error).message.split("\n")[0]}`);
          }
        }
        // the working folder: the panel opens from the side of the chat and lists what it kept
        if (pname === "market-folder" || pname === "market-ai") {
          await page.click('[data-tour="folder"]');
          await page.setInputFiles("input[data-folder-files]", [
            { name: "main.ts", mimeType: "text/plain", buffer: Buffer.from("export const main = () => 42;\n") },
            { name: "README.md", mimeType: "text/markdown", buffer: Buffer.from("# check\nA small project.\n") },
            { name: "logo.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71, 0, 0]) },
          ]);
          try {
            await page.waitForSelector(".mk-files li", { timeout: 10_000 });
          } catch {
            issues.push("the folder panel did not list the files");
          }
          // Sealy swims to his new place under the panel before the picture
          if (pname === "market-folder") await page.waitForTimeout(2500);
          if (pname === "market-folder") await page.screenshot({ path: join(out, `market-folder-open-${vname}.png`) });
        }
        // one question to the private AI, sealed in the page; its answer must come back with the receipt checked
        if (pname === "market-ai") {
          await page.click('.mk-drawer-head button');
          await page.fill("#mk-q", "What is in my folder?");
          await page.click('.mk-input button[type="submit"]');
          try {
            await page.waitForSelector("text=signed receipt checked", { timeout: 90_000 });
          } catch {
            issues.push("the private AI's sealed answer did not appear with its checked receipt");
          }
          if (gw.seen.length === 0 || !gw.seen.every((x) => x.bodySha256Checked)) issues.push("the fake gateway did not get a question whose body matched its credit");
          await page.waitForTimeout(1500);
        }
        // the folder Sealy may edit: open it, ask for a change, see the card, apply it, and the in-memory file changes
        if (pname === "market-write") {
          await page.click('[data-tour="folder"]');
          await page.click("[data-folder-write]");
          try {
            await page.waitForSelector(".mk-files li", { timeout: 10_000 });
          } catch {
            issues.push("the writable folder did not open");
          }
          await page.screenshot({ path: join(out, `market-write-folder-${vname}.png`) });
          await page.click(".mk-drawer-head button");
          await page.fill("#mk-q", "Make main return 43");
          await page.click('.mk-input button[type="submit"]');
          try {
            await page.waitForSelector('[data-change="pending"]', { timeout: 90_000 });
            await page.waitForTimeout(1200);
            await page.screenshot({ path: join(out, `market-write-change-${vname}.png`) });
            const before = await page.evaluate(() => (window as unknown as { __fakeFolder: { src: Record<string, string> } }).__fakeFolder.src["main.ts"]);
            if (!before.includes("42")) issues.push("the file changed before Apply");
            await page.click('[data-change="pending"] button:has-text("Apply")');
            await page.waitForSelector('[data-change="applied"]', { timeout: 10_000 });
            const after = await page.evaluate(() => (window as unknown as { __fakeFolder: { src: Record<string, string> } }).__fakeFolder.src["main.ts"]);
            if (!after.includes("43")) issues.push("Apply did not write the change");
            await page.waitForSelector("text=you applied it", { timeout: 90_000 });
            await page.waitForSelector("text=each signed receipt checked", { timeout: 30_000 });
          } catch (e) {
            const log = await page.evaluate(() => document.querySelector(".mk-log")?.textContent?.slice(-400) ?? "");
            issues.push(`the proposed change did not go through (${e instanceof Error ? e.message.split("\n")[0] : "?"}; the chat ends with: ${log})`);
          }
          await page.waitForTimeout(1500);
        }
        // the chat as a coding assistant: the slash menu and commands, then a question with tool rows, a plan and an edit
        if (pname === "market-code") {
          try {
            await page.click('[data-tour="folder"]');
            await page.click("[data-folder-write]");
            await page.waitForSelector(".mk-files li", { timeout: 10_000 });
            await page.click(".mk-drawer-head button");
            await page.fill("#mk-q", "/");
            await page.waitForSelector(".tr-menu [role=option]", { timeout: 5_000 });
            const options = await page.$$eval(".tr-menu [role=option]", (els) => els.length);
            if (options < 10) issues.push(`the slash menu shows ${options} commands`);
            await page.screenshot({ path: join(out, `market-code-menu-${vname}.png`) });
            await page.keyboard.press("Escape");
            if (await page.$(".tr-menu")) issues.push("Escape did not close the slash menu");
            await page.fill("#mk-q", "/he");
            await page.keyboard.press("Enter");
            await page.waitForSelector(".tr-cmd >> text=Commands", { timeout: 10_000 });
            await page.fill("#mk-q", "/model");
            await page.keyboard.press("Enter");
            await page.waitForSelector(".tr-cmd >> text=answers in this chat", { timeout: 10_000 });
            await page.fill("#mk-q", "/agents");
            await page.keyboard.press("Enter");
            await page.waitForSelector(".tr-cmd >> text=Templates you can launch", { timeout: 10_000 });
            // /launch: the templates and their questions; a launch with no relay host here says browser launches are closed
            await page.fill("#mk-q", "/launch");
            await page.keyboard.press("Enter");
            await page.waitForSelector(".tr-cmd >> text=Launch an agent", { timeout: 10_000 });
            await page.fill("#mk-q", "/launch dca dca-9 0.5");
            await page.keyboard.press("Enter");
            await page.waitForSelector(".mk-sys >> text=browser launches are closed right now", { timeout: 15_000 });
            await page.fill("#mk-q", "Find the TODO and fix it");
            await page.keyboard.press("Enter");
            await page.waitForSelector('[data-change="pending"]', { timeout: 90_000 });
            const rows = await page.$$eval(".tr-row", (els) => els.map((e) => e.getAttribute("data-tool")));
            for (const t of ["update_plan", "glob", "grep"]) if (!rows.includes(t)) issues.push(`no ${t} row in the thread (rows: ${rows.join(", ")})`);
            if (!(await page.$(".tr-plan"))) issues.push("the plan is not shown");
            await page.click('.tr-row[data-tool="grep"] summary');
            await page.waitForSelector('.tr-row[data-tool="grep"][open] pre', { timeout: 5_000 });
            await page.click('[data-change="pending"] button:has-text("Apply")');
            await page.waitForSelector("text=I removed the TODO", { timeout: 90_000 });
            const after = await page.evaluate(() => (window as unknown as { __fakeFolder: { src: Record<string, string> } }).__fakeFolder.src["main.ts"]);
            if (after.includes("TODO")) issues.push("Apply did not write the edit");
            const status = (await page.textContent("[data-chat-status]")) ?? "";
            if (!/3 sealed answers/.test(status)) issues.push(`the status line does not count the sealed answers (${status})`);
            await page.waitForTimeout(1200);
            await page.screenshot({ path: join(out, `market-code-answer-${vname}.png`) });
            // Escape on a question the gateway never answers: the Stop button, then the stop
            await page.fill("#mk-q", "Wait for me");
            await page.keyboard.press("Enter");
            await page.waitForSelector('.mk-input button:has-text("Stop")', { timeout: 30_000 });
            await page.waitForTimeout(800);
            await page.keyboard.press("Escape");
            await page.waitForSelector("text=Stopped by you", { timeout: 30_000 });
          } catch (e) {
            const log = await page.evaluate(() => document.querySelector(".mk-log")?.textContent?.slice(-400) ?? "");
            issues.push(`the coding chat did not go through (${e instanceof Error ? e.message.split("\n")[0] : "?"}; the chat ends with: ${log})`);
          }
          await page.waitForTimeout(1500);
        }
        const csp: string[] = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
        for (const v of csp) issues.push(`CSP violation: ${v}`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (overflow > 1) issues.push(`horizontal overflow of ${overflow} px`);
        await page.evaluate(axeSource);
        const axe: string[] = await page.evaluate(async () => {
          const run = (window as unknown as { axe: { run(d: Document, o: unknown): Promise<{ violations: Array<{ id: string; impact: string; nodes: Array<{ target: string[] }> }> }> } }).axe;
          const r = await run.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
          return r.violations.map((v) => `${v.id} (${v.impact}) on ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")}`);
        });
        await page.screenshot({ path: join(out, `${pname}-${vname}.png`), fullPage: false });
        const hard = [...issues];
        for (const a of axe) issues.push(`axe ${a}`);
        if (noise.length) issues.push(`(browser GPU messages, not the page's: ${noise.length})`);
        console.log(`${hard.length ? "FAIL" : "ok  "} ${pname} ${vname}${issues.length ? `\n  ${issues.join("\n  ")}` : ""}`);
        findings.push(...hard.map((i) => `${pname} ${vname}: ${i}`));
        await ctx.close();
      }
    }
    await browser.close();
  } finally {
    preview.kill();
    for (const f of fakes) f.close();
  }
  writeFileSync(join(out, "findings.json"), JSON.stringify(findings, null, 2));
  console.log(findings.length ? `\n${findings.length} finding(s)` : "\nno console error, no policy violation, no other origin, no overflow");
  process.exit(findings.length ? 1 : 0);
}

void main();
