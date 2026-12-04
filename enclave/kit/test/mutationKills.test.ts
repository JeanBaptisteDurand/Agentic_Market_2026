/**
 * Tests written by the mutation lane (docs/mutation.md): each kills a mutant of a guard that
 * survived every other test of this package. The mutant's id is in the test's name.
 */
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Machine, SealedRoute } from "../src/machine.ts";
import { SEALED_AAD, sealInnerRequest } from "../src/sealed.ts";
import { createMockFacilitator, createTestMachine, payFor } from "../src/testing.ts";
import { waitUntil } from "./helpers.ts";
import { PaymentGate, type Price } from "../src/x402.ts";
import { DEFAULT_HPKE_INFO } from "@am/sdk";

const PRICE: Price = {
  amount: 15_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one test call",
  discovery: { input: { v: 1, method: "POST", path: "/echo", body: { text: "hi" } }, inputSchema: { type: "object" } },
};

function gate() {
  const facilitator = createMockFacilitator();
  return { facilitator, gate: new PaymentGate({ facilitators: [facilitator], payTo: () => "0.0.7001" }) };
}

const signed = (header: string) => new Headers({ "payment-signature": header });

describe("the x402 payment gate, the cases the other tests left open", () => {
  it("M075: the same payment checked twice at the same moment is verified once (reserved before the facilitator answers)", async () => {
    const { gate: g, facilitator } = gate();
    const { header } = payFor(await g.paymentRequired(PRICE));
    const decisions = await Promise.all([g.check(signed(header), PRICE), g.check(signed(header), PRICE)]);
    expect(decisions.map((d) => d.kind).sort()).toEqual(["required", "verified"]);
    expect(facilitator.verified).toHaveLength(1);
  });

  it("M076: a payment signed for another price does not match this request's requirements: 402, never sent to the facilitator", async () => {
    const { gate: g, facilitator } = gate();
    const { header } = payFor(await g.paymentRequired(PRICE));
    const decision = await g.check(signed(header), { ...PRICE, amount: 30_000n });
    if (decision.kind !== "required") throw new Error("not refused");
    expect(facilitator.verified).toHaveLength(0);
    // refused as a mismatch (sign a payment for this price), not as a facilitator failure to retry
    expect(decodePaymentRequiredHeader(decision.response.headers.get("payment-required")!).error).toBe("the payment does not match these requirements");
  });

  it("M077: a payment the facilitator finds invalid is refused", async () => {
    const { gate: g, facilitator } = gate();
    const { header } = payFor(await g.paymentRequired(PRICE), { valid: false });
    const decision = await g.check(signed(header), PRICE);
    expect(decision.kind).toBe("required");
    expect(facilitator.verified).toHaveLength(1);
    // and the refused payment is not kept as used: a valid one can follow
    const ok = await g.check(signed(payFor(await g.paymentRequired(PRICE)).header), PRICE);
    expect(ok.kind).toBe("verified");
  });

  it("M079: a settlement that reports success without a transaction id is refused", async () => {
    const { gate: g, facilitator } = gate();
    const { header } = payFor(await g.paymentRequired(PRICE));
    const decision = await g.check(signed(header), PRICE);
    if (decision.kind !== "verified") throw new Error("not verified");
    facilitator.settle = async (_payload, requirements) => ({ success: true, transaction: "", network: requirements.network, payer: "0.0.8001" });
    const settled = await g.settle(decision.payment, PRICE);
    expect(settled.ok).toBe(false);
  });
});

/** The part of @hpke/core's API the M097 test uses (the kit does not depend on it, so no types). */
type RawHpke = {
  CipherSuite: new (params: { kem: unknown; kdf: unknown; aead: unknown }) => {
    kem: { deserializePublicKey(key: ArrayBuffer): Promise<unknown>; deriveKeyPair(ikm: ArrayBuffer): Promise<unknown> };
    createSenderContext(params: { recipientPublicKey: unknown; ekm: unknown; info: ArrayBuffer }): Promise<{ enc: ArrayBuffer; seal(data: ArrayBuffer, aad?: ArrayBuffer): Promise<ArrayBuffer> }>;
  };
  DhkemX25519HkdfSha256: new () => unknown;
  HkdfSha256: new () => unknown;
  Aes128Gcm: new () => unknown;
};

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

async function machineWith(route: SealedRoute, config: Parameters<typeof createTestMachine>[0] = {}) {
  const t = await createTestMachine({ role: "skill:demo", ...config, config: { skillVersion: "1.0.0", ...config.config } });
  machines.push(t.machine);
  t.machine.sealedRoute("/run", route);
  await t.boot();
  return t;
}

const post = async (machine: Machine, message: Uint8Array, headers: Record<string, string> = {}): Promise<Response> =>
  machine.app.request("/sealed/v1", { method: "POST", body: message as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers } });

