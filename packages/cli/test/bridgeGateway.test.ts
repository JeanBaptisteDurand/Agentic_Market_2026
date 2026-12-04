/**
 * Long coding sessions end to end: the real bridge (its HTTP app, the gateway client, the x402
 * payer with I11 and I16, the sealed format, the receipt check) against the real gateway
 * (`installGateway` on the kit's `Machine`, built with `GATEWAY_MACHINE_LIMITS` as in production),
 * with a fake model provider, a mock facilitator and fake chain reads. Nothing touches a network.
 */
import { join } from "node:path";
import { AI_REQUEST_MAX_BYTES, BridgeStatusSchema, type BridgeStatus } from "@am/sdk";
import { CostMeter, createLogger, createMachineKeys, createMockAttester, Machine, PaymentGate } from "@am/enclave-kit";
import { createMockAdmission, createMockErc8004, createMockFacilitator, createMockHedera, createMockPayers, createMockRegistryOperator } from "@am/enclave-kit/testing";
import { CreditBook, GATEWAY_MACHINE_LIMITS, installGateway, ProviderGuard, type ProviderSession } from "@am/gateway";
import type { ClientHederaSigner } from "@x402/hedera";
import { keccak256, toBytes } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChainReads } from "../src/chain.ts";
import { configPath, envName, resolveConfig } from "../src/config.ts";
import { createBridgeRuntime } from "../src/bridge/up.ts";
import { createX402Payer } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { tempDir, testAccount } from "./helpers.ts";

const GATEWAY_URL = "https://gateway.example";
const PAYER_ACCOUNT = "0.0.8123";
const FLASH = "deepseek/deepseek-v4.1-flash-1017";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

/** RedPill behind a fake ACI check: every request is recorded, every answer has a receipt id. */
function fakeProvider() {
  const self = {
    calls: [] as Array<{ url: string; bytes: number; messages: number }>,
    async verify(): Promise<{ ok: true; session: ProviderSession }> {
      const verifiedAt = Date.now();
      return {
        ok: true,
        session: {
          check: { provider: "redpill", verifiedAt, expiresAt: verifiedAt + 3_600_000, reportHash: keccak256(toBytes("report")), composeHash: "ab".repeat(32), verdict: "VERIFIED (4 pass)" },
          async fetch(url, init) {
            const text = String(init?.body);
            self.calls.push({ url, bytes: Buffer.byteLength(text), messages: (JSON.parse(text) as { messages: unknown[] }).messages.length });
            const answer = { id: "msg_1", type: "message", role: "assistant", model: FLASH, content: [{ type: "text", text: "Done." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 2_000_000, output_tokens: 10 } };
            return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json", "x-receipt-id": `rcpt-${self.calls.length}` } });
          },
          async verifyReceipt() {
            return { ok: true, detail: "VERIFIED" };
          },
        },
      };
    },
  };
  return self;
}

async function world() {
  const payer = testAccount("long-session payer");
  const payerAddress = payer.address.toLowerCase() as `0x${string}`;
  const keys = await createMachineKeys();
  const log = createLogger({ sink: () => {} });
  const facilitator = createMockFacilitator();
  const verify = facilitator.verify.bind(facilitator);
  const settle = facilitator.settle.bind(facilitator);
  facilitator.verify = async (payload, requirements) => verify({ ...payload, payload: { ...payload.payload, payer: PAYER_ACCOUNT } }, requirements);
  facilitator.settle = async (payload, requirements) => settle({ ...payload, payload: { ...payload.payload, payer: PAYER_ACCOUNT } }, requirements);
  let machine: Machine | null = null;
  machine = await Machine.create(
    {
      role: "inference",
      imageVersion: "0.1.0-test",
      publicUrl: GATEWAY_URL,
      enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
      identity: { name: "test gateway", description: "A gateway in a test.", services: [] },
      pollMs: { funding: 5, admission: 5, retry: 5 },
      maxInFlightPerPayer: 20,
      ...GATEWAY_MACHINE_LIMITS,
    },
    {
      keys,
      attester: createMockAttester(),
      hedera: createMockHedera(),
      admission: createMockAdmission(true),
      erc8004: createMockErc8004({ owner: keys.address }),
      registry: createMockRegistryOperator(),
      payments: new PaymentGate({ facilitators: [facilitator], payTo: () => machine?.payTo ?? null, log }),
      payers: createMockPayers({ [PAYER_ACCOUNT]: payerAddress }),
      log,
    },
  );
  machines.push(machine);
  const provider = fakeProvider();
  installGateway({ machine, guard: new ProviderGuard({ verifier: provider, retryMs: 0 }), credits: new CreditBook({ machine: keys.address, signer: keys.account }), costs: new CostMeter(), log, upstream: { baseURL: "https://api.redpill.ai/v1", apiKey: "rp-test-key-not-real" } });
  await machine.start();
  const gateway = machine;

  // The chain: the gateway's key admitted for inference, its ERC-8004 wallet (212 is the mock's first id).
  const reads: ChainReads = {
    chainId: async () => 296,
    isAdmitted: async (address, role) => address.toLowerCase() === keys.address && role === "inference",
    admissionOf: async (address) => (address.toLowerCase() === keys.address ? { hpkeKey: keys.hpkePublicKey, admittedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 86_400 } : null),
    evmAddressOf: async (id) => (id === gateway.payTo ? keys.address : null),
    agentWalletOf: async (id) => (id === 212n ? keys.address : null),
    skillLatest: async () => null,
    skillGet: async () => null,
    receiptUsed: async () => false,
    averageRatingX100: async () => 0n,
  };

  // HTTP to the gateway goes to its app; every request is counted.
  const requests: Array<{ method: string; path: string }> = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({ method: request.method, path: new URL(request.url).pathname });
    return gateway.app.fetch(request);
  }) as typeof globalThis.fetch;

  const home = await tempDir();
  const configDir = join(home, "cfg");
  const config = await resolveConfig({ env: { HOME: home, [envName("CONFIG_DIR")]: configDir, [envName("GATEWAY_URL")]: GATEWAY_URL }, home });
  const sign = vi.fn(async () => "mock-ok");
  const signer: ClientHederaSigner = { accountId: PAYER_ACCOUNT, createPartiallySignedTransferTransaction: sign };
  const guard = createFileSpendGuard({ path: configPath(configDir, "spend"), caps: config.caps });
  const runtime = createBridgeRuntime(config, {
    fetch: fetchFn,
    reads,
    accountOf: async () => gateway.payTo,
    getPayer: async () => ({ payer: createX402Payer({ signer, guard, payToReads: reads, fetch: fetchFn }), address: payerAddress, accountId: PAYER_ACCOUNT, signMessage: (message: string) => payer.signMessage({ message }) }),
  });
  const host = `127.0.0.1:${config.bridgePort}`;
  const post = (path: string, text: string, headers: Record<string, string> = {}) =>
    runtime.app.request(path, { method: "POST", headers: { host, "content-type": "application/json", "anthropic-version": "2023-06-01", ...headers }, body: text });
  const status = async (): Promise<BridgeStatus> => BridgeStatusSchema.parse(await (await runtime.app.request("/local/status", { headers: { host } })).json());
  return { gateway, provider, facilitator, requests, sign, post, status };
}

