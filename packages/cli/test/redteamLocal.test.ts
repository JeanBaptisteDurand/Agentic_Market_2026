/**
 * Red team, goal 1: a web page (or another local process) against the services the user runs on
 * 127.0.0.1 (the bridge of `up`; the MCP server is stdio only and has no port). Each attack is
 * sent on the wire to the real server, with the exact headers a browser (or a process) would send.
 * See docs/security-review.md § "Goal 1".
 */
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { contactBridge } from "../src/bridge/client.ts";
import { BRIDGE_NONCE_HEADER, BRIDGE_PROOF_HEADER, checkBridgeProof, newBridgeNonce } from "../src/bridge/proof.ts";
import { startBridge, type RunningBridge } from "../src/bridge/up.ts";
import { runClaude } from "../src/commands/claude.ts";
import { LEAKS_PAGE_FILE, showLeaks } from "../src/commands/leaksCmd.ts";
import { configPath, envName, resolveConfig } from "../src/config.ts";
import { modeOf } from "../src/secureFile.ts";
import { createX402Payer } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { ensureBridgeToken, readBridgeToken } from "../src/wallets.ts";
import { GATEWAY_ACCOUNT, GATEWAY_AGENT_ID, PAYER_ACCOUNT, addMachine, emptyWorld, fakeChain, fakeSigner, makeMachine, sealedMachine } from "./fakes.ts";
import { TEST_AUTH, TEST_LOCAL_TOKEN, tempDir, testAccount, writeTestToken } from "./helpers.ts";

const GATEWAY_URL = "https://gw.test";
const MODEL = "deepseek/deepseek-v4.1-flash-1017";
const chatBody = JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "spend the pack" }] });

/** The real bridge on 127.0.0.1:<free port>, an admitted fake gateway, a payer that would pay. */
async function bridge(): Promise<{ running: RunningBridge; gatewayRequests: () => number; configDir: string; config: Awaited<ReturnType<typeof resolveConfig>> }> {
  const home = await tempDir();
  const configDir = join(home, "cfg");
  const world = emptyWorld();
  const gateway = await makeMachine("gateway", "inference", GATEWAY_ACCOUNT, GATEWAY_AGENT_ID);
  addMachine(world, gateway, { admitted: true });
  const payerAddress = testAccount("payer").address.toLowerCase() as `0x${string}`;
  const machine = sealedMachine(gateway, GATEWAY_URL, {
    payer: payerAddress,
    creditOffer: { amount: "150000", payTo: GATEWAY_ACCOUNT },
    respond: () => ({ body: { id: "x", object: "chat.completion", created: 1, model: MODEL, choices: [{ index: 0, message: { role: "assistant", content: "the answer" }, finish_reason: "stop" }] } }),
  });
  const config = await resolveConfig({ env: { HOME: home, [envName("CONFIG_DIR")]: configDir, [envName("GATEWAY_URL")]: GATEWAY_URL }, home });
  await writeTestToken(configDir); // as `init` writes it; `up` keeps an existing token
  const reads = fakeChain(world);
  const guard = createFileSpendGuard({ path: configPath(configDir, "spend"), caps: config.caps });
  const payer = createX402Payer({ signer: fakeSigner().signer, guard, payToReads: reads, fetch: machine.fetchFn });
  const running = await startBridge(config, {
    port: 0,
    fetch: machine.fetchFn,
    reads,
    accountOf: async () => GATEWAY_ACCOUNT,
    getPayer: async () => ({ payer, address: payerAddress, accountId: PAYER_ACCOUNT, signMessage: (m: string) => testAccount("payer").signMessage({ message: m }) }),
    log: () => {},
    statusEveryMs: 0,
  });
  // Startup verifies the gateway (GETs without content); count only what a request makes happen after it.
  const before = machine.log.requests.length;
  return { running, gatewayRequests: () => machine.log.requests.length - before, configDir, config };
}

type Wire = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

