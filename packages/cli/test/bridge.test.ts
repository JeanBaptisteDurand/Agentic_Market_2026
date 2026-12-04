import { request as httpRequest } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BridgeStatusSchema, signedReceiptFromJson } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { MAX_REQUEST_BYTES } from "../src/bridge/app.ts";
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
import { tempDir, testAccount } from "./helpers.ts";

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
    fetch: machine.fetchFn,
    reads,
    accountOf: async () => GATEWAY_ACCOUNT,
    getPayer: async () => ({ payer, address: payerAddress, accountId: PAYER_ACCOUNT, signMessage: (message: string) => testAccount("payer").signMessage({ message }) }),
    ...(options.now ? { now: options.now } : {}),
  });
  const host = `127.0.0.1:${config.bridgePort}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    runtime.app.request(path, { method: "POST", headers: { host, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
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
    const status = await json(await t.runtime.app.request("/local/status", { headers: { host: t.host } }));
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

    const status = BridgeStatusSchema.parse(await (await t.runtime.app.request("/local/status", { headers: { host: t.host } })).json());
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
      { "anthropic-version": "2023-06-01", "anthropic-beta": "tools-2025", authorization: "Bearer local-token", "x-api-key": "should-not-travel" },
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
      fetch: refusing,
      reads: fakeChain(t.world),
      accountOf: async () => GATEWAY_ACCOUNT,
      getPayer: async () => ({
        payer: createX402Payer({ signer: fakeSigner().signer, guard: createFileSpendGuard({ path: configPath(t.config.configDir, "spend"), caps: t.config.caps }), payToReads: fakeChain(t.world), fetch: refusing }),
        address: t.payerAddress,
        accountId: PAYER_ACCOUNT,
      }),
    });
    const response = await runtime.app.request("/v1/chat/completions", { method: "POST", headers: { host: t.host, "content-type": "application/json" }, body: JSON.stringify(chatBody()) });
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
      const response = await t.runtime.app.request("/local/status", { headers: { host } });
      expect(response.status, host).toBe(403);
    }
    const blocked = await t.runtime.app.request("/v1/chat/completions", { method: "POST", headers: { host: "rebound.example:8402", "content-type": "application/json" }, body: JSON.stringify(chatBody()) });
    expect(blocked.status).toBe(403);
    expect(t.machine.log.requests).toEqual([]);
    expect((await t.runtime.app.request("/local/status", { headers: { host: `localhost:${t.config.bridgePort}` } })).status).toBe(200);
  });

  it("refuses a web page's origin and a non-JSON POST", async () => {
    const t = await setup();
    expect((await t.post("/v1/chat/completions", chatBody(), { origin: "https://evil.example" })).status).toBe(403);
    const plain = await t.runtime.app.request("/v1/chat/completions", { method: "POST", headers: { host: t.host, "content-type": "text/plain" }, body: JSON.stringify(chatBody()) });
    expect(plain.status).toBe(415);
    expect(t.machine.log.requests).toEqual([]);
  });

  it("refuses a request above 1 MB before contacting the gateway", async () => {
    const t = await setup();
    const big = chatBody({ messages: [{ role: "user", content: "x".repeat(MAX_REQUEST_BYTES) }] });
    const response = await t.post("/v1/chat/completions", big);
    expect(response.status).toBe(413);
    expect(t.machine.log.requests).toEqual([]);
  });

  it("lists the gateway's models in the OpenAI and the Anthropic forms", async () => {
    const t = await setup();
    const openai = await json(await t.runtime.app.request("/v1/models", { headers: { host: t.host } }));
    expect(openai.data.map((m: { id: string }) => m.id)).toContain("deepseek/deepseek-v4.1-flash-1017");
    const anthropic = await json(await t.runtime.app.request("/v1/models", { headers: { host: t.host, "anthropic-version": "2023-06-01" } }));
    expect(anthropic.data[0]).toMatchObject({ type: "model", display_name: "DeepSeek V4.1 Flash" });
  });
});

describe("the real server", () => {
  it("listens on 127.0.0.1 only and applies the Host check on the wire", async () => {
    const t = await setup({ admitted: false, configureKey: true });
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
          const req = httpRequest({ host: "127.0.0.1", port: running.port, path: "/local/status", headers: { host } }, (res) => {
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
