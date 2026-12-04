import { aiSizeUnits, canonicalJsonBytes, decodeHcsMessage, sealedBytesOf, hashBody, LedgerLineMessageSchema, receiptHash, verifyReceipt } from "@am/sdk";
import { verifyDocument, type Machine } from "@am/enclave-kit";
import { payFor, readPaymentRequired } from "@am/enclave-kit/testing";
import { keccak256, sha256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { CreditBook, creditProofMessage, decodeCreditToken } from "../src/credits.ts";
import { GatewayEnvSchema } from "../src/env.ts";
import { MAX_OUTPUT_TOKENS } from "../src/upstream.ts";
import { createTestGateway, stopAll, type TestGateway } from "./helpers.ts";

const machines: Machine[] = [];
afterEach(() => stopAll(machines));

const FLASH = "deepseek/deepseek-v4.1-flash-1017";
const chat = (text = "Hello", model: string = FLASH) => ({ model, messages: [{ role: "user", content: text }] });

async function bootedGateway(options: Parameters<typeof createTestGateway>[0] = {}): Promise<TestGateway> {
  const g = await createTestGateway(options);
  machines.push(g.machine);
  await g.boot();
  return g;
}

/** Buys a pack with x402: the 402, then the paid retry. */
async function buyPack(g: TestGateway, model: string = FLASH, payer = "0.0.8001") {
  const ask = () => g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ model }), headers: { "content-type": "application/json" } });
  const required = await ask();
  expect(required.status).toBe(402);
  const { header } = payFor(required, { payer });
  const paid = await g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ model }), headers: { "content-type": "application/json", "payment-signature": header } });
  expect(paid.status).toBe(200);
  expect(paid.headers.get("payment-response")).toBeTruthy();
  return (await paid.json()) as { token: string; requests: number; model: string; payer: string; expiresAt: string };
}

describe("I2: no verified provider, nothing forwarded", () => {
  it("a fake provider proof gives 503 and no upstream call, on the sealed route and when selling credits", async () => {
    const g = await bootedGateway();
    g.provider.failing = "id-1 failed";
    const sealed = await g.sealed("/v1/chat/completions", chat("my private code"));
    expect(sealed.outer.status).toBe(503);
    expect(await sealed.outer.json()).toEqual({ error: "model provider not verified: id-1 failed" });
    const credits = await g.machine.app.request("/v1/credits", { method: "POST", body: "{}" });
    expect(credits.status).toBe(503);
    const attestation = await g.machine.app.request("/model-attestation");
    expect(attestation.status).toBe(503);
    expect(await attestation.json()).toMatchObject({ ok: false, reason: "model provider not verified: id-1 failed" });
    expect(g.provider.calls).toHaveLength(0);
    expect(g.facilitator.verified).toHaveLength(0);
  });

  it("an expired provider proof gives 503 and no upstream call", async () => {
    const g = await bootedGateway();
    g.provider.expired = true;
    const sealed = await g.sealed("/v1/chat/completions", chat());
    expect(sealed.outer.status).toBe(503);
    expect(g.provider.calls).toHaveLength(0);
  });

  it("a provider receipt that does not verify: no charge, and the provider is checked again before the next call", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    g.provider.badReceipts = true;
    const first = await g.sealed("/v1/chat/completions", chat(), { headers: { "x-credit-token": pack.token } });
    expect(first.inner?.status).toBe(502);
    expect(first.inner?.receipt).toBeNull();
    expect(g.credits.remaining(decodeCreditToken(pack.token)!.id)).toBe(10);
    g.provider.failing = "quote did not verify";
    const second = await g.sealed("/v1/chat/completions", chat(), { headers: { "x-credit-token": pack.token } });
    expect(second.outer.status).toBe(503);
    expect(g.provider.calls).toHaveLength(1);
  });
});

