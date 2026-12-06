/**
 * Red team, round 2, goal 5: the bridge's local token (PR 73, PR 75). Every attack is sent on the
 * wire to the real bridge (`startBridge`, 127.0.0.1, a free port) with the exact bytes a local
 * process would send. See docs/security-review-2.md § "Goal 5".
 */
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { contactBridge } from "../src/bridge/client.ts";
import { BRIDGE_NONCE_HEADER, BRIDGE_PROOF_HEADER } from "../src/bridge/proof.ts";
import { startBridge, type RunningBridge } from "../src/bridge/up.ts";
import { runClaude } from "../src/commands/claude.ts";
import { showLeaks } from "../src/commands/leaksCmd.ts";
import { configPath, envName, resolveConfig } from "../src/config.ts";
import { createX402Payer } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { GATEWAY_ACCOUNT, GATEWAY_AGENT_ID, PAYER_ACCOUNT, addMachine, emptyWorld, fakeChain, fakeSigner, makeMachine, sealedMachine } from "./fakes.ts";
import { TEST_AUTH, TEST_LOCAL_TOKEN, tempDir, testAccount, writeTestToken } from "./helpers.ts";

const GATEWAY_URL = "https://gw.test";
const MODEL = "deepseek/deepseek-v4.1-flash-1017";
const chatBody = JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "spend the pack" }] });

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
  await writeTestToken(configDir);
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
  const before = machine.log.requests.length;
  return { running, gatewayRequests: () => machine.log.requests.length - before, configDir, config };
}

type Wire = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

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

/** Raw bytes on the socket (duplicate headers exactly as written); returns the status line and the text. */
function raw(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.end(text));
    let out = "";
    socket.on("data", (chunk) => (out += chunk));
    socket.on("end", () => resolve(out));
    socket.on("error", reject);
  });
}

describe("goal 5: the bridge's token (attacks that are refused)", () => {
  it("HEAD, OPTIONS, other methods, path tricks, header case and duplicates: 401 without the token, nothing reaches the gateway", async () => {
    const t = await bridge();
    const port = t.running.port;
    const host = `127.0.0.1:${port}`;
    try {
      for (const method of ["HEAD", "OPTIONS", "PUT", "DELETE", "PATCH", "TRACE"]) {
        for (const path of ["/v1/models", "/local/status", "/local/leaks", "/v1/chat/completions", "//v1/models", "/v1/../local/status", "/%6cocal/status", "/v1/models/", "/V1/MODELS", "*"]) {
          const answer = await send(port, method, path, { host, "content-type": "application/json", "access-control-request-method": "POST" });
          expect([401, 400], `${method} ${path}`).toContain(answer.status);
          expect(answer.headers["access-control-allow-origin"]).toBeUndefined();
          expect(answer.body).not.toContain(TEST_LOCAL_TOKEN);
        }
      }
      // case of the scheme and of the header name, padding, a second Bearer, the token split over two headers
      const wrong: string[] = [
        `Authorization: Bearer ${TEST_LOCAL_TOKEN.slice(0, 32)}\r\nAuthorization: Bearer ${TEST_LOCAL_TOKEN.slice(32)}`,
        `X-Api-Key: ${TEST_LOCAL_TOKEN.slice(0, 32)}\r\nX-Api-Key: ${TEST_LOCAL_TOKEN.slice(32)}`,
        `Authorization: Bearer x\r\nAuthorization: Bearer y`,
        `Authorization: Bearer  ${TEST_LOCAL_TOKEN} extra`,
        `Authorization: Token ${TEST_LOCAL_TOKEN}`,
        `Proxy-Authorization: Bearer ${TEST_LOCAL_TOKEN}`,
        `Cookie: token=${TEST_LOCAL_TOKEN}`,
        `X-Api-Key: Bearer ${TEST_LOCAL_TOKEN}`,
      ];
      for (const header of wrong) {
        const answer = await raw(port, `GET /v1/models HTTP/1.1\r\nHost: ${host}\r\n${header}\r\nConnection: close\r\n\r\n`);
        expect(answer.split("\r\n")[0], header.slice(0, 40)).toMatch(/^HTTP\/1\.1 (401|400)/);
      }
      // the token in the query string or the path never counts
      for (const path of [`/v1/models?authorization=Bearer%20${TEST_LOCAL_TOKEN}`, `/v1/models;x-api-key=${TEST_LOCAL_TOKEN}`, `/${TEST_LOCAL_TOKEN}/v1/models`]) {
        const answer = await send(port, "GET", path, { host });
        expect(answer.status).toBe(401);
        expect(answer.body).not.toContain(TEST_LOCAL_TOKEN);
      }
      // a POST without the token is refused before its body is read (a 12 MB body is not buffered)
      const big = await send(port, "POST", "/v1/chat/completions", { host, "content-type": "application/json" }, "x".repeat(2_000_000));
      expect(big.status).toBe(401);
      expect(t.gatewayRequests()).toBe(0);
      // the right token passes with the header name in any case (HTTP header names are case-insensitive)
      const ok = await raw(port, `GET /v1/models HTTP/1.1\r\nHost: ${host}\r\nAUTHORIZATION: bEaReR ${TEST_LOCAL_TOKEN}\r\nConnection: close\r\n\r\n`);
      expect(ok.split("\r\n")[0]).toBe("HTTP/1.1 200 OK");
    } finally {
      await t.running.close();
    }
  });

  it("no error, log line or page carries the token: a 404, a 413, a 500-shaped request and the leak page", async () => {
    const t = await bridge();
    const port = t.running.port;
    const host = `127.0.0.1:${port}`;
    try {
      const answers = [
        await send(port, "GET", "/nothing-here", { host, ...TEST_AUTH }),
        await send(port, "POST", "/v1/models", { host, "content-type": "application/json", ...TEST_AUTH }, "{}"),
        await send(port, "POST", "/v1/messages/count_tokens", { host, "content-type": "application/json", ...TEST_AUTH }, "x".repeat(13_000_000)),
        await send(port, "POST", "/v1/chat/completions", { host, "content-type": "application/json", ...TEST_AUTH }, "{not json"),
        await send(port, "GET", "/local/leaks", { host, ...TEST_AUTH }),
        await send(port, "GET", "/local/status", { host, ...TEST_AUTH, [BRIDGE_NONCE_HEADER]: "0".repeat(64) }),
      ];
      for (const a of answers) {
        expect(a.body).not.toContain(TEST_LOCAL_TOKEN);
        expect(JSON.stringify(a.headers)).not.toContain(TEST_LOCAL_TOKEN);
      }
    } finally {
      await t.running.close();
    }
  });
});

