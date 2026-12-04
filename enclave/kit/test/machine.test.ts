import { DEFAULT_HPKE_INFO, decodeHcsMessage, hashBody, LedgerLineMessageSchema, receiptHash, sealRequest, verifyReceipt } from "@am/sdk";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keccak256, recoverAddress } from "viem";
import { hostKitOf } from "../src/hostKit.ts";
import { createMachineKeys } from "../src/keys.ts";
import type { Machine, SealedRoute } from "../src/machine.ts";
import { responseHashOf, sealInnerRequest, SEALED_AAD } from "../src/sealed.ts";
import { createMockFacilitator, createTestMachine, payFor } from "../src/testing.ts";
import type { Price } from "../src/x402.ts";
import { captureLogs, waitUntil } from "./helpers.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

async function machineWith(routes: Record<string, SealedRoute>, options: Parameters<typeof createTestMachine>[0] = {}) {
  const t = await createTestMachine(options);
  machines.push(t.machine);
  for (const [path, route] of Object.entries(routes)) t.machine.sealedRoute(path, route);
  return t;
}

const PRICE: Price = {
  amount: 15_000n,
  resource: "https://machine.example/sealed/v1",
  description: "one test call",
  discovery: { input: { v: 1, method: "POST", path: "/echo", body: { text: "hi" } }, inputSchema: { type: "object" }, output: { echo: "hi" } },
};

/** A free echo route and a paid echo route; `calls` counts what reached the work. */
function echoRoutes() {
  const calls = { free: 0, paid: 0 };
  const routes: Record<string, SealedRoute> = {
    "/echo": {
      async handle(request) {
        calls.free++;
        return { status: 200, body: { echo: request.body } };
      },
    },
    "/paid-echo": {
      price: () => PRICE,
      async handle(request) {
        calls.paid++;
        return { status: 200, body: { echo: request.body }, gpuCheckHash: `0x${"12".repeat(32)}` };
      },
    },
  };
  return { calls, routes };
}

async function post(machine: Machine, message: Uint8Array, headers: Record<string, string> = {}) {
  return machine.app.request("/sealed/v1", { method: "POST", body: message, headers: { "content-type": "application/octet-stream", ...headers } });
}

describe("the sealed endpoint", () => {
  it("does a round trip with the bridge-side sdk sealRequest", async () => {
    const { calls, routes } = echoRoutes();
    const { machine } = await machineWith(routes);
    // exactly what the bridge does: the sdk's sealRequest with the default info and the aad of COMMON.md
    const plaintext = new TextEncoder().encode(JSON.stringify({ v: 1, method: "POST", path: "/echo", headers: {}, body: { text: "private prompt" } }));
    const sealed = await sealRequest(machine.keys.hpke.publicKey, plaintext, { info: DEFAULT_HPKE_INFO, aad: new TextEncoder().encode("POST /sealed/v1") });
    const response = await post(machine, sealed.message);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    const inner = JSON.parse(new TextDecoder().decode(await sealed.openResponse(new Uint8Array(await response.arrayBuffer()))));
    expect(inner).toEqual({ v: 1, status: 200, headers: {}, body: { echo: { text: "private prompt" } }, receipt: null });
    expect(calls.free).toBe(1);
    expect(SEALED_AAD).toEqual(new TextEncoder().encode("POST /sealed/v1"));
  });

  it("refuses a request sealed for another key, and serves nothing", async () => {
    const { calls, routes } = echoRoutes();
    const { machine } = await machineWith(routes);
    const other = await createMachineKeys();
    const sealed = await sealInnerRequest(other.hpke.publicKey, { path: "/echo", body: { text: "for someone else" } });
    const response = await post(machine, sealed.message);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "cannot open: not sealed for this machine's key, or altered" });
    expect(calls.free).toBe(0);
  });

  it("refuses a malformed inner request and an unknown path", async () => {
    const { routes } = echoRoutes();
    const { machine } = await machineWith(routes);
    const bad = await sealRequest(machine.keys.hpke.publicKey, new TextEncoder().encode("not json"), { aad: SEALED_AAD });
    expect((await post(machine, bad.message)).status).toBe(400);
    const unknown = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/nope", body: {} });
    const inner = await unknown.openResponse(new Uint8Array(await (await post(machine, unknown.message)).arrayBuffer()));
    expect(inner.status).toBe(404);
  });

  it("refuses a replayed message once it was answered, and serves nothing twice", async () => {
    const { calls, routes } = echoRoutes();
    const { machine } = await machineWith(routes);
    const sealed = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/echo", body: { text: "once" } });
    expect((await post(machine, sealed.message)).status).toBe(200);
    const replay = await post(machine, sealed.message);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toEqual({ error: "this sealed request was already served" });
    expect(calls.free).toBe(1);
  });

  it("stops reading a chunked body without content-length near the 1 MB limit", async () => {
    const { calls, routes } = echoRoutes();
    const { machine } = await machineWith(routes);
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 50 * 1024 * 1024) return controller.close();
        pulled += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const response = await machine.app.request("/sealed/v1", { method: "POST", body, headers: { "content-type": "application/octet-stream" }, duplex: "half" } as RequestInit);
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(1024 * 1024 + 4 * chunk.length);
    expect(calls.free + calls.paid).toBe(0);
  });

  it("accepts no paid call before the admission", async () => {
    const { calls, routes } = echoRoutes();
    const t = await machineWith(routes, { admitted: false });
    await t.machine.admission.refresh();
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: { text: "hi" } });
    const response = await post(t.machine, sealed.message);
    expect(response.status).toBe(503);
    expect(calls.paid).toBe(0);
    expect(t.facilitator.verified).toHaveLength(0);
  });
});