describe("I9: 10 requests on one pack", () => {
  it("1 purchase, 10 signed receipts, 10 ledger lines; the 11th asks to pay again", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    expect(pack).toMatchObject({ requests: 10, model: FLASH, payer: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" });
    const fields = decodeCreditToken(pack.token)!;
    expect(fields.machine).toBe(g.machine.keys.address);

    const attestation = (await (await g.machine.app.request("/model-attestation")).json()) as Record<string, unknown>;
    const { signature: _signature, ...unsigned } = attestation;
    const expectedGpuCheck = sha256(canonicalJsonBytes(unsigned));

    const receipts = [];
    for (let i = 0; i < 10; i++) {
      const { outer, inner, plaintext } = await g.sealed("/v1/chat/completions", chat(`question ${i}`), { headers: { "x-credit-token": pack.token } });
      expect(outer.status).toBe(200);
      expect(inner!.status).toBe(200);
      const checked = await verifyReceipt(inner!.receipt, { expectedSigner: g.machine.keys.address });
      expect(checked.ok).toBe(true);
      expect(inner!.receipt!.receipt).toMatchObject({
        role: "inference",
        skillVersion: "",
        payer: pack.payer,
        amount: "15000",
        payment: `credit:${fields.id}-1u`,
        requestHash: hashBody(plaintext),
        gpuCheckHash: expectedGpuCheck,
      });
      receipts.push(inner!.receipt!);
    }
    expect(g.facilitator.settled).toHaveLength(1);
    expect(g.provider.calls).toHaveLength(10);

    await g.machine.ledger.flush();
    const lines = g.hedera.messages.get(g.machine.state.ledgerTopic!)!.map((m) => decodeHcsMessage(LedgerLineMessageSchema, m));
    const revenue = lines.filter((l) => l.ok && l.message.line.kind === "revenue").map((l) => (l.ok ? l.message.line : null)!);
    expect(revenue).toHaveLength(10);
    expect(revenue.every((line) => line.txId === fields.purchaseTx && line.counterparty === "0.0.8001" && line.amount === "15000")).toBe(true);
    expect(revenue.map((line) => line.receiptHash)).toEqual(receipts.map((r) => receiptHash(r.receipt)));

    const eleventh = await g.sealed("/v1/chat/completions", chat(), { headers: { "x-credit-token": pack.token } });
    expect(eleventh.outer.status).toBe(402);
    expect(eleventh.outer.headers.get("x-credit-refused")).toBe("credit pack used up");
    expect(g.provider.calls).toHaveLength(10);
  });
});

describe("credit tokens", () => {
  it("refuses the token of another payer (proof by another key), a forged token, and a token for another model", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    const id = decodeCreditToken(pack.token)!.id;
    const someoneElse = privateKeyToAccount(keccak256(toBytes("gateway test: another payer")));
    const body = chat();
    const proof = await someoneElse.signMessage({ message: creditProofMessage(id, body) });
    const stolen = await g.sealed("/v1/chat/completions", body, { headers: { "x-credit-token": pack.token, "x-credit-proof": proof } });
    expect(stolen.outer.status).toBe(402);
    expect(stolen.outer.headers.get("x-credit-refused")).toBe("credit token of another payer");

    const [payload, signature] = pack.token.split(".") as [string, string];
    const tampered = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    tampered.requests = 1000;
    const forged = `${Buffer.from(JSON.stringify(tampered)).toString("base64url")}.${signature}`;
    const refused = await g.sealed("/v1/chat/completions", chat(), { headers: { "x-credit-token": forged } });
    expect(refused.outer.headers.get("x-credit-refused")).toBe("credit token not signed by this machine");

    const otherModel = await g.sealed("/v1/chat/completions", chat("hi", "z-ai/glm-5.3"), { headers: { "x-credit-token": pack.token } });
    expect(otherModel.outer.status).toBe(402);
    expect(g.provider.calls).toHaveLength(0);
    expect(g.credits.remaining(id)).toBe(10);
  });

  it("in the default configuration, refuses a bare token (a stolen token alone spends nothing)", async () => {
    expect(GatewayEnvSchema.parse({ REDPILL_API_KEY: "rp-test-key-not-real" }).CREDIT_PROOF).toBe("required");
    const g = await bootedGateway();
    const book = new CreditBook({ machine: g.machine.keys.address, signer: g.machine.keys.account });
    const purchase = await book.issue({ payer: { accountId: "0.0.8001", evmAddress: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" }, model: FLASH, requests: 10, perRequest: 15_000n, purchaseTx: "0.0.7000-1796900001-000000042" });
    expect(await book.use(purchase.token, { model: FLASH, body: chat() })).toEqual({ refused: "credit proof required" });
    expect(book.remaining(decodeCreditToken(purchase.token)!.id)).toBe(10);
  });

  it("with proofs required, serves the payer's own proof and refuses a token without one", async () => {
    const g = await bootedGateway({ requireProof: true });
    const payer = privateKeyToAccount(keccak256(toBytes("gateway test: the payer")));
    // the payer account 0.0.8001 resolves to this key's address
    (g.payers as { evmAddressOf(a: string): Promise<string | null> }).evmAddressOf = async () => payer.address.toLowerCase();
    const pack = await buyPack(g);
    expect(pack.payer).toBe(payer.address.toLowerCase());
    const bare = await g.sealed("/v1/chat/completions", chat(), { headers: { "x-credit-token": pack.token } });
    expect(bare.outer.headers.get("x-credit-refused")).toBe("credit proof required");
    const body = chat("with proof");
    const proof = await payer.signMessage({ message: creditProofMessage(decodeCreditToken(pack.token)!.id, body) });
    const served = await g.sealed("/v1/chat/completions", body, { headers: { "x-credit-token": pack.token, "x-credit-proof": proof } });
    expect(served.inner?.status).toBe(200);
  });
});

describe("one call paid in x402, without credit", () => {
  it("costs 0.015 USDC with DeepSeek V4.1 Flash and 0.05 USDC with GLM-5.3, with the bazaar extension", async () => {
    const g = await bootedGateway();
    for (const [model, amount] of [[FLASH, "15000"], ["z-ai/glm-5.3", "50000"]] as const) {
      const { outer } = await g.sealed("/v1/chat/completions", chat("hi", model));
      expect(outer.status).toBe(402);
      const required = readPaymentRequired(outer);
      expect(required.accepts[0]).toMatchObject({ amount, asset: "0.0.429274", payTo: g.machine.payTo });
      expect(required.extensions?.["bazaar"]).toBeTruthy();
      const paid = await g.sealed("/v1/chat/completions", chat("hi", model), { payment: payFor(outer).header });
      expect(paid.inner?.receipt?.receipt.amount).toBe(amount);
    }
    const packPrice = readPaymentRequired(await g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ model: "z-ai/glm-5.3" }) }));
    expect(packPrice.accepts[0]!.amount).toBe("500000");
  });

  it("one payment never buys two packs nor serves two calls, and a replay reaches no upstream", async () => {
    const g = await bootedGateway();
    const ask = () => g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ model: FLASH }) });
    const { header } = payFor(await ask());
    const buy = () => g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ model: FLASH }), headers: { "payment-signature": header } });
    expect((await buy()).status).toBe(200);
    const second = await buy();
    expect(second.status).toBe(402);
    expect(((await second.json()) as { error?: string }).error).toMatch(/already used/);

    const { outer } = await g.sealed("/v1/chat/completions", chat("hi"));
    const payment = payFor(outer).header;
    expect((await g.sealed("/v1/chat/completions", chat("first"), { payment })).inner?.status).toBe(200);
    const upstreamCalls = g.provider.calls.length;
    const replay = await g.sealed("/v1/chat/completions", chat("second"), { payment });
    expect(replay.outer.status).toBe(402);
    expect(g.provider.calls.length).toBe(upstreamCalls);
  });

  it("refuses an unknown model inside the seal, without asking for a payment", async () => {
    const g = await bootedGateway();
    const { outer, inner } = await g.sealed("/v1/chat/completions", chat("hi", "openai/gpt-9"));
    expect(outer.status).toBe(200);
    expect(inner).toMatchObject({ status: 400, receipt: null });
  });
});

