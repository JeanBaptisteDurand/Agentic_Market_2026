import { request as httpRequest } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BridgeStatusSchema, signedReceiptFromJson } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { AI_REQUEST_MAX_BYTES } from "@am/sdk";
import { MAX_REQUEST_BYTES } from "../src/bridge/app.ts";
import { IMAGE_TOKENS, estimateInputTokens } from "../src/bridge/countTokens.ts";
import { createBridgeRuntime, startBridge } from "../src/bridge/up.ts";
import { configPath, envName, resolveConfig } from "../src/config.ts";
import { createX402Payer } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import {
  GATEWAY_ACCOUNT,
  GATEWAY_AGENT_ID,
  PAYER_ACCOUNT,
  addMachine,
  creditToken,
  emptyWorld,
  fakeChain,
  fakeSigner,
  makeMachine,
  sealedMachine,
  signedModelAttestation,
  type MachineBehaviour,
  type SealedCall,
} from "./fakes.ts";
import { tempDir, testAccount, TEST_AUTH, TEST_LOCAL_TOKEN, writeTestToken } from "./helpers.ts";

const GATEWAY_URL = "https://gw.test";

// Loose JSON reads in tests.
const json = async (response: Response): Promise<any> => response.json();

const completion = (call: SealedCall) => ({
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 1796900000,
  model: (call.body as { model: string }).model,
  choices: [{ index: 0, message: { role: "assistant", content: "Hello from the sealed gateway" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
});

const anthropicMessage = (call: SealedCall) => ({
  id: "msg_test",
  type: "message",
  role: "assistant",
  model: (call.body as { model: string }).model,
  content: [
    { type: "text", text: "Reading the file." },
    { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "README.md" } },
  ],
  stop_reason: "tool_use",
  stop_sequence: null,
  usage: { input_tokens: 40, output_tokens: 12 },
});

async function setup(options: { admitted?: boolean; configureKey?: boolean; behaviour?: Partial<MachineBehaviour>; now?: () => number } = {}) {
  const home = await tempDir();
  const configDir = join(home, "cfg");
  const world = emptyWorld();
  const gateway = await makeMachine("gateway", "inference", GATEWAY_ACCOUNT, GATEWAY_AGENT_ID);
  addMachine(world, gateway, { admitted: options.admitted ?? true });
  const payerAddress = testAccount("payer").address.toLowerCase() as `0x${string}`;
  const machine = sealedMachine(gateway, GATEWAY_URL, {
    payer: payerAddress,
    creditOffer: { amount: "150000", payTo: GATEWAY_ACCOUNT },
    respond: (call) => ({ body: call.path === "/v1/messages" ? anthropicMessage(call) : completion(call) }),
    ...options.behaviour,
  });
  const env: Record<string, string> = { HOME: home, [envName("CONFIG_DIR")]: configDir, [envName("GATEWAY_URL")]: GATEWAY_URL };
  if (options.configureKey) env[envName("GATEWAY_KEY")] = gateway.address;
  const config = await resolveConfig({ env, home });
  const { signer, sign } = fakeSigner();
  const reads = fakeChain(world);
  const guard = createFileSpendGuard({ path: configPath(configDir, "spend"), caps: config.caps });
  const payer = createX402Payer({ signer, guard, payToReads: reads, fetch: machine.fetchFn });
  const runtime = createBridgeRuntime(config, {
    localToken: TEST_LOCAL_TOKEN,
    fetch: machine.fetchFn,
    reads,
    accountOf: async () => GATEWAY_ACCOUNT,
    getPayer: async () => ({ payer, address: payerAddress, accountId: PAYER_ACCOUNT, signMessage: (message: string) => testAccount("payer").signMessage({ message }) }),
    ...(options.now ? { now: options.now } : {}),
  });
  const host = `127.0.0.1:${config.bridgePort}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    runtime.app.request(path, { method: "POST", headers: { ...TEST_AUTH, host, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { runtime, machine, sign, world, config, gateway, host, post, payerAddress };
}

const chatBody = (extra: Record<string, unknown> = {}) => ({
  model: "deepseek/deepseek-v4.1-flash-1017",
  messages: [{ role: "user", content: "Say hello" }],
  ...extra,
});

describe("I1: a gateway that is not admitted gets nothing", () => {
  it("refuses before any byte when the configured key is not admitted", async () => {
    const t = await setup({ admitted: false, configureKey: true });
    const response = await t.post("/v1/chat/completions", chatBody());
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).toMatch(/not admitted/);
    expect(t.machine.log.requests).toEqual([]); // not one request to the gateway
    expect(t.sign).not.toHaveBeenCalled();
    const status = await json(await t.runtime.app.request("/local/status", { headers: { ...TEST_AUTH, host: t.host } }));
    expect(status.leaks).toEqual({ sentInClearToUnverifiedBytes: 0, sentEncryptedToVerifiedBytes: 0, requests: 0 });
    expect(status.machines.gateway.admitted).toBe(false);
  });

  it("with a discovered key, only reads its attestation (a GET without content), then refuses", async () => {
    const t = await setup({ admitted: false });
    const response = await t.post("/v1/messages", { ...chatBody(), max_tokens: 100 }, { "anthropic-version": "2023-06-01" });
    expect(response.status).toBe(503);
    expect((await json(response)).type).toBe("error");
    expect(t.machine.log.requests).toEqual([{ method: "GET", path: "/attestation", bytes: 0 }]);
    expect(t.machine.log.sealedCalls).toEqual([]);
    expect(t.sign).not.toHaveBeenCalled();
  });

  it("refuses when the GPU link is not verified (a model attestation signed by another key)", async () => {
    const other = await makeMachine("not-the-gateway", "inference", "0.0.1", "1");
    const t = await setup({ behaviour: { modelAttestation: () => signedModelAttestation(other) } });
    const response = await t.post("/v1/chat/completions", chatBody());
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).toMatch(/GPU link not verified/);
    expect(t.machine.log.requests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /attestation", "GET /model-attestation"]);
    expect(t.sign).not.toHaveBeenCalled();
  });

  it("re-checks the admission after 10 minutes, and stops when it is gone", async () => {
    let clock = Date.now();
    const t = await setup({ now: () => clock });
    expect((await t.post("/v1/chat/completions", chatBody())).status).toBe(200);
    t.world.admitted.clear();
    clock += 5 * 60_000;
    expect((await t.post("/v1/chat/completions", chatBody())).status).toBe(200); // still within 10 min
    clock += 6 * 60_000;
    const refused = await t.post("/v1/chat/completions", chatBody());
    expect(refused.status).toBe(503);
    expect(t.machine.log.sealedCalls).toHaveLength(2);
  });
});

describe("the bridge relays through the seal", () => {
  it("buys one pack under the caps, seals the request, checks and keeps the receipt", async () => {
    const t = await setup();
    const first = await t.post("/v1/chat/completions", chatBody({ stream: false, temperature: 0.7 }));
    expect(first.status).toBe(200);
    expect((await json(first)).choices[0].message.content).toBe("Hello from the sealed gateway");
    const second = await t.post("/v1/chat/completions", chatBody());
    expect(second.status).toBe(200);

    expect(t.sign).toHaveBeenCalledTimes(1); // one pack, ten requests
    expect(t.machine.log.sealedCalls).toHaveLength(2);
    const call = t.machine.log.sealedCalls[0] as SealedCall;
    expect(call.path).toBe("/v1/chat/completions");
    expect(call.headers["x-credit-token"]).toBe(creditToken(1));
    expect(t.machine.log.proofs).toEqual([true, true]); // proof of possession, signed by the init wallet
    expect(call.body).toEqual({ model: "deepseek/deepseek-v4.1-flash-1017", messages: [{ role: "user", content: "Say hello" }], temperature: 0.7 });

    const lines = (await readFile(configPath(t.config.configDir, "receipts"), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(signedReceiptFromJson(lines[0] as string).signer).toBe(t.gateway.address);

    const status = BridgeStatusSchema.parse(await (await t.runtime.app.request("/local/status", { headers: { ...TEST_AUTH, host: t.host } })).json());
    expect(status.leaks.sentInClearToUnverifiedBytes).toBe(0);
    expect(status.leaks.requests).toBe(2);
    expect(status.leaks.sentEncryptedToVerifiedBytes).toBeGreaterThan(0);
    expect(status.spend).toMatchObject({ spentToday: "0.15", dailyCap: "1", perCallCap: "0.20" });
    expect(status.machines).toMatchObject({ verified: 1, gateway: { account: GATEWAY_ACCOUNT, admitted: true } });
    expect(JSON.stringify(status)).not.toContain(creditToken(1).slice(0, 20));
  });

  it("buys one pack for parallel requests (a title and the main turn), not one each", async () => {
    const t = await setup();
    const answers = await Promise.all([t.post("/v1/chat/completions", chatBody()), t.post("/v1/chat/completions", chatBody()), t.post("/v1/chat/completions", chatBody())]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(t.sign).toHaveBeenCalledTimes(1);
    expect(t.machine.log.sealedCalls.map((c) => c.headers["x-credit-token"])).toEqual([creditToken(1), creditToken(1), creditToken(1)]);
    const credits = JSON.parse(await readFile(join(t.config.configDir, "credits.json"), "utf8")) as { credits: { remaining: number }[] };
    expect(credits.credits).toHaveLength(1);
    expect(credits.credits[0]!.remaining).toBe(7);
  });

  it("re-emits a complete OpenAI answer as SSE when the client asked for a stream", async () => {
    const t = await setup();
    const response = await t.post("/v1/chat/completions", chatBody({ stream: true, stream_options: { include_usage: true } }));
    expect(response.headers.get("content-type")).toMatch(/text\/event-stream/);
    const text = await response.text();
    expect(text.trim().endsWith("data: [DONE]")).toBe(true);
    const chunks = text
      .split("\n\n")
      .filter((e) => e.startsWith("data: {"))
      .map((e) => JSON.parse(e.slice(6)));
    expect(chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("Hello from the sealed gateway");
    expect(chunks.some((c) => c.choices[0]?.finish_reason === "stop")).toBe(true);
    expect(chunks.at(-1).usage.total_tokens).toBe(18);
    expect((t.machine.log.sealedCalls[0]?.body as Record<string, unknown>).stream).toBeUndefined();
  });

  it("relays /v1/messages with Anthropic events, and never forwards the client's credentials", async () => {
    const t = await setup();
    const response = await t.post(
      "/v1/messages",
      { model: "deepseek/deepseek-v4.1-flash-1017", max_tokens: 1024, stream: true, messages: [{ role: "user", content: "Read README" }] },
      { "anthropic-version": "2023-06-01", "anthropic-beta": "tools-2025", authorization: `Bearer ${TEST_LOCAL_TOKEN}`, "x-api-key": "should-not-travel" },
    );
    expect(response.status).toBe(200);
    const events = (await response.text())
      .split("\n\n")
      .filter((e) => e.includes("data: "))
      .map((e) => JSON.parse(e.slice(e.indexOf("data: ") + 6)));
    expect(events[0].type).toBe("message_start");
    expect(events.at(-1).type).toBe("message_stop");
    const toolDelta = events.find((e) => e.delta?.type === "input_json_delta");
    expect(JSON.parse(toolDelta.delta.partial_json)).toEqual({ file_path: "README.md" });
    expect(events.find((e) => e.type === "message_delta").delta.stop_reason).toBe("tool_use");
    const headers = t.machine.log.sealedCalls[0]?.headers ?? {};
    expect(Object.keys(headers).sort()).toEqual(["anthropic-beta", "anthropic-version", "x-credit-proof", "x-credit-token"]);
    expect(headers).toMatchObject({ "x-credit-token": creditToken(1), "anthropic-version": "2023-06-01", "anthropic-beta": "tools-2025" });
    expect(t.machine.log.sealedCalls[0]?.plaintext).not.toContain("should-not-travel");
    // the local token stays on the user's machine: never in what is sealed to the gateway
    expect(t.machine.log.sealedCalls[0]?.plaintext).not.toContain(TEST_LOCAL_TOKEN);
  });

  it("does not fall back to another provider when the gateway refuses (503)", async () => {
    const t = await setup({ behaviour: { respond: () => ({ status: 200, body: {} }) } });
    const failing = sealedMachine(t.gateway, GATEWAY_URL, { payer: t.payerAddress, creditOffer: { amount: "150000", payTo: GATEWAY_ACCOUNT } });
    const refusing = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (new URL(request.url).pathname === "/sealed/v1") return new Response("provider not verified", { status: 503 });
      return failing.fetchFn(request);
    }) as typeof globalThis.fetch;
    const runtime = createBridgeRuntime(t.config, {
    localToken: TEST_LOCAL_TOKEN,
      fetch: refusing,
      reads: fakeChain(t.world),
      accountOf: async () => GATEWAY_ACCOUNT,
      getPayer: async () => ({
        payer: createX402Payer({ signer: fakeSigner().signer, guard: createFileSpendGuard({ path: configPath(t.config.configDir, "spend"), caps: t.config.caps }), payToReads: fakeChain(t.world), fetch: refusing }),
        address: t.payerAddress,
        accountId: PAYER_ACCOUNT,
      }),
    });
    const response = await runtime.app.request("/v1/chat/completions", { method: "POST", headers: { ...TEST_AUTH, host: t.host, "content-type": "application/json" }, body: JSON.stringify(chatBody()) });
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).toMatch(/no other provider is tried/);
  });

  it("passes an unpaid error answer through, without a receipt, keeping the pack's request", async () => {
    let busy = true;
    const t = await setup({
      behaviour: {
        respond: (call) => (busy ? { status: 429, body: { error: { message: "too many requests in flight for this payer" } } } : { body: completion(call) }),
      },
    });
    const first = await t.post("/v1/chat/completions", chatBody());
    expect(first.status).toBe(429);
    expect(t.runtime.gateway.status().receiptProblems).toBe(0);
    busy = false;
    expect((await t.post("/v1/chat/completions", chatBody())).status).toBe(200);
    expect(t.sign).toHaveBeenCalledTimes(1);
    const credits = JSON.parse(await readFile(configPath(t.config.configDir, "credits"), "utf8"));
    expect(credits.credits[0].remaining).toBe(9);
  });

  it("refuses a model the gateway does not sell, without paying", async () => {
    const t = await setup();
    const response = await t.post("/v1/chat/completions", chatBody({ model: "gpt-4o" }));
    expect(response.status).toBe(400);
    expect(t.sign).not.toHaveBeenCalled();
    expect(t.machine.log.sealedCalls).toEqual([]);
  });

  it("returns the answer but keeps no receipt that fails its check", async () => {
    const t = await setup({ behaviour: { tamperReceipt: (r) => (r.amount = "1") } });
    const response = await t.post("/v1/chat/completions", chatBody());
    expect(response.status).toBe(200);
    await expect(readFile(configPath(t.config.configDir, "receipts"), "utf8")).rejects.toThrow();
    expect(t.runtime.gateway.status().receiptProblems).toBe(1);
  });
});

describe("local guards", () => {
  it("refuses any Host but 127.0.0.1:<port> and localhost:<port> (DNS rebinding)", async () => {
    const t = await setup();
    for (const host of ["evil.example:8402", "127.0.0.1:9999", "localhost", "attacker.test"]) {
      const response = await t.runtime.app.request("/local/status", { headers: { ...TEST_AUTH, host } });
      expect(response.status, host).toBe(403);
    }
    const blocked = await t.runtime.app.request("/v1/chat/completions", { method: "POST", headers: { ...TEST_AUTH, host: "rebound.example:8402", "content-type": "application/json" }, body: JSON.stringify(chatBody()) });
    expect(blocked.status).toBe(403);
    expect(t.machine.log.requests).toEqual([]);
    expect((await t.runtime.app.request("/local/status", { headers: { ...TEST_AUTH, host: `localhost:${t.config.bridgePort}` } })).status).toBe(200);
  });

  it("refuses a web page's origin and a non-JSON POST", async () => {
    const t = await setup();
    expect((await t.post("/v1/chat/completions", chatBody(), { origin: "https://evil.example" })).status).toBe(403);
    const plain = await t.runtime.app.request("/v1/chat/completions", { method: "POST", headers: { ...TEST_AUTH, host: t.host, "content-type": "text/plain" }, body: JSON.stringify(chatBody()) });
    expect(plain.status).toBe(415);
    expect(t.machine.log.requests).toEqual([]);
  });

  it("keeps 1 MB on every route but the AI ones, before contacting the gateway", async () => {
    const t = await setup();
    const big = JSON.stringify({ padding: "x".repeat(MAX_REQUEST_BYTES) });
    for (const path of ["/v1/models", "/local/status", "/v1/messages/batches", "/v1/other"]) {
      const response = await t.runtime.app.request(path, { method: "POST", headers: { ...TEST_AUTH, host: t.host, "content-type": "application/json" }, body: big });
      expect(response.status, path).toBe(413);
    }
    expect(t.machine.log.requests).toEqual([]);
  });

  it("lists the gateway's models in the OpenAI and the Anthropic forms", async () => {
    const t = await setup();
    const openai = await json(await t.runtime.app.request("/v1/models", { headers: { ...TEST_AUTH, host: t.host } }));
    expect(openai.data.map((m: { id: string }) => m.id)).toContain("deepseek/deepseek-v4.1-flash-1017");
    const anthropic = await json(await t.runtime.app.request("/v1/models", { headers: { ...TEST_AUTH, host: t.host, "anthropic-version": "2023-06-01" } }));
    expect(anthropic.data[0]).toMatchObject({ type: "model", display_name: "DeepSeek V4.1 Flash" });
  });
});

describe("the real server", () => {
  it("listens on 127.0.0.1 only and applies the Host check on the wire", async () => {
    const t = await setup({ admitted: false, configureKey: true });
    await writeTestToken(t.config.configDir);
    const running = await startBridge(t.config, {
      port: 0,
      fetch: t.machine.fetchFn,
      reads: fakeChain(t.world),
      accountOf: async () => null,
      getPayer: async () => {
        throw new Error("no wallet in this test");
      },
      log: () => {},
      statusEveryMs: 0,
    });
    try {
      const get = (host: string) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
          const req = httpRequest({ host: "127.0.0.1", port: running.port, path: "/local/status", headers: { ...TEST_AUTH, host } }, (res) => {
            let body = "";
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
          });
          req.on("error", reject);
          req.end();
        });
      expect((await get("evil.example")).status).toBe(403);
      const ok = await get(`127.0.0.1:${running.port}`);
      expect(ok.status).toBe(200);
      expect(BridgeStatusSchema.parse(JSON.parse(ok.body)).machines.gateway.admitted).toBe(false);
    } finally {
      await running.close();
    }
  });
});

/** A coding agent's history of about `megabytes` MB of JSON (many turns of code). */
function longHistory(megabytes: number, extra: Record<string, unknown> = {}) {
  const turn = "export const value = computeSomething(input, options); // a line of code\n".repeat(1000);
  const messages: Array<{ role: string; content: string }> = [];
  let size = 0;
  while (size < megabytes * 1_000_000) {
    messages.push({ role: messages.length % 2 === 0 ? "user" : "assistant", content: turn });
    size += JSON.stringify(turn).length + 32;
  }
  return { model: "deepseek/deepseek-v4.1-flash-1017", max_tokens: 1024, messages, ...extra };
}

/** A body that arrives in chunks without content-length (chunked transfer). */
function streamed(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(at, at + 256 * 1024));
      at += 256 * 1024;
    },
  });
}

describe("long coding sessions: AI routes up to 12 MB", () => {
  it("relays an 8 MB /v1/messages request through the seal", async () => {
    const t = await setup();
    const body = longHistory(8);
    const text = JSON.stringify(body);
    expect(text.length).toBeGreaterThan(8_000_000);
    const response = await t.post("/v1/messages", body, { "anthropic-version": "2023-06-01" });
    expect(response.status).toBe(200);
    expect((await json(response)).type).toBe("message");
    expect(t.machine.log.sealedCalls).toHaveLength(1);
    expect((t.machine.log.sealedCalls[0]!.body as { messages: unknown[] }).messages).toHaveLength(body.messages.length);
    expect(t.sign).toHaveBeenCalledTimes(1); // one pack, as for any call: the price is per call
  }, 60_000);

  it("refuses a 13 MB request with 413 before anything is verified, paid or sealed (declared or streamed)", async () => {
    const t = await setup();
    const text = JSON.stringify(longHistory(13));
    expect(text.length).toBeGreaterThan(AI_REQUEST_MAX_BYTES);
    const declared = await t.runtime.app.request("/v1/messages", { method: "POST", headers: { ...TEST_AUTH, host: t.host, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }, body: text });
    expect(declared.status).toBe(413);
    expect(await json(declared)).toMatchObject({ type: "error", error: { type: "request_too_large" } });
    let pulled = 0;
    const counting = streamed(text).pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          pulled += chunk.length;
          controller.enqueue(chunk);
        },
      }),
    );
    const chunked = await t.runtime.app.request("/v1/chat/completions", { method: "POST", headers: { ...TEST_AUTH, host: t.host, "content-type": "application/json" }, body: counting, duplex: "half" } as RequestInit);
    expect(chunked.status).toBe(413);
    expect(pulled).toBeLessThan(AI_REQUEST_MAX_BYTES + 2 * 256 * 1024); // read as a stream, stopped at the limit
    expect(t.machine.log.requests).toEqual([]); // not even the attestation
    expect(t.sign).not.toHaveBeenCalled();
    const status = BridgeStatusSchema.parse(await (await t.runtime.app.request("/local/status", { headers: { ...TEST_AUTH, host: t.host } })).json());
    expect(status.spend.spentToday).toBe("0.00");
    expect(status.leaks.requests).toBe(0);
  }, 60_000);

  it("refuses an Anthropic header over 4 KB without paying", async () => {
    const t = await setup();
    const response = await t.post("/v1/messages", { ...chatBody(), max_tokens: 10 }, { "anthropic-version": "2023-06-01", "anthropic-beta": "b".repeat(5000) });
    expect(response.status).toBe(400);
    expect(t.sign).not.toHaveBeenCalled();
    expect(t.machine.log.sealedCalls).toEqual([]);
  });

  it("says the gateway is busy (503 with Retry-After) without blaming its provider, and keeps the pack", async () => {
    const t = await setup();
    let busy = true;
    const fetchBusy = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (busy && new URL(request.url).pathname === "/sealed/v1") return new Response(JSON.stringify({ error: "this machine is busy: try again shortly" }), { status: 503, headers: { "retry-after": "5" } });
      return t.machine.fetchFn(request);
    }) as typeof globalThis.fetch;
    const runtime = createBridgeRuntime(t.config, {
    localToken: TEST_LOCAL_TOKEN,
      fetch: fetchBusy,
      reads: fakeChain(t.world),
      accountOf: async () => GATEWAY_ACCOUNT,
      getPayer: async () => ({
        payer: createX402Payer({ signer: fakeSigner().signer, guard: createFileSpendGuard({ path: configPath(t.config.configDir, "spend"), caps: t.config.caps }), payToReads: fakeChain(t.world), fetch: fetchBusy }),
        address: t.payerAddress,
        accountId: PAYER_ACCOUNT,
      }),
    });
    const ask = () => runtime.app.request("/v1/messages", { method: "POST", headers: { ...TEST_AUTH, host: t.host, "content-type": "application/json" }, body: JSON.stringify({ ...chatBody(), max_tokens: 10 }) });
    const refused = await ask();
    expect(refused.status).toBe(503);
    expect(JSON.stringify(await refused.json())).toMatch(/busy/);
    busy = false;
    expect((await ask()).status).toBe(200);
    const credits = JSON.parse(await readFile(configPath(t.config.configDir, "credits"), "utf8"));
    expect(credits.credits[0].remaining).toBe(9);
  });
});

describe("POST /v1/messages/count_tokens: a local estimate, never sent", () => {
  it("answers in the Anthropic shape without one request to any machine, nor paying", async () => {
    const t = await setup();
    const body = { model: "deepseek/deepseek-v4.1-flash-1017", system: "You are a coding assistant.", messages: [{ role: "user", content: "Read src/index.ts and explain it." }], tools: [{ name: "Read", input_schema: { type: "object" } }] };
    const response = await t.post("/v1/messages/count_tokens?beta=true", body, { "anthropic-version": "2023-06-01" });
    expect(response.status).toBe(200);
    const answer = await json(response);
    expect(Object.keys(answer)).toEqual(["input_tokens"]);
    expect(answer.input_tokens).toBe(estimateInputTokens(body));
    expect(answer.input_tokens).toBeGreaterThan(20);
    expect(t.machine.log.requests).toEqual([]); // no attestation read, no seal, nothing
    expect(t.sign).not.toHaveBeenCalled();
    const status = BridgeStatusSchema.parse(await (await t.runtime.app.request("/local/status", { headers: { ...TEST_AUTH, host: t.host } })).json());
    expect(status.leaks).toEqual({ sentInClearToUnverifiedBytes: 0, sentEncryptedToVerifiedBytes: 0, requests: 0 });
  });

  it("takes a long session's history (8 MB), and refuses a bad body in the Anthropic error shape", async () => {
    const t = await setup();
    const long = await t.post("/v1/messages/count_tokens", longHistory(8));
    expect(long.status).toBe(200);
    expect((await json(long)).input_tokens).toBeGreaterThan(8_000_000 / 3);
    const bad = await t.post("/v1/messages/count_tokens", { model: "m" });
    expect(bad.status).toBe(400);
    expect(await json(bad)).toMatchObject({ type: "error", error: { type: "invalid_request_error" } });
    expect(t.machine.log.requests).toEqual([]);
  }, 60_000);

  it("estimates on the high side: bytes / 3, a fixed count per image, decoded bytes for other files", () => {
    const text = { model: "m", messages: [{ role: "user", content: "a".repeat(3000) }] };
    expect(estimateInputTokens(text)).toBe(Math.ceil(Buffer.byteLength(JSON.stringify({ messages: text.messages })) / 3));
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(4_000_000) } };
    const withImage = estimateInputTokens({ model: "m", messages: [{ role: "user", content: [image, { type: "text", text: "what is this?" }] }] });
    expect(withImage).toBeGreaterThan(IMAGE_TOKENS);
    expect(withImage).toBeLessThan(IMAGE_TOKENS + 100);
    const pdf = { type: "document", source: { type: "base64", media_type: "application/pdf", data: "A".repeat(4000) } };
    expect(estimateInputTokens({ model: "m", messages: [{ role: "user", content: [pdf] }] })).toBeGreaterThanOrEqual(1000);
    // the model and other settings are not counted
    expect(estimateInputTokens({ model: "x".repeat(1000), max_tokens: 5, messages: [] })).toBe(Math.ceil(Buffer.byteLength('{"messages":[]}') / 3));
  });
});

describe("price by size at the bridge", () => {
  it("a call larger than a pack pays its exact price in x402: a gateway that asks another amount is refused before signing", async () => {
    // the fake gateway asks the old per-call price (0.015) for an 11-unit call (0.165)
    const t = await setup({ behaviour: { offer: { amount: "15000", payTo: GATEWAY_ACCOUNT } } });
    const response = await t.post("/v1/chat/completions", chatBody({ messages: [{ role: "user", content: "x".repeat(11_000_000) }] }));
    expect(response.status).toBe(402);
    expect((await json(response)).error.message).toMatch(/asks 0\.015 USDC, the price of this request's size \(11\.00 MB\) is 0\.165 USDC/);
    expect(t.sign).not.toHaveBeenCalled();
    expect(t.machine.log.sealedCalls).toEqual([]);
    expect(t.machine.log.requests.filter((r) => r.path === "/v1/credits")).toEqual([]);
  }, 60_000);

  it("refuses a model the gateway has no price for, before anything is sent", async () => {
    const t = await setup();
    const response = await t.post("/v1/chat/completions", chatBody({ model: "z-ai/glm-5.3-flash" }));
    expect(response.status).toBe(400);
    expect((await json(response)).error.message).toMatch(/is not sold by the gateway/);
    expect(t.machine.log.requests.filter((r) => r.method === "POST")).toEqual([]);
  });

  it("lists only the models the gateway prices in /v1/models (rehearsal 2, B12: GLM-5.3 Flash was listed)", async () => {
    const t = await setup();
    for (const headers of [{}, { "anthropic-version": "2023-06-01" }]) {
      const response = await t.runtime.app.request("/v1/models", { headers: { ...TEST_AUTH, host: t.host, ...headers } });
      const ids = ((await json(response)).data as Array<{ id: string }>).map((m) => m.id);
      expect(ids.sort()).toEqual(["deepseek/deepseek-v4.1-flash-1017", "z-ai/glm-5.3"]);
    }
  });
});

describe("the verified gateway is reused for 10 minutes only while its admission and GPU attestation last (mutation lane)", () => {
  it("M014: an admission that ends before the 10 minutes makes the bridge verify again, and refuse", async () => {
    let clock = Date.now();
    const t = await setup({ now: () => clock });
    const admission = t.world.admitted.get(`${t.gateway.address}|inference`)!;
    admission.expiresAt = Math.floor(clock / 1000) + 120;
    expect((await t.post("/v1/chat/completions", chatBody())).status).toBe(200);
    clock += 3 * 60_000; // past the admission, within the 10 minutes
    expect((await t.post("/v1/chat/completions", chatBody())).status).toBe(503);
    expect(t.machine.log.sealedCalls).toHaveLength(1);
  });

  it("M015: a GPU attestation that ends before the 10 minutes makes the bridge verify again, and refuse", async () => {
    let clock = Date.now();
    const expiresAt = new Date(clock + 120_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const t = await setup({ now: () => clock, behaviour: { modelAttestation: (m) => signedModelAttestation(m, { expiresAt }) } });
    expect((await t.post("/v1/chat/completions", chatBody())).status).toBe(200);
    clock += 3 * 60_000; // past the GPU attestation, within the 10 minutes
    const refused = await t.post("/v1/chat/completions", chatBody());
    expect(refused.status).toBe(503);
    expect(JSON.stringify(await refused.json())).toMatch(/GPU link not verified/);
    expect(t.machine.log.sealedCalls).toHaveLength(1);
  });
});