/** A coding agent's history of about `megabytes` MB of JSON (many turns of code). */
function history(megabytes: number): string {
  const turn = "export const value = computeSomething(input, options); // a line of code\n".repeat(1000);
  const messages: Array<{ role: string; content: string }> = [];
  let size = 0;
  while (size < megabytes * 1_000_000) {
    messages.push({ role: messages.length % 2 === 0 ? "user" : "assistant", content: turn });
    size += JSON.stringify(turn).length + 32;
  }
  return JSON.stringify({ model: FLASH, max_tokens: 1024, messages });
}

describe("a long coding session through the bridge and the gateway", () => {
  it("an 8 MB /v1/messages request goes through, paid by one credit like any call; a 13 MB one gets 413 before anything is paid", async () => {
    const w = await world();
    const eight = history(8);
    expect(eight.length).toBeGreaterThan(8_000_000);
    const response = await w.post("/v1/messages", eight);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ type: "message", content: [{ type: "text", text: "Done." }] });
    // the provider got the whole history, once
    expect(w.provider.calls).toHaveLength(1);
    expect(w.provider.calls[0]!.messages).toBe((JSON.parse(eight) as { messages: unknown[] }).messages.length);
    expect(w.provider.calls[0]!.bytes).toBeGreaterThan(8_000_000);
    // one pack bought (0.15 USDC for 10 calls): the size does not change the price
    expect(w.sign).toHaveBeenCalledTimes(1);
    const after8 = await w.status();
    expect(after8.spend.spentToday).toBe("0.15");
    expect(after8.leaks.sentInClearToUnverifiedBytes).toBe(0);
    expect(after8.leaks.sentEncryptedToVerifiedBytes).toBeGreaterThan(8_000_000);
    const sealedBefore = w.requests.filter((r) => r.path === "/sealed/v1").length;
    const verifiedBefore = w.facilitator.verified.length;

    const thirteen = history(13);
    expect(thirteen.length).toBeGreaterThan(AI_REQUEST_MAX_BYTES);
    const refused = await w.post("/v1/messages", thirteen);
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({ type: "error", error: { type: "request_too_large" } });
    // nothing sent to the gateway, nothing signed or paid, nothing counted
    expect(w.requests.filter((r) => r.path === "/sealed/v1").length).toBe(sealedBefore);
    expect(w.facilitator.verified.length).toBe(verifiedBefore);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.provider.calls).toHaveLength(1);
    const after13 = await w.status();
    expect(after13.spend.spentToday).toBe("0.15");
    expect(after13.leaks).toEqual(after8.leaks);
  }, 120_000);

  it("count_tokens on the same history is answered by the bridge alone", async () => {
    const w = await world();
    const response = await w.post("/v1/messages/count_tokens", history(8));
    expect(response.status).toBe(200);
    expect((await response.json()) as { input_tokens: number }).toEqual({ input_tokens: expect.any(Number) });
    expect(w.requests).toEqual([]);
    expect(w.provider.calls).toHaveLength(0);
    expect(w.sign).not.toHaveBeenCalled();
  }, 60_000);
});