describe("/v1/messages (Anthropic format)", () => {
  it("is relayed to the same RedPill route with the same receipts and limits", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    const { inner } = await g.sealed("/v1/messages", { model: FLASH, max_tokens: 100_000, stream: true, messages: [{ role: "user", content: "hi" }] }, { headers: { "x-credit-token": pack.token, "anthropic-version": "2023-06-01" } });
    expect(inner?.status).toBe(200);
    expect((await verifyReceipt(inner!.receipt, { expectedSigner: g.machine.keys.address })).ok).toBe(true);
    const call = g.provider.calls[0]!;
    expect(call.url).toBe("https://api.redpill.ai/v1/messages");
    expect(call.body).toMatchObject({ model: FLASH, stream: false, max_tokens: MAX_OUTPUT_TOKENS });
    expect(call.headers["authorization"]).toBe("Bearer rp-test-key-not-real");
    expect(call.headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("caps requests in flight at 20 per payer", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    const second = await buyPack(g);
    const third = await buyPack(g);
    g.provider.hold = true;
    const tokens = [pack.token, second.token, third.token];
    const inFlight = Array.from({ length: 20 }, (_, i) => g.sealed("/v1/messages", { model: FLASH, max_tokens: 10, messages: [{ role: "user", content: `q${i}` }] }, { headers: { "x-credit-token": tokens[Math.floor(i / 10)]! } }));
    while (g.provider.calls.length < 20) await new Promise((r) => setTimeout(r, 5));
    const extra = await g.sealed("/v1/messages", { model: FLASH, max_tokens: 10, messages: [{ role: "user", content: "one too many" }] }, { headers: { "x-credit-token": third.token } });
    expect(extra.inner).toMatchObject({ status: 429, receipt: null });
    g.provider.release();
    const done = await Promise.all(inFlight);
    expect(done.every((r) => r.inner?.status === 200)).toBe(true);
  });


  it("stops reading a chunked POST /v1/credits without content-length at 4 KB", async () => {
    const g = await bootedGateway();
    let pulled = 0;
    const chunk = new Uint8Array(1024).fill(0x20);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 10 * 1024 * 1024) return controller.close();
        pulled += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const response = await g.machine.app.request("/v1/credits", { method: "POST", body, duplex: "half" } as RequestInit);
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(4096 + 4 * chunk.length);
  });
});