describe("x402 on a sealed call", () => {
  it("answers 402 with the requirements in the clear and the bazaar extension, then serves a paid call with a receipt and a ledger line (I9)", async () => {
    const { calls, routes } = echoRoutes();
    const t = await machineWith(routes);
    await t.boot();
    const { machine } = t;

    const first = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/paid-echo", body: { text: "hi" } });
    const required = await post(machine, first.message);
    expect(required.status).toBe(402);
    const header = decodePaymentRequiredHeader(required.headers.get("payment-required")!);
    expect(header.x402Version).toBe(2);
    expect(header.accepts[0]).toMatchObject({ scheme: "exact", network: "hedera:testnet", asset: "0.0.429274", amount: "15000", payTo: "0.0.7019029", extra: { feePayer: "0.0.7000" } });
    const bazaar = header.extensions?.["bazaar"] as { info: { input: { method: string; bodyType: string } }; schema: object };
    expect(bazaar.info.input).toMatchObject({ type: "http", method: "POST", bodyType: "json" });
    expect(bazaar.schema).toBeTypeOf("object");
    expect(await required.json()).toEqual(header);
    expect(calls.paid).toBe(0);

    // the client pays and retries the same (re-sealed) request
    const { header: payment } = payFor(required);
    const second = await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/paid-echo", body: { text: "hi" } });
    const paid = await post(machine, second.message, { "payment-signature": payment });
    expect(paid.status).toBe(200);
    expect(paid.headers.get("payment-response")).toBeTruthy();
    const inner = await second.openResponse(new Uint8Array(await paid.arrayBuffer()));
    expect(inner.body).toEqual({ echo: { text: "hi" } });
    const verified = await verifyReceipt(inner.receipt, { expectedSigner: machine.keys.address });
    expect(verified.ok).toBe(true);
    expect(inner.receipt).toMatchObject({
      receipt: {
        role: "inference",
        payer: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
        amount: "15000",
        payment: "0.0.7000-1796900001-000000042",
        requestHash: hashBody(second.plaintext),
        responseHash: responseHashOf(inner.body),
        gpuCheckHash: `0x${"12".repeat(32)}`,
      },
    });

    await machine.ledger.flush();
    const lines = t.hedera.messages.get(machine.state.ledgerTopic!)!.map((m) => decodeHcsMessage(LedgerLineMessageSchema, m));
    expect(lines.map((l) => (l.ok ? l.message.line.kind : l.reason))).toEqual(["hbar-fee", "revenue"]);
    const revenue = lines[1]!.ok ? lines[1]!.message.line : null;
    expect(revenue).toMatchObject({ kind: "revenue", amount: "15000", asset: "USDC", counterparty: "0.0.8001", txId: "0.0.7000-1796900001-000000042", receiptHash: receiptHash(inner.receipt!.receipt) });
  });

  it("lets the client retry the same sealed bytes with its payment after a 402, and a third time only gets the same answer, never a new charge", async () => {
    const { calls, routes } = echoRoutes();
    const t = await machineWith(routes);
    await t.boot();
    const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: { text: "hi" } });
    const required = await post(t.machine, sealed.message);
    expect(required.status).toBe(402);
    const { header } = payFor(required);
    const paid = await post(t.machine, sealed.message, { "payment-signature": header });
    expect(paid.status).toBe(200);
    const answer = new Uint8Array(await paid.arrayBuffer());
    expect((await sealed.openResponse(answer)).receipt).not.toBeNull();
    // a copy of the paid request, with or without the payment: the same sealed answer (only its
    // sender can open it), nothing run nor charged again (red team goal 5, remains 3)
    for (const headers of [{ "payment-signature": header }, {}] as Array<Record<string, string>>) {
      const again = await post(t.machine, sealed.message, headers);
      expect(again.status).toBe(200);
      expect(new Uint8Array(await again.arrayBuffer())).toEqual(answer);
    }
    expect(calls.paid).toBe(1);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("never lets one payment serve two calls, even when the facilitator would settle it again", async () => {
    const { calls, routes } = echoRoutes();
    const t = await machineWith(routes);
    await t.boot();
    const first = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: { n: 1 } });
    const { header } = payFor(await post(t.machine, first.message));
    const a = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: { n: 1 } });
    const b = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: { n: 2 } });
    expect((await post(t.machine, a.message, { "payment-signature": header })).status).toBe(200);
    const again = await post(t.machine, b.message, { "x-payment": header });
    expect(again.status).toBe(402);
    expect(((await again.json()) as { error?: string }).error).toMatch(/already used/);
    expect(calls.paid).toBe(1); // the replay reached no work (no upstream call for a gateway)
    expect(t.facilitator.verified).toHaveLength(1);
    expect(t.facilitator.settled).toHaveLength(1);
  });

  it("lets two calls with the same payment at once pass only once", async () => {
    const { calls, routes } = echoRoutes();
    const t = await machineWith(routes);
    await t.boot();
    const first = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    const { header } = payFor(await post(t.machine, first.message));
    const sealed = await Promise.all([1, 2].map((n) => sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: { n } })));
    const statuses = (await Promise.all(sealed.map((s) => post(t.machine, s.message, { "payment-signature": header })))).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 402]);
    expect(calls.paid).toBe(1);
  });

  it("gives a payment back when the work failed (nothing settled), and refuses a transaction id settled before", async () => {
    let fail = true;
    const t = await machineWith({
      "/flaky": {
        price: () => PRICE,
        async handle() {
          return fail ? { status: 500, body: { error: "down" } } : { status: 200, body: { ok: true } };
        },
      },
    });
    await t.boot();
    const first = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/flaky", body: {} });
    const { header } = payFor(await post(t.machine, first.message));
    const a = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/flaky", body: {} });
    const failed = await a.openResponse(new Uint8Array(await (await post(t.machine, a.message, { "payment-signature": header })).arrayBuffer()));
    expect(failed).toMatchObject({ status: 500, receipt: null });
    expect(t.facilitator.settled).toHaveLength(0);
    fail = false;
    const b = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/flaky", body: {} });
    expect((await post(t.machine, b.message, { "payment-signature": header })).status).toBe(200);

    // a facilitator that answers a transaction id it already gave: no second receipt
    const settle = t.facilitator.settle.bind(t.facilitator);
    let last: Awaited<ReturnType<typeof settle>> | null = null;
    t.facilitator.settle = async (payload, requirements) => (last ??= await settle(payload, requirements));
    const c1 = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/flaky", body: { n: 1 } });
    const c2 = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/flaky", body: { n: 2 } });
    expect((await post(t.machine, c1.message, { "payment-signature": payFor(await post(t.machine, first.message)).header })).status).toBe(200);
    const dup = await post(t.machine, c2.message, { "payment-signature": payFor(await post(t.machine, first.message)).header });
    expect(dup.status).toBe(402);
  });

  it("answers 402 without settling when the payer cannot be looked up, and takes the same payment once it can", async () => {
    const { calls, routes } = echoRoutes();
    const t = await machineWith(routes);
    await t.boot();
    const lookup = t.payers.evmAddressOf.bind(t.payers);
    t.payers.evmAddressOf = async () => {
      throw new Error("mirror node unreachable");
    };
    const first = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    const { header } = payFor(await post(t.machine, first.message));
    const a = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    expect((await post(t.machine, a.message, { "payment-signature": header })).status).toBe(402);
    expect(calls.paid).toBe(0);
    expect(t.facilitator.settled).toHaveLength(0);
    t.payers.evmAddressOf = lookup;
    const b = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    const paid = await post(t.machine, b.message, { "payment-signature": header });
    expect(paid.status).toBe(200);
    expect((await b.openResponse(new Uint8Array(await paid.arrayBuffer()))).receipt?.receipt.payer).toBe("0x5b38da6a701c568545dcfcb03fcb875f56beddc4");
  });

  it("accepts the X-PAYMENT header name too, and refuses an invalid payment", async () => {
    const { calls, routes } = echoRoutes();
    const t = await machineWith(routes);
    await t.boot();
    const first = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    const required = await post(t.machine, first.message);
    const bad = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    const refused = await post(t.machine, bad.message, { "x-payment": payFor(required, { valid: false }).header });
    expect(refused.status).toBe(402);
    expect(calls.paid).toBe(0);
    const good = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    expect((await post(t.machine, good.message, { "x-payment": payFor(required).header })).status).toBe(200);
  });

  it("returns a 402 and neither the result nor a receipt when the settlement fails", async () => {
    const { routes } = echoRoutes();
    const t = await machineWith(routes);
    await t.boot();
    const first = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    const required = await post(t.machine, first.message);
    t.facilitator.failSettlement = true;
    const second = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    const response = await post(t.machine, second.message, { "payment-signature": payFor(required).header });
    expect(response.status).toBe(402);
    expect(response.headers.get("content-type")).toBe("application/json");
    await t.machine.ledger.flush();
    expect(t.hedera.messages.get(t.machine.state.ledgerTopic!)).toHaveLength(1); // the funding line only
  });

  it("uses the next facilitator when the first one does not answer", async () => {
    // @x402/core 2.33.0 warns on the console when a facilitator does not answer: expected here,
    // so it is checked and kept out of the test logs
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const down = createMockFacilitator({ feePayer: "0.0.7100" });
      down.down = true;
      const up = createMockFacilitator({ feePayer: "0.0.7200" });
      const { routes } = echoRoutes();
      const t = await machineWith(routes, { facilitators: [down, up] });
      await t.boot();
      const sealed = await sealInnerRequest(t.machine.keys.hpke.publicKey, { path: "/paid-echo", body: {} });
      const required = await post(t.machine, sealed.message);
      expect(decodePaymentRequiredHeader(required.headers.get("payment-required")!).accepts[0]!.extra["feePayer"]).toBe("0.0.7200");
      expect(warn.mock.calls.map((args) => args.map(String).join(" "))).toContainEqual(expect.stringMatching(/^Failed to fetch supported kinds from facilitator: .*facilitator unreachable/));
    } finally {
      warn.mockRestore();
    }
  });
});