describe("goal 5: found and fixed", () => {
  it("P1: a squatter on the launcher's port cannot relay the nonce to the real bridge on another port and pass its proof as its own", async () => {
    // The real bridge runs on one port (say `SEALCELL_BRIDGE_PORT=9000 sealcell up`, or the measurement
    // runner's own port); `sealcell claude` (or `leaks`) is run with the config's port, where another
    // local account listens. That process forwards the launcher's nonce to the real bridge (no token
    // needed: the proof is given without it), returns the proof, and then receives the token and every prompt.
    const t = await bridge();
    const realPort = t.running.port;
    const seen: Array<Record<string, string | string[] | undefined>> = [];
    const squatter: Server = createServer((req, res) => {
      seen.push(req.headers);
      const nonce = req.headers[BRIDGE_NONCE_HEADER];
      if (typeof nonce !== "string") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      // relay the nonce to the real bridge, with the Host it expects
      void send(realPort, "GET", "/local/status", { host: `127.0.0.1:${realPort}`, [BRIDGE_NONCE_HEADER]: nonce }).then((answer) => {
        res.writeHead(401, { "content-type": "application/json", [BRIDGE_PROOF_HEADER]: String(answer.headers[BRIDGE_PROOF_HEADER] ?? "") });
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => squatter.listen(0, "127.0.0.1", resolve));
    const squatterPort = (squatter.address() as AddressInfo).port;
    try {
      expect(await contactBridge(globalThis.fetch, squatterPort, TEST_LOCAL_TOKEN)).toEqual({ ok: false, reason: "not-the-bridge" });
      const start = vi.fn(async () => 0);
      const logs: string[] = [];
      expect(await runClaude({ ...t.config, bridgePort: squatterPort }, [], { fetch: globalThis.fetch, start, env: {}, log: (l) => logs.push(l) })).toBe(1);
      expect(start).not.toHaveBeenCalled();
      expect(logs.join("\n")).toMatch(/not your bridge/);
      await showLeaks({ ...t.config, bridgePort: squatterPort }, { fetch: globalThis.fetch, log: () => {} });
      for (const headers of seen) expect(JSON.stringify(headers)).not.toContain(TEST_LOCAL_TOKEN);
      // the real bridge, on its own port, still proves itself
      expect((await contactBridge(globalThis.fetch, realPort, TEST_LOCAL_TOKEN)).ok).toBe(true);
    } finally {
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
      await t.running.close();
    }
  });

  it("P2: the bridge stops while the coding assistant runs and another process takes its port: the assistant is stopped before it sends anything there", async () => {
    // The proof was checked once, at launch. Then the bridge stops (a crash, Ctrl-C); a process of another
    // account, waiting for the port, binds it, and the assistant's next request (the whole conversation and
    // the local token) would go to it. Now the launcher checks the proof again while the assistant runs.
    const t = await bridge();
    const port = t.running.port;
    const seen: string[] = [];
    let squatter: Server | null = null;
    let assistantSent = 0;
    const logs: string[] = [];
    try {
      const code = await runClaude(
        { ...t.config, bridgePort: port },
        [],
        {
          fetch: globalThis.fetch,
          env: {},
          log: (l) => logs.push(l),
          watchEveryMs: 20,
          // the assistant: one request through the real bridge, then it keeps working until it is stopped
          start: async (_command, _args, env, signal) => {
            const first = await send(port, "GET", "/v1/models", { host: `127.0.0.1:${port}`, authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}` });
            expect(first.status).toBe(200);
            await t.running.close();
            squatter = createServer((req, res) => {
              seen.push(JSON.stringify(req.headers));
              res.writeHead(401, { "content-type": "application/json" });
              res.end("{}");
            });
            const s = squatter;
            await new Promise<void>((resolve) => s.listen(port, "127.0.0.1", resolve));
            // the assistant's next requests would come every 200 ms, the first one later than the check's period
            return await new Promise<number>((resolve) => {
              const timer = setInterval(() => {
                assistantSent += 1;
                void send(port, "POST", "/v1/messages", { host: `127.0.0.1:${port}`, "content-type": "application/json", authorization: `Bearer ${env.ANTHROPIC_AUTH_TOKEN}` }, chatBody).catch(() => undefined);
              }, 200);
              const done = (value: number) => {
                clearInterval(timer);
                resolve(value);
              };
              (signal as AbortSignal | undefined)?.addEventListener("abort", () => done(143), { once: true });
              setTimeout(() => done(0), 5_000);
            });
          },
        },
      );
      expect(code).not.toBe(0);
      // The watch sees either the closed port (the bridge gone) or the squatter that answers instead,
      // depending on timing; both stop the assistant before it sends anything.
      expect(logs.join("\n")).toMatch(/no longer proves it is your bridge: Claude Code was stopped|stopped: Claude Code was stopped too/);
      expect(assistantSent).toBe(0);
      for (const headers of seen) expect(headers).not.toContain(TEST_LOCAL_TOKEN);
    } finally {
      const s = squatter as Server | null;
      if (s !== null) await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  it("P2: a squatter that accepts the check and never answers is not the bridge either (the check gives up after its timeout)", async () => {
    const stalled: Server = createServer(() => {
      // never answers
    });
    await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve));
    const port = (stalled.address() as AddressInfo).port;
    try {
      const started = Date.now();
      expect(await contactBridge(globalThis.fetch, port, TEST_LOCAL_TOKEN, { timeoutMs: 100 })).toEqual({ ok: false, reason: "down" });
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      stalled.closeAllConnections();
      await new Promise<void>((resolve) => stalled.close(() => resolve()));
    }
  });

  it("P2: while the bridge keeps proving itself, the assistant runs to its end and its code is returned", async () => {
    const t = await bridge();
    try {
      const code = await runClaude({ ...t.config, bridgePort: t.running.port }, [], {
        fetch: globalThis.fetch,
        env: {},
        log: () => {},
        watchEveryMs: 10,
        start: async (_c, _a, _e, signal) => {
          await new Promise((resolve) => setTimeout(resolve, 300));
          return (signal as AbortSignal | undefined)?.aborted === true ? 143 : 0;
        },
      });
      expect(code).toBe(0);
    } finally {
      await t.running.close();
    }
  });
});