describe("in the clear", () => {
  it("lists the models with their prices", async () => {
    const g = await bootedGateway();
    const models = (await (await g.machine.app.request("/v1/models")).json()) as { data: Array<{ id: string; pricing: { pack: { price: string }; perCall: string } }> };
    expect(models.data.map((m) => [m.id, m.pricing.pack.price, m.pricing.perCall])).toEqual([
      [FLASH, "0.15", "0.015"],
      ["z-ai/glm-5.3", "0.50", "0.05"],
    ]);
  });

  it("serves /model-attestation signed by the machine key", async () => {
    const g = await bootedGateway();
    const doc = (await (await g.machine.app.request(`/model-attestation?model=${encodeURIComponent("z-ai/glm-5.3")}`)).json()) as Record<string, unknown>;
    expect(doc).toMatchObject({ v: 1, provider: "redpill", model: "z-ai/glm-5.3", verifier: "@phala/aci-verifier@0.11.1", ok: true });
    expect(doc["verifiedAt"]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(await verifyDocument(doc, g.machine.keys.address)).toEqual({ ok: true, signer: g.machine.keys.address });
  });

  it("refuses paid calls before the admission", async () => {
    const g = await createTestGateway({ admitted: false });
    machines.push(g.machine);
    await g.machine.admission.refresh();
    expect((await g.machine.app.request("/v1/credits", { method: "POST", body: "{}" })).status).toBe(503);
    expect((await g.sealed("/v1/chat/completions", chat())).outer.status).toBe(503);
    expect(g.provider.calls).toHaveLength(0);
  });

  it("counts the model's cost, to declare it off chain", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    await g.sealed("/v1/chat/completions", chat(), { headers: { "x-credit-token": pack.token } });
    // 20 000 input tokens at 0.30 $/M and 1 000 output tokens at 1.20 $/M = 0.0072 $
    expect(g.costs.pending("redpill")).toBe(7_200n);
  });
});