describe("the boot", () => {
  it("waits for the funding, completes the account with its ledger topic, records the 25 HBAR, waits for the admission, then registers its ERC-8004 identity and asks for the verdict", async () => {
    const t = await machineWith({}, { funded: false, admitted: false });
    // waits for events (the machine's own lookups), never for a fixed delay
    let lookups = 0;
    const findAccount = t.hedera.findAccount.bind(t.hedera);
    t.hedera.findAccount = (address) => {
      lookups++;
      return findAccount(address);
    };
    const booting = t.boot();
    await waitUntil(() => lookups >= 2); // it looked for its account twice and found none: it waits
    expect(t.machine.state.account).toBeNull();
    t.hedera.fund();
    await waitUntil(() => t.hedera.topics.length > 0 && t.admission.reads >= 2);
    expect(t.machine.state.account).toBe("0.0.7019029");
    expect(t.hedera.topics).toEqual([{ topicId: "0.0.7019030", memo: `sealcell:ledger:inference:${t.machine.keys.address}`, payer: "0.0.7019029" }]);
    expect(t.erc8004.registered).toHaveLength(0); // not admitted yet (asked twice)
    t.admission.admitted = true;
    await booting;
    expect(t.machine.admitted).toBe(true);
    expect(t.erc8004.registered).toEqual(["https://machine.example/.well-known/agent-registration.json"]);
    expect(t.machine.state.erc8004AgentId).toBe(212n);
    expect(t.erc8004.validationRequests[0]).toMatchObject({ validator: "0x00000000000000000000000000000000006b1a01", agentId: 212n, requestURI: "https://machine.example/attestation" });
    expect(t.erc8004.answers[0]).toMatchObject({ enclaveRegistry: "0x00000000000000000000000000000000006b1a01", role: "inference" });
    const funding = decodeHcsMessage(LedgerLineMessageSchema, t.hedera.messages.get("0.0.7019030")![0]!);
    expect(funding.ok && funding.message.line).toMatchObject({ kind: "hbar-fee", amount: "2500000000", asset: "HBAR", txId: "0.0.2-1796900000-000000001" });

    const attestation = await (await t.machine.app.request("/attestation")).json();
    expect(attestation).toMatchObject({ erc8004: { agentId: "212" }, ledgerTopic: "0.0.7019030", account: "0.0.7019029" });
    const registration = await (await t.machine.app.request("/.well-known/agent-registration.json")).json();
    expect(registration).toMatchObject({
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      x402Support: true,
      registrations: [{ agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "212" }],
      supportedTrust: ["tee-attestation", "reputation"],
    });
  });
});