async function paidCall(machine: Machine, body: unknown = { n: 1 }) {
  const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body });
  const required = await post(machine, sealed.message);
  expect(required.status).toBe(402);
  const response = await post(machine, sealed.message, { "payment-signature": payFor(required).header });
  return { sealed, response };
}

describe("the sealed machine, the cases the other tests left open", () => {
  it("M084: an answer of exactly 400 is not charged: no settlement, no receipt", async () => {
    const t = await machineWith({ price: () => PRICE, handle: async () => ({ status: 400, body: { error: "bad input" } }) });
    const { sealed, response } = await paidCall(t.machine);
    expect(response.status).toBe(200);
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(inner).toMatchObject({ status: 400, receipt: null });
    expect(t.facilitator.settled).toHaveLength(0);
  });

  it("M091: a payer may hold only maxInFlightPerPayer calls at once; the next gets 429 before any work", async () => {
    let started = 0;
    let finish: () => void = () => {};
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const t = await machineWith(
      { price: () => PRICE, async handle() {
        started++;
        await gate;
        return { status: 200, body: { ok: true } };
      } },
      { config: { maxInFlightPerPayer: 1, maxX402InFlightPerPayer: 2 } },
    );
    const first = paidCall(t.machine, { n: 1 });
    await waitUntil(() => started === 1);
    const { sealed, response } = await paidCall(t.machine, { n: 2 });
    const inner = await sealed.openResponse(new Uint8Array(await response.arrayBuffer()));
    expect(inner).toMatchObject({ status: 429, receipt: null });
    expect(started).toBe(1);
    finish();
    expect((await first).response.status).toBe(200);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("altered bytes of a charged message are refused (they cannot be opened), never served the kept answer", async () => {
    const t = await machineWith({ price: () => PRICE, handle: async () => ({ status: 200, body: { secret: "for the payer only" } }) });
    const { sealed, response } = await paidCall(t.machine);
    expect(response.status).toBe(200);
    expect(t.machine.answersKept).toBe(1);
    const altered = sealed.message.slice();
    altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
    const reply = await post(t.machine, altered);
    expect(reply.status).toBe(400);
  });

  it("M097: a second request sealed with the same ephemeral key is refused as a replay, never handed the first request's kept answer", async () => {
    // A raw HPKE sender with a fixed ephemeral key (`ekm`), which the sdk never uses: @hpke/core
    // as the sdk resolves it (the kit has no dependency on it of its own).
    const fromSdk = createRequire(new URL("../../../packages/sdk/package.json", import.meta.url));
    const hpke = (await import(pathToFileURL(fromSdk.resolve("@hpke/core")).href)) as RawHpke;
    const suite = new hpke.CipherSuite({ kem: new hpke.DhkemX25519HkdfSha256(), kdf: new hpke.HkdfSha256(), aead: new hpke.Aes128Gcm() });
    const t = await machineWith({ price: () => PRICE, handle: async (request) => ({ status: 200, body: { echo: request.body } }) });
    const recipientPublicKey = await suite.kem.deserializePublicKey(new Uint8Array(t.machine.keys.hpke.publicKey).buffer);
    const ekm = await suite.kem.deriveKeyPair(new Uint8Array(32).fill(7).buffer);
    const sealWithFixedKey = async (body: unknown): Promise<Uint8Array> => {
      const sender = await suite.createSenderContext({ recipientPublicKey, ekm, info: new TextEncoder().encode(DEFAULT_HPKE_INFO).buffer });
      const plaintext = new TextEncoder().encode(JSON.stringify({ v: 1, method: "POST", path: "/run", headers: {}, body }));
      const ciphertext = new Uint8Array(await sender.seal(plaintext.buffer, new Uint8Array(SEALED_AAD).buffer));
      const enc = new Uint8Array(sender.enc);
      const message = new Uint8Array(enc.length + ciphertext.length);
      message.set(enc, 0);
      message.set(ciphertext, enc.length);
      return message;
    };
    const first = await sealWithFixedKey({ n: 1 });
    const second = await sealWithFixedKey({ n: 2 });
    expect(Buffer.from(first.subarray(0, 32)).equals(Buffer.from(second.subarray(0, 32)))).toBe(true);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);

    const required = await post(t.machine, first);
    expect(required.status).toBe(402);
    const paid = await post(t.machine, first, { "payment-signature": payFor(required).header });
    expect(paid.status).toBe(200);
    expect(t.machine.answersKept).toBe(1);
    // the replay guard keys a message by its enc: other bytes under the same enc are refused (400),
    // before any payment is asked; the kept answer is keyed by the whole message, so it is not
    // handed out for bytes that were never answered
    const again = await post(t.machine, second);
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: "this sealed request was already served" });
    // the first request's own bytes still get its kept answer, uncharged
    const resent = await post(t.machine, first);
    expect(resent.status).toBe(200);
    expect(Buffer.from(await resent.arrayBuffer()).equals(Buffer.from(await paid.arrayBuffer()))).toBe(true);
    expect(t.facilitator.settled).toHaveLength(1);
  });
});
