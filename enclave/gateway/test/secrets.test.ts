import type { Machine } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createTestGateway, stopAll } from "./helpers.ts";

const machines: Machine[] = [];
afterEach(() => stopAll(machines));

describe("keys never leave the gateway", () => {
  it("no route returns or logs the machine's private keys or the provider's API key", async () => {
    const lines: string[] = [];
    const g = await createTestGateway({ logSink: (line) => lines.push(line) });
    machines.push(g.machine);
    await g.boot();
    const keys = g.machine.keys;
    const secp = Buffer.from(keys.privateKeyBytesForHederaSdk());
    const hpke = Buffer.from(new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.hpke.privateKey as Parameters<typeof crypto.subtle.exportKey>[1])).subarray(-32));
    const forbidden = [secp.toString("hex"), secp.toString("base64"), hpke.toString("hex"), hpke.toString("base64"), "rp-test-key-not-real"];

    const texts: string[] = [];
    const clear = async (path: string, init?: RequestInit) => {
      const response = await g.machine.app.request(path, init);
      texts.push(await response.text(), JSON.stringify([...response.headers]));
      return response;
    };
    for (const path of ["/health", "/attestation", "/.well-known/agent-registration.json", "/v1/models", "/model-attestation", "/model-attestation?model=z-ai%2Fglm-5.3"]) await clear(path);
    const required = await clear("/v1/credits", { method: "POST", body: "{}" });
    const bought = await clear("/v1/credits", { method: "POST", body: "{}", headers: { "payment-signature": payFor(required).header } });
    expect(bought.status).toBe(200);
    const { token } = JSON.parse(texts[texts.length - 2]!) as { token: string };
    for (const body of [{ model: "deepseek/deepseek-v4.1-flash-1017", messages: [{ role: "user", content: "hi" }] }, { model: "nope" }]) {
      const { outer, inner } = await g.sealed("/v1/chat/completions", body, { headers: { "x-credit-token": token } });
      texts.push(JSON.stringify(inner), JSON.stringify([...outer.headers]));
    }
    g.provider.failing = "down";
    g.guard.invalidate("test");
    const { outer } = await g.sealed("/v1/messages", { model: "deepseek/deepseek-v4.1-flash-1017", max_tokens: 5, messages: [] });
    texts.push(await outer.text());
    await g.machine.ledger.flush();
    for (const messages of g.hedera.messages.values()) for (const m of messages) texts.push(new TextDecoder().decode(m));

    const all = [...texts, ...lines].join("\n").toLowerCase();
    for (const secret of forbidden) expect(all).not.toContain(secret.toLowerCase());
    // the API key did reach RedPill, and only there
    expect(g.provider.calls[0]!.headers["authorization"]).toBe("Bearer rp-test-key-not-real");
  });
});