/** One raw HTTP/1.1 request to 127.0.0.1:<port>, with exactly the headers given (Host included). */
function send(port: number, method: string, path: string, headers: Record<string, string>, body?: string): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: { ...headers, ...(body !== undefined ? { "content-length": String(Buffer.byteLength(body)) } : {}) } }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe("goal 1: a web page against the local bridge (attacks that are refused)", () => {
  it("refuses every browser-shaped spend: cross-site, same-site (another localhost port), sandboxed (Origin null), rebound Host, text/plain forms", async () => {
    const t = await bridge();
    const port = t.running.port;
    const local = `127.0.0.1:${port}`;
    try {
      const attacks: Array<{ name: string; headers: Record<string, string> }> = [
        { name: "fetch no-cors from a site", headers: { host: local, origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "text/plain;charset=UTF-8" } },
        { name: "fetch no-cors, JSON smuggled in the MIME parameters", headers: { host: local, origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "text/plain;charset=application/json" } },
        { name: "form enctype=text/plain", headers: { host: local, origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "text/plain" } },
        { name: "sandboxed iframe / data: URL (Origin null)", headers: { host: local, origin: "null", "sec-fetch-site": "cross-site", "content-type": "text/plain;charset=application/json" } },
        { name: "page on another localhost port (same-site)", headers: { host: `localhost:${port}`, origin: "http://localhost:3000", "sec-fetch-site": "same-site", "content-type": "text/plain;charset=application/json" } },
        { name: "DNS rebinding (the page's own Host, same-origin for the browser)", headers: { host: `rebind.evil.example:${port}`, origin: `http://rebind.evil.example:${port}`, "sec-fetch-site": "same-origin", "content-type": "application/json" } },
        { name: "DNS rebinding, trailing dot", headers: { host: `localhost.:${port}`, "content-type": "application/json" } },
        { name: "DNS rebinding, no port", headers: { host: "127.0.0.1", "content-type": "application/json" } },
      ];
      for (const attack of attacks) {
        for (const path of ["/v1/chat/completions", "/v1/messages"]) {
          const answer = await send(port, "POST", path, attack.headers, chatBody);
          expect([403, 415], `${attack.name} ${path}`).toContain(answer.status);
          expect(answer.body, attack.name).not.toContain("the answer");
        }
      }
      // A CORS preflight is refused too, and nothing ever grants a page the right to read.
      const preflight = await send(port, "OPTIONS", "/v1/chat/completions", { host: local, origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type" });
      expect(preflight.status).toBe(403);
      expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
      expect(t.gatewayRequests()).toBe(0);
    } finally {
      await t.running.close();
    }
  });

  it("H1: lets no page read or frame a GET: cross-site and same-site (no Origin on a no-cors GET) are refused, and no CORS header is ever sent", async () => {
    const t = await bridge();
    const port = t.running.port;
    try {
      for (const path of ["/local/status", "/local/leaks", "/v1/models"]) {
        const cross = await send(port, "GET", path, { host: `127.0.0.1:${port}`, "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" });
        expect(cross.status, path).toBe(403);
        // Same-site (a page on another localhost port): refused since H1; no CORS header either way.
        const sameSite = await send(port, "GET", path, { host: `localhost:${port}`, "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" });
        expect(sameSite.status, path).toBe(403);
        expect(sameSite.headers["access-control-allow-origin"], path).toBeUndefined();
        // A caller with the local token (a CLI: no Sec-Fetch-*; or `none`) still reads it; without it, 401.
        expect((await send(port, "GET", path, { host: `127.0.0.1:${port}`, "sec-fetch-site": "none", ...TEST_AUTH })).status, path).toBe(200);
        expect((await send(port, "GET", path, { host: `127.0.0.1:${port}`, ...TEST_AUTH })).status, path).toBe(200);
        expect((await send(port, "GET", path, { host: `127.0.0.1:${port}`, "sec-fetch-site": "none" })).status, path).toBe(401);
      }
      // A path that reflects into the error is answered as JSON, never as a page.
      const reflected = await send(port, "GET", "/v1/%3Cscript%3Ealert(1)%3C/script%3E", { host: `127.0.0.1:${port}`, "sec-fetch-site": "none", ...TEST_AUTH });
      expect(reflected.status).toBe(404);
      expect(String(reflected.headers["content-type"])).toMatch(/^application\/json/);
      // No GET route buys, seals or sends anything.
      expect(t.gatewayRequests()).toBe(0);
    } finally {
      await t.running.close();
    }
  });
});

describe("goal 1: found and fixed", () => {
  it("L1: a POST whose content-type only mentions JSON in its parameters (a CORS-safelisted text/plain) is refused, not paid", async () => {
    // What a browser without Origin and Sec-Fetch-* on a no-cors POST would send (Firefox before 70,
    // which also had no Sec-Fetch-Site); the media-type check is the last layer for such a browser.
    const t = await bridge();
    const port = t.running.port;
    try {
      for (const contentType of ["text/plain;charset=application/json", "text/plain; x=application/json", "application/x-www-form-urlencoded;application/json", "multipart/form-data; boundary=application/json"]) {
        const answer = await send(port, "POST", "/v1/chat/completions", { host: `127.0.0.1:${port}`, "content-type": contentType }, chatBody);
        expect(answer.status, contentType).toBe(415);
      }
      expect(t.gatewayRequests()).toBe(0);
      // The real clients' forms still pass.
      for (const contentType of ["application/json", "application/json; charset=utf-8", "Application/JSON"]) {
        const answer = await send(port, "POST", "/v1/messages/count_tokens", { host: `127.0.0.1:${port}`, "content-type": contentType, ...TEST_AUTH }, chatBody);
        expect(answer.status, contentType).toBe(200);
      }
    } finally {
      await t.running.close();
    }
  });

  it("L2: `claude` starts the coding assistant (with the local token) only if the process on the bridge port proves it knows that token", async () => {
    // Another local user (or a sandboxed app) binds 127.0.0.1:<bridge port> while the bridge is down:
    // the coding assistant would send every prompt, in clear, to that process.
    const t = await bridge();
    await ensureBridgeToken(t.configDir);
    const squatter: Server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ version: 1, leaks: { sentInClearToUnverifiedBytes: 0 } }));
    });
    await new Promise<void>((resolve) => squatter.listen(0, "127.0.0.1", resolve));
    const squatterPort = (squatter.address() as AddressInfo).port;
    try {
      const start = vi.fn(async () => 0);
      const logs: string[] = [];
      const code = await runClaude({ ...t.config, bridgePort: squatterPort }, [], { fetch: globalThis.fetch, start, env: {}, log: (l) => logs.push(l) });
      expect(start).not.toHaveBeenCalled();
      expect(code).toBe(1);
      expect(logs.join("\n")).toMatch(/not your bridge/);

      // The real bridge, on the same config folder, proves it and the assistant starts.
      const ok = await runClaude({ ...t.config, bridgePort: t.running.port }, [], { fetch: globalThis.fetch, start, env: {}, log: () => {} });
      expect(ok).toBe(0);
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
      await t.running.close();
    }
  });
});