describe("long coding sessions: AI bodies up to 12 MB", () => {
  /** A coding agent's history: many turns of code, `megabytes` of JSON in all. */
  const history = (megabytes: number) => {
    const turn = `${"export const value = computeSomething(input, options); // line of code\n".repeat(1000)}`;
    const messages: Array<{ role: string; content: string }> = [];
    let size = 0;
    while (size < megabytes * 1_000_000) {
      messages.push({ role: messages.length % 2 === 0 ? "user" : "assistant", content: turn });
      size += turn.length + 40;
    }
    return { model: FLASH, max_tokens: 1024, messages };
  };

  it("the machine is built with GATEWAY_MACHINE_LIMITS: 12 MB of body plus 64 KiB, no global bound in the kit; large calls 8 at once, 3 per payer (less than half the pool)", async () => {
    const { AI_SEALED_MAX_BYTES } = await import("@am/sdk");
    const { GATEWAY_LARGE_CALLS, GATEWAY_MACHINE_LIMITS } = await import("../src/gateway.ts");
    expect(GATEWAY_MACHINE_LIMITS).toEqual({ maxSealedBytes: AI_SEALED_MAX_BYTES });
    expect(GATEWAY_LARGE_CALLS).toEqual({ maxConcurrent: 8, maxPerPayer: 3 });
    expect(GATEWAY_LARGE_CALLS.maxPerPayer * 2).toBeLessThan(GATEWAY_LARGE_CALLS.maxConcurrent);
    const g = await bootedGateway();
    expect(g.machine.maxSealedBytes).toBe(12_000_000 + 65_536);
  });

  it("senders who trickle large bodies fill the large pool only: the next large one gets 503 before its body is read; calls of 1 MB or less and a 13 MB 413 still go through (8 large at once)", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    // 8 chunked uploads (no declared size) that never send their body: the reviewer's attack, unpaid
    const streams: Array<ReadableStreamDefaultController<Uint8Array>> = [];
    const trickling = Array.from({ length: 8 }, () => {
      const body = new ReadableStream<Uint8Array>({ start: (controller) => void streams.push(controller) });
      return g.front.fetch(new Request("http://gateway.test/sealed/v1", { method: "POST", body, duplex: "half", headers: { "content-type": "application/octet-stream" } } as RequestInit));
    });
    while (g.front.largeHeld() < 8) await new Promise((r) => setTimeout(r, 5));
    // a 9th large one (declared over 1 MB): 503, Retry-After, its body never read
    let pulled = 0;
    const big = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 65_536;
        controller.enqueue(new Uint8Array(65_536));
      },
    });
    const refused = await g.front.fetch(new Request("http://gateway.test/sealed/v1", { method: "POST", body: big, duplex: "half", headers: { "content-length": "2000000" } } as RequestInit));
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("5");
    expect(pulled).toBeLessThanOrEqual(65_536 * 2); // what the stream's own buffer pulled, nothing read by the machine
    // a usual call (1 MB or less) is served at once, paid by its credit
    const usual = await g.sealed("/v1/messages", { model: FLASH, max_tokens: 10, messages: [{ role: "user", content: "still served" }] }, { headers: { "x-credit-token": pack.token } });
    expect(usual.inner?.status).toBe(200);
    // a body declared past the limit is refused at once (413), pool full or not
    const huge = await g.sealed("/v1/messages", history(13), { headers: { "x-credit-token": pack.token } });
    expect(huge.outer.status).toBe(413);
    // the trickling senders end with garbage: 400 at the open, nothing paid, the pool is free again
    for (const controller of streams) {
      controller.enqueue(new Uint8Array(1_500_000).fill(7));
      controller.close();
    }
    expect((await Promise.all(trickling)).map((r) => r.status)).toEqual(Array(8).fill(400));
    expect(g.front.largeHeld()).toBe(0);
    expect(g.credits.remaining(decodeCreditToken(pack.token)!.id)).toBe(9);
    expect(g.provider.calls).toHaveLength(1);
  }, 60_000);

  it("one payer serves at most 3 large calls at once (inner 429, not charged); its usual calls and another payer's large ones still go through", async () => {
    const g = await bootedGateway();
    // a second payer in the kit's mock directory (it knows 0.0.8001 only)
    const known = { evmAddressOf: g.payers.evmAddressOf, accountIdOf: g.payers.accountIdOf };
    const second = { id: "0.0.8002", evm: "0xab8483f64d9c6d1ecf9b849ae677dd3315835cb2" };
    Object.assign(g.payers, {
      evmAddressOf: async (id: string) => (id === second.id ? second.evm : known.evmAddressOf(id)),
      accountIdOf: async (evm: string) => (evm.toLowerCase() === second.evm ? second.id : known.accountIdOf(evm)),
    });
    const mine = await buyPack(g);
    const other = await buyPack(g, FLASH, second.id);
    g.provider.hold = true;
    const held = Array.from({ length: 3 }, () => g.sealed("/v1/messages", history(1.2), { headers: { "x-credit-token": mine.token } }));
    while (g.provider.calls.length < 3) await new Promise((r) => setTimeout(r, 5));
    const fourth = await g.sealed("/v1/messages", history(1.2), { headers: { "x-credit-token": mine.token } });
    expect(fourth.outer.status).toBe(200);
    expect(fourth.inner).toMatchObject({ status: 429, receipt: null });
    expect(g.credits.remaining(decodeCreditToken(mine.token)!.id)).toBe(4); // 3 held of 2 units each (1.2 MB), the 429 given back
    const usual = g.sealed("/v1/messages", { model: FLASH, max_tokens: 10, messages: [{ role: "user", content: "small" }] }, { headers: { "x-credit-token": mine.token } });
    const theirs = g.sealed("/v1/messages", history(1.2), { headers: { "x-credit-token": other.token } });
    while (g.provider.calls.length < 5) await new Promise((r) => setTimeout(r, 5));
    g.provider.release();
    expect((await Promise.all([...held, usual, theirs])).every((r) => r.inner?.status === 200)).toBe(true);
    expect(g.front.largeHeld()).toBe(0);
  }, 60_000);

  it("an 8 MB /v1/messages request is served on a credit; a 13 MB one gets 413 before anything is paid or forwarded", async () => {
    const g = await bootedGateway();
    const pack = await buyPack(g);
    const verifiedBefore = g.facilitator.verified.length;
    const eight = await g.sealed("/v1/messages", history(8), { headers: { "x-credit-token": pack.token } });
    expect(eight.plaintext.length).toBeGreaterThan(8_000_000);
    expect(eight.outer.status).toBe(200);
    expect(eight.inner).toMatchObject({ status: 200 });
    expect(eight.inner?.receipt).not.toBeNull();
    expect(g.provider.calls).toHaveLength(1);
    expect((g.provider.calls[0]!.body.messages as unknown[]).length).toBe(history(8).messages.length);
    // priced by size: the 8 MB history (8.2 MB of JSON once its line breaks are escaped) takes 9 units of the pack
    expect(aiSizeUnits(sealedBytesOf(eight.plaintext.length))).toBe(9);
    expect(g.credits.remaining(decodeCreditToken(pack.token)!.id)).toBe(1);
    expect(eight.inner?.receipt?.receipt.amount).toBe("135000");

    const thirteen = await g.sealed("/v1/messages", history(13), { headers: { "x-credit-token": pack.token } });
    expect(thirteen.outer.status).toBe(413);
    expect(await thirteen.outer.json()).toEqual({ error: `request too large (${12_000_000 + 65_536} bytes at most)` });
    // nothing paid: no credit used, no x402 verified, nothing forwarded
    expect(g.credits.remaining(decodeCreditToken(pack.token)!.id)).toBe(1);
    expect(g.facilitator.verified.length).toBe(verifiedBefore);
    expect(g.provider.calls).toHaveLength(1);
    // and without a credit: 413, not 402
    const unpaid = await g.sealed("/v1/messages", history(13));
    expect(unpaid.outer.status).toBe(413);
    expect(unpaid.outer.headers.get("payment-required")).toBeNull();
  }, 60_000);
});