describe("keys never leave the machine", () => {
  it("no route returns or logs a private key", async () => {
    const { lines, sink } = captureLogs();
    const keys = await createMachineKeys();
    const { routes } = echoRoutes();
    const t = await machineWith(routes, { keys, logSink: sink });
    await t.boot();
    const secp = Buffer.from(keys.privateKeyBytesForHederaSdk()).toString("hex");
    const hpkeRaw = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.hpke.privateKey as Parameters<typeof crypto.subtle.exportKey>[1])).subarray(-32);
    const forbidden = [secp, Buffer.from(hpkeRaw).toString("hex"), Buffer.from(hpkeRaw).toString("base64"), Buffer.from(keys.privateKeyBytesForHederaSdk()).toString("base64")];

    const texts: string[] = [];
    for (const path of ["/health", "/attestation", "/.well-known/agent-registration.json"]) texts.push(await (await t.machine.app.request(path)).text());
    const sealedFree = await sealInnerRequest(keys.hpke.publicKey, { path: "/echo", body: { text: "x" } });
    texts.push(JSON.stringify(await sealedFree.openResponse(new Uint8Array(await (await post(t.machine, sealedFree.message)).arrayBuffer()))));
    const first = await sealInnerRequest(keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    const required = await post(t.machine, first.message);
    texts.push(await required.clone().text(), JSON.stringify([...required.headers]));
    const second = await sealInnerRequest(keys.hpke.publicKey, { path: "/paid-echo", body: {} });
    const paid = await post(t.machine, second.message, { "payment-signature": payFor(required).header });
    texts.push(JSON.stringify(await second.openResponse(new Uint8Array(await paid.arrayBuffer()))), JSON.stringify([...paid.headers]));
    const other = await sealInnerRequest((await createMachineKeys()).hpke.publicKey, { path: "/echo", body: {} });
    texts.push(await (await post(t.machine, other.message)).text());
    await t.machine.ledger.flush();
    for (const messages of t.hedera.messages.values()) for (const m of messages) texts.push(new TextDecoder().decode(m));

    const all = [...texts, ...lines].join("\n").toLowerCase();
    expect(lines.length).toBeGreaterThan(3);
    for (const secret of forbidden) expect(all).not.toContain(secret.toLowerCase());
  });
});

