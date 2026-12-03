import { describe, expect, it } from "vitest";
import { GATEWAY_MODELS } from "../src/models.ts";
import type { ProviderSession } from "../src/provider.ts";
import { callUpstream, MAX_OUTPUT_TOKENS, upstreamBody } from "../src/upstream.ts";

describe("the call to the provider", () => {
  it("forwards only two Anthropic headers, printable, to the fixed base URL, never the client's provider field", async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const session = {
      check: {} as ProviderSession["check"],
      fetch: async (url: string, init?: RequestInit) => {
        seen.push({ url, headers: init!.headers as Record<string, string>, body: JSON.parse(String(init!.body)) });
        return new Response(JSON.stringify({ usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "x-receipt-id": "r1" } });
      },
      verifyReceipt: async () => ({ ok: true, detail: "" }),
    } satisfies ProviderSession;
    const base = { session, baseURL: "https://api.redpill.ai/v1", apiKey: "test-api-key", kind: "anthropic" as const, model: GATEWAY_MODELS[0]!, signal: new AbortController().signal };
    await callUpstream({
      ...base,
      body: { messages: [], provider: { url: "http://169.254.169.254/" }, stream: true },
      forwardHeaders: { "anthropic-version": "2023-06-01\r\nx-injected: 1", "anthropic-beta": "tools-2024", host: "evil.example", authorization: "Bearer other" },
    });
    expect(seen[0]!.url).toBe("https://api.redpill.ai/v1/messages");
    expect(seen[0]!.headers).toEqual({ "content-type": "application/json", accept: "application/json", authorization: "Bearer test-api-key", "anthropic-version": "2023-06-01", "anthropic-beta": "tools-2024" });
    expect(seen[0]!.body).not.toHaveProperty("provider");
    expect(seen[0]!.body["stream"]).toBe(false);
  });
});

describe("the body sent to the provider", () => {
  it("asks for one completion only: n, best_of and log probabilities are removed, output capped", () => {
    const model = GATEWAY_MODELS[0]!;
    const out = upstreamBody("openai", { messages: [{ role: "user", content: "hi" }], n: 128, best_of: 20, logprobs: true, top_logprobs: 20, max_tokens: 1_000_000, max_completion_tokens: 50_000, temperature: 0.2 }, model);
    for (const field of ["n", "best_of", "logprobs", "top_logprobs"]) expect(out).not.toHaveProperty(field);
    expect(out).toMatchObject({ model: model.id, stream: false, max_tokens: MAX_OUTPUT_TOKENS, max_completion_tokens: MAX_OUTPUT_TOKENS, temperature: 0.2 });
  });
});
