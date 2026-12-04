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
import { startBridge, type RunningBridge } from "../src/bridge/up.ts";
import { runClaude } from "../src/commands/claude.ts";
import { configPath, envName, resolveConfig } from "../src/config.ts";
import { createX402Payer } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { ensureBridgeToken } from "../src/wallets.ts";
import { GATEWAY_ACCOUNT, GATEWAY_AGENT_ID, PAYER_ACCOUNT, addMachine, emptyWorld, fakeChain, fakeSigner, makeMachine, sealedMachine } from "./fakes.ts";
import { tempDir, testAccount } from "./helpers.ts";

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
        // The person typing the address, or the CLI (no Sec-Fetch-*), still reads it.
        expect((await send(port, "GET", path, { host: `127.0.0.1:${port}`, "sec-fetch-site": "none" })).status, path).toBe(200);
        expect((await send(port, "GET", path, { host: `127.0.0.1:${port}` })).status, path).toBe(200);
      }
      // A path that reflects into the error is answered as JSON, never as a page.
      const reflected = await send(port, "GET", "/v1/%3Cscript%3Ealert(1)%3C/script%3E", { host: `127.0.0.1:${port}`, "sec-fetch-site": "none" });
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
        const answer = await send(port, "POST", "/v1/messages/count_tokens", { host: `127.0.0.1:${port}`, "content-type": contentType }, chatBody);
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