describe("the operator, the renewal and the verdict after a lapse", () => {
  it("names its operator on EnclaveRegistry with its own key once admitted, and only when it differs", async () => {
    const operator = "0x00000000000000000000000000000000000a11ce";
    const t = await machineWith({}, { admitted: true, config: { operator } });
    await t.boot();
    expect(t.registry.sets).toEqual([operator]);
    expect(t.machine.state.operatorNamed).toBe(operator);
    const again = await machineWith({}, { admitted: true, config: { operator } });
    again.registry.operator = operator;
    await again.boot();
    expect(again.registry.sets).toEqual([]);
    const none = await machineWith({}, { admitted: true });
    await none.boot();
    expect(none.registry.sets).toEqual([]);
  });

  it("serves a new quote over the same REPORTDATA on POST /attestation/renew, at most once a minute", async () => {
    let now = 1_796_900_000_000;
    const t = await machineWith({}, { now: () => now });
    type Doc = { quote: string; address: string; hpkePublicKey: string; reportData: string };
    const before = (await (await t.machine.app.request("/attestation")).json()) as Doc;
    const renewed = await t.machine.app.request("/attestation/renew", { method: "POST" });
    expect(renewed.status).toBe(200);
    const after = (await renewed.json()) as Doc;
    expect(after.quote).not.toBe(before.quote);
    expect(after).toMatchObject({ address: before.address, hpkePublicKey: before.hpkePublicKey, reportData: before.reportData, role: "inference" });
    expect(((await (await t.machine.app.request("/attestation")).json()) as Doc).quote).toBe(after.quote);
    const tooSoon = await t.machine.app.request("/attestation/renew", { method: "POST" });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.headers.get("retry-after")).toBe("60");
    now += 60_000;
    expect((await t.machine.app.request("/attestation/renew", { method: "POST" })).status).toBe(200);
  });

  it("answers its ERC-8004 verdict again when it is admitted again after a lapse", async () => {
    const t = await machineWith({}, { admitted: true });
    await t.boot();
    expect(t.erc8004.answers).toHaveLength(1);
    t.admission.admitted = false;
    await t.machine.admission.refresh();
    t.admission.admitted = true;
    await t.machine.admission.refresh();
    await waitUntil(() => t.erc8004.answers.length >= 2); // the verdict is answered in the background
    expect(t.erc8004.answers).toHaveLength(2);
    expect(t.erc8004.answers[1]).toEqual(t.erc8004.answers[0]);
  });
});

describe("the fleet host's kit", () => {
  it("gives the admitted key's digest signer, the admitted HPKE pair and the /attestation document", async () => {
    const t = await machineWith({}, { role: "fleet-host" });
    const kit = hostKitOf(t.machine);
    const hash = keccak256(new TextEncoder().encode("a birth certificate digest"));
    const signature = await kit.identity.sign({ hash });
    expect((await recoverAddress({ hash, signature })).toLowerCase()).toBe(t.machine.keys.address);
    expect(kit.identity.address).toBe(t.machine.keys.address);
    expect(kit.hpke).toBe(t.machine.keys.hpke);
    const doc = await kit.attestation.document();
    expect(doc).toEqual(await (await t.machine.app.request("/attestation")).json());
    expect(doc).toMatchObject({ role: "fleet-host", hpkePublicKey: t.machine.keys.hpkePublicKey });
    expect(JSON.stringify(kit)).not.toContain(Buffer.from(t.machine.keys.privateKeyBytesForHederaSdk()).toString("hex"));
  });
});