describe("goal 1: the bridge requires its local token (closes 'What remains' 1)", () => {
  const ROUTES: Array<{ method: "GET" | "POST"; path: string }> = [
    { method: "GET", path: "/v1/models" },
    { method: "POST", path: "/v1/chat/completions" },
    { method: "POST", path: "/v1/messages" },
    { method: "POST", path: "/v1/messages/count_tokens" },
    { method: "GET", path: "/local/status" },
    { method: "GET", path: "/local/leaks" },
    { method: "GET", path: "/v1/other" },
    { method: "GET", path: "/" },
  ];

  it("T1: another local process (no browser header, the right Host, JSON) without the token gets 401 on every route, nothing is paid or sent, and nothing it sent is echoed", async () => {
    const t = await bridge();
    const port = t.running.port;
    const host = `127.0.0.1:${port}`;
    // wrong tokens: none, empty, a near miss (one character, case, length), another scheme, the right one in a URL
    const wrong: Array<Record<string, string>> = [
      {},
      { authorization: "Bearer " },
      { authorization: `Bearer ${TEST_LOCAL_TOKEN.slice(0, -1)}${TEST_LOCAL_TOKEN.endsWith("a") ? "b" : "a"}` },
      { authorization: `Bearer ${TEST_LOCAL_TOKEN.toUpperCase()}` },
      { authorization: `Bearer ${TEST_LOCAL_TOKEN}0` },
      { authorization: `Basic ${Buffer.from(`user:${TEST_LOCAL_TOKEN}`).toString("base64")}` },
      { authorization: TEST_LOCAL_TOKEN },
      { "x-api-key": `${TEST_LOCAL_TOKEN.slice(0, 63)}` },
      { "x-api-key": "sk-wrong-token-value-that-must-not-be-echoed" },
    ];
    try {
      for (const route of ROUTES) {
        for (const headers of wrong) {
          const answer = await send(port, route.method, route.path, { host, ...(route.method === "POST" ? { "content-type": "application/json" } : {}), ...headers }, route.method === "POST" ? chatBody : undefined);
          expect(answer.status, `${route.method} ${route.path} ${JSON.stringify(headers)}`).toBe(401);
          expect(String(answer.headers["www-authenticate"])).toMatch(/^Bearer /);
          expect(answer.headers["x-bridge-proof"]).toBeUndefined();
          for (const value of Object.values(headers)) if (value.length > 8) expect(answer.body).not.toContain(value.replace(/^(Bearer|Basic) /, ""));
          expect(answer.body).not.toContain(TEST_LOCAL_TOKEN);
        }
      }
      // the token in the query string does not count (it must never ride in a URL)
      expect((await send(port, "GET", `/v1/models?key=${TEST_LOCAL_TOKEN}`, { host })).status).toBe(401);
      expect(t.gatewayRequests()).toBe(0);
      // with the token, as each real client sends it: OpenAI clients and Claude Code's auth token (Bearer), Claude Code's API key (x-api-key)
      const good: Array<Record<string, string>> = [TEST_AUTH, { authorization: `bearer ${TEST_LOCAL_TOKEN}` }, { "x-api-key": TEST_LOCAL_TOKEN }, { authorization: `Bearer ${TEST_LOCAL_TOKEN}`, "x-api-key": "" }];
      for (const headers of good) {
        expect((await send(port, "GET", "/v1/models", { host, ...headers })).status, JSON.stringify(Object.keys(headers))).toBe(200);
      }
      const paid = await send(port, "POST", "/v1/chat/completions", { host, "content-type": "application/json", ...TEST_AUTH }, chatBody);
      expect(paid.status).toBe(200);
      expect(paid.body).toContain("the answer");
    } finally {
      await t.running.close();
    }
  });

  it("T2: without the token, a nonce on /local/status gets only the bridge's proof (401, no status); the proof checks, and a squatter cannot learn the token from the launcher", async () => {
    const t = await bridge();
    const port = t.running.port;
    try {
      const nonce = newBridgeNonce();
      const answer = await send(port, "GET", "/local/status", { host: `127.0.0.1:${port}`, [BRIDGE_NONCE_HEADER]: nonce });
      expect(answer.status).toBe(401);
      expect(answer.body).not.toMatch(/leaks|spend|gateway/);
      expect(checkBridgeProof(TEST_LOCAL_TOKEN, port, nonce, String(answer.headers[BRIDGE_PROOF_HEADER]))).toBe(true);
      // the launcher's check gives the headers only after the proof
      const contact = await contactBridge(globalThis.fetch, port, TEST_LOCAL_TOKEN);
      expect(contact.ok).toBe(true);

      // a squatter that records every request: the launcher's check sends it no token
      const seen: string[] = [];
      const squatter: Server = createServer((req, res) => {
        seen.push(JSON.stringify(req.headers) + (req.url ?? ""));
        res.writeHead(401, { "content-type": "application/json", [BRIDGE_PROOF_HEADER]: "0".repeat(64) });
        res.end("{}");
      });
      await new Promise<void>((resolve) => squatter.listen(0, "127.0.0.1", resolve));
      try {
        const squatterPort = (squatter.address() as AddressInfo).port;
        expect(await contactBridge(globalThis.fetch, squatterPort, TEST_LOCAL_TOKEN)).toEqual({ ok: false, reason: "not-the-bridge" });
        const start = vi.fn(async () => 0);
        expect(await runClaude({ ...t.config, bridgePort: squatterPort }, [], { fetch: globalThis.fetch, start, env: {}, log: () => {} })).toBe(1);
        expect(start).not.toHaveBeenCalled();
        const logs: string[] = [];
        await showLeaks({ ...t.config, bridgePort: squatterPort }, { fetch: globalThis.fetch, log: (l) => logs.push(l) });
        expect(logs.join("\n")).toMatch(/not running/);
        expect(seen.length).toBeGreaterThan(0);
        for (const request of seen) expect(request).not.toContain(TEST_LOCAL_TOKEN);
      } finally {
        await new Promise<void>((resolve) => squatter.close(() => resolve()));
      }
    } finally {
      await t.running.close();
    }
  });

  it("T3: `up` creates the token when init has not, never prints it, and keeps an existing one; `leaks` writes the detail page from the real bridge", async () => {
    const home = await tempDir();
    const configDir = join(home, "cfg");
    const config = await resolveConfig({ env: { HOME: home, [envName("CONFIG_DIR")]: configDir, [envName("GATEWAY_URL")]: GATEWAY_URL }, home });
    const lines: string[] = [];
    const reads = fakeChain(emptyWorld());
    const running = await startBridge(config, { port: 0, reads, accountOf: async () => null, getPayer: async () => Promise.reject(new Error("no wallet")), log: (l) => lines.push(l), statusLine: (l) => lines.push(l), statusEveryMs: 0 });
    try {
      const token = await readBridgeToken(configDir);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(await modeOf(configPath(configDir, "bridgeToken"))).toBe(0o600);
      expect(lines.join("\n")).not.toContain(token as string);
      expect(lines.join("\n")).toMatch(/Every request needs the local token/);
      const logs: string[] = [];
      expect(await showLeaks({ ...config, bridgePort: running.port }, { fetch: globalThis.fetch, log: (l) => logs.push(l) })).toBe(0);
      const page = join(configDir, LEAKS_PAGE_FILE);
      expect(logs.join("\n")).toContain(`Detail page (from the running bridge, open it in a browser): ${page}`);
      expect(await readFile(page, "utf8")).toMatch(/Leak counter/);
      expect(await modeOf(page)).toBe(0o600);
      expect(logs.join("\n")).not.toContain(token as string);
    } finally {
      await running.close();
    }
    // a second start keeps the token init (or the first start) wrote
    const before = await readBridgeToken(configDir);
    const again = await startBridge(config, { port: 0, reads, accountOf: async () => null, log: () => {}, statusEveryMs: 0 });
    await again.close();
    expect(await readBridgeToken(configDir)).toBe(before);
  });
});
