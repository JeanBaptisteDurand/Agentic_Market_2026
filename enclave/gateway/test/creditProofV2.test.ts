/**
 * The credit proof v2 (6/12, lane creditproof; services/demo-runner/README.md, "Known gap" before
 * this change): the site's chat runs every visitor on one demo payer, whose proof named only the
 * pack and the body. A visitor could seal the same body again (a new `enc`) and spend the rest of
 * the pack straight at the gateway. A pack bought with `{ "proof": "v2" }` needs, on every call, a
 * proof over the pack, the body, the sealed message's `enc` and the call's units: the kit's replay
 * guard serves one message per `enc`, so the proof spends once.
 *
 * - a v2 proof is served once: its own bytes again get the kept answer (no second charge), another
 *   message under the same `enc` is refused as a replay;
 * - the same proof in a message with another `enc` is refused, and so is a proof for other units;
 * - a v1 proof (or none) on a v2 pack: `402`, `X-Credit-Refused: credit proof v2 required`;
 * - a v1 pack keeps v1 exactly as before (the bridge): its token has no new field;
 * - single use does not rest on the kit's replay guard alone (review of #138, item 1): the pack
 *   remembers the `enc`s it spent or is serving, so a spent message is refused even once a flood of
 *   free sealed requests has made the guard forget it; a call that failed gives its `enc` back.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { AI_SIZE_UNIT_BYTES, aiSizeUnits, canonicalJsonBytes, createRequestSealer, DEFAULT_HPKE_INFO, hashBody, SEALED_REQUEST_OVERHEAD_BYTES, sealedBytesOf, verifyReceipt } from "@am/sdk";
import { ReplayGuard, SEALED_AAD, type Machine } from "@am/enclave-kit";
import { payFor } from "@am/enclave-kit/testing";
import { keccak256, toBytes, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CREDIT_PROOF_V2_MISMATCH, CREDIT_PROOF_V2_REQUIRED, CREDIT_PROOF_V2_SPENT, creditProofMessage, creditProofMessageV2, decodeCreditToken } from "../src/credits.ts";
import { createTestGateway, stopAll, type TestGateway } from "./helpers.ts";

const machines: Machine[] = [];
afterEach(() => {
  stopAll(machines);
  vi.restoreAllMocks();
});

const FLASH = "deepseek/deepseek-v4.1-flash-1017";
const PATH = "/v1/chat/completions";
const chat = (text = "Hello") => ({ model: FLASH, messages: [{ role: "user", content: text }] });
const payer = privateKeyToAccount(keccak256(toBytes("gateway test: the shared demo payer")));
const someoneElse = privateKeyToAccount(keccak256(toBytes("gateway test: another payer")));

/** A booted gateway whose x402 payer 0.0.8001 is `payer`'s key (as the demo account is on testnet). */
async function gateway(): Promise<TestGateway> {
  const g = await createTestGateway();
  machines.push(g.machine);
  await g.boot();
  (g.payers as { evmAddressOf(a: string): Promise<string | null> }).evmAddressOf = async () => payer.address.toLowerCase();
  return g;
}

/** Buys a pack in x402 with this body (`{ model, proof? }`): the 402, then the paid retry. */
async function buy(g: TestGateway, body: Record<string, unknown>) {
  const ask = (headers: Record<string, string> = {}) => g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
  const required = await ask();
  expect(required.status).toBe(402);
  const paid = await ask({ "payment-signature": payFor(required, { payer: "0.0.8001" }).header });
  expect(paid.status).toBe(200);
  const purchase = (await paid.json()) as { token: string; requests: number; model: string; payer: string; expiresAt: string };
  return { ...purchase, id: decodeCreditToken(purchase.token)!.id };
}

const plaintextOf = (headers: Record<string, string>, body: unknown, pad = "") => new TextEncoder().encode(JSON.stringify({ v: 1, method: "POST", path: PATH, headers, body }) + pad);
/** The size units of a call carrying this token and a 65-byte proof (a signature's length does not depend on what it signs). */
const unitsOf = (token: string, body: unknown) => aiSizeUnits(sealedBytesOf(plaintextOf({ "x-credit-token": token, "x-credit-proof": `0x${"0".repeat(130)}` }, body).length));

/** What the site's chat does: the HPKE context first, a proof v2 over its `enc`, then the request sealed with that context. */
async function v2Call(g: TestGateway, pack: { token: string; id: string }, body: unknown, options: { units?: number; signer?: typeof payer; sealWith?: Awaited<ReturnType<typeof createRequestSealer>> } = {}) {
  const sealer = await createRequestSealer(g.machine.keys.hpke.publicKey, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
  const enc = toHex(sealer.enc);
  const units = options.units ?? unitsOf(pack.token, body);
  const proof = await (options.signer ?? payer).signMessage({ message: creditProofMessageV2(pack.id, body, enc, units) });
  const sealed = await (options.sealWith ?? sealer).seal(plaintextOf({ "x-credit-token": pack.token, "x-credit-proof": proof }, body));
  const outer = await g.post(sealed.message);
  const inner = outer.status === 200 ? (JSON.parse(new TextDecoder().decode(await sealed.openResponse(new Uint8Array(await outer.clone().arrayBuffer())))) as { status: number; receipt: unknown }) : null;
  return { outer, inner, enc, proof, sealer, sealed };
}

/** The part of @hpke/core's API used for a fixed ephemeral key (the sdk never fixes it; as the kit's M097 test). */
type RawHpke = {
  CipherSuite: new (params: { kem: unknown; kdf: unknown; aead: unknown }) => {
    kem: { deserializePublicKey(key: ArrayBuffer): Promise<unknown>; deriveKeyPair(ikm: ArrayBuffer): Promise<unknown> };
    createSenderContext(params: { recipientPublicKey: unknown; ekm: unknown; info: ArrayBuffer }): Promise<{ enc: ArrayBuffer; seal(data: ArrayBuffer, aad?: ArrayBuffer): Promise<ArrayBuffer> }>;
  };
  DhkemX25519HkdfSha256: new () => unknown;
  HkdfSha256: new () => unknown;
  Aes128Gcm: new () => unknown;
};

/** Seals any number of messages under one fixed `enc`: what a visitor holding the ephemeral key could do. */
async function fixedEncSealer(recipient: Uint8Array) {
  const fromSdk = createRequire(new URL("../../../packages/sdk/package.json", import.meta.url));
  const hpke = (await import(pathToFileURL(fromSdk.resolve("@hpke/core")).href)) as RawHpke;
  const suite = new hpke.CipherSuite({ kem: new hpke.DhkemX25519HkdfSha256(), kdf: new hpke.HkdfSha256(), aead: new hpke.Aes128Gcm() });
  const recipientPublicKey = await suite.kem.deserializePublicKey(new Uint8Array(recipient).buffer);
  const ekm = await suite.kem.deriveKeyPair(new Uint8Array(32).fill(9).buffer);
  const context = () => suite.createSenderContext({ recipientPublicKey, ekm, info: new TextEncoder().encode(DEFAULT_HPKE_INFO).buffer });
  const enc = new Uint8Array((await context()).enc);
  return {
    enc: toHex(enc),
    async seal(plaintext: Uint8Array): Promise<Uint8Array> {
      const ciphertext = new Uint8Array(await (await context()).seal(plaintext.slice().buffer, new Uint8Array(SEALED_AAD).buffer));
      const message = new Uint8Array(enc.length + ciphertext.length);
      message.set(enc, 0);
      message.set(ciphertext, enc.length);
      return message;
    },
  };
}

describe("POST /v1/credits with { proof: \"v2\" }", () => {
  it("sells a pack whose token requires a proof v2; without the option the token is a v1 token, byte for byte as before; any other value is a 400 before any payment", async () => {
    const g = await gateway();
    const v2 = await buy(g, { model: FLASH, proof: "v2" });
    expect(decodeCreditToken(v2.token)).toMatchObject({ v: 1, proof: "v2", payer: payer.address.toLowerCase(), requests: 10 });
    const v1 = await buy(g, { model: FLASH });
    const fields = decodeCreditToken(v1.token)!;
    expect(fields.proof).toBeUndefined();
    expect(Object.keys(fields)).not.toContain("proof");
    expect(new TextDecoder().decode(canonicalJsonBytes(fields))).not.toContain("proof");
    for (const proof of ["v1", "v3", 2, null, ""]) {
      const refused = await g.machine.app.request("/v1/credits", { method: "POST", body: JSON.stringify({ model: FLASH, proof }), headers: { "content-type": "application/json" } });
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: string }).error).toMatch(/proof must be "v2"/);
    }
    expect(g.facilitator.settled).toHaveLength(2);
  });
});

describe("a proof v2 (single use, bound to its sealed message)", () => {
  it("is served once: the receipt names the pack's units; the same bytes again get the kept answer; another message under the same enc is refused as a replay", async () => {
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    const body = chat("one question, once");
    const fixed = await fixedEncSealer(g.machine.keys.hpke.publicKey);
    const units = unitsOf(pack.token, body);
    expect(units).toBe(1);
    const proof = await payer.signMessage({ message: creditProofMessageV2(pack.id, body, fixed.enc, units) });
    const headers = { "x-credit-token": pack.token, "x-credit-proof": proof };
    const first = await fixed.seal(plaintextOf(headers, body));

    const served = await g.post(first);
    expect(served.status).toBe(200);
    expect(g.provider.calls).toHaveLength(1);
    expect(g.credits.remaining(pack.id)).toBe(9);
    // the client's one resend of the same bytes: the kept answer, no second charge, nothing forwarded
    const resent = await g.post(first);
    expect(resent.status).toBe(200);
    expect(Buffer.from(await resent.arrayBuffer()).equals(Buffer.from(await served.clone().arrayBuffer()))).toBe(true);
    expect(g.provider.calls).toHaveLength(1);
    expect(g.credits.remaining(pack.id)).toBe(9);
    // the same proof in other bytes under the same enc (only the ephemeral key's holder can make them): a replay
    const second = await fixed.seal(plaintextOf(headers, body, " "));
    expect(Buffer.from(second.subarray(0, 32)).equals(Buffer.from(first.subarray(0, 32)))).toBe(true);
    const replay = await g.post(second);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toEqual({ error: "this sealed request was already served" });
    expect(g.provider.calls).toHaveLength(1);
    expect(g.credits.remaining(pack.id)).toBe(9);
  });

  it("the sdk's sealer: served with a receipt for the payer, one unit; the same proof sealed again (another enc) is refused, nothing taken nor forwarded", async () => {
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    const body = chat("hello once");
    const call = await v2Call(g, pack, body);
    expect(call.inner?.status).toBe(200);
    const receipt = await verifyReceipt(call.inner!.receipt, { expectedSigner: g.machine.keys.address });
    expect(receipt.ok && receipt.receipt).toMatchObject({ payer: payer.address.toLowerCase(), amount: "15000", payment: `credit:${pack.id}-1u` });
    expect(g.credits.remaining(pack.id)).toBe(9);

    // the visitor keeps the token and the proof, and seals the same body again: a new context, a new enc
    const again = await createRequestSealer(g.machine.keys.hpke.publicKey, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
    expect(toHex(again.enc)).not.toBe(call.enc);
    const sealed = await again.seal(plaintextOf({ "x-credit-token": pack.token, "x-credit-proof": call.proof }, body));
    const refused = await g.post(sealed.message);
    expect(refused.status).toBe(402);
    expect(refused.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_MISMATCH);
    expect(g.credits.remaining(pack.id)).toBe(9);
    expect(g.provider.calls).toHaveLength(1);
  });

  it("a proof for another message's enc is refused before any work, and that message's own proof still works", async () => {
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    const other = await createRequestSealer(g.machine.keys.hpke.publicKey, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
    // signed for one context's enc, sealed with another's
    const swapped = await v2Call(g, pack, chat(), { sealWith: other });
    expect(swapped.outer.status).toBe(402);
    expect(swapped.outer.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_MISMATCH);
    expect(g.credits.remaining(pack.id)).toBe(10);
    expect(g.provider.calls).toHaveLength(0);
    expect((await v2Call(g, pack, chat())).inner?.status).toBe(200);
    expect(g.credits.remaining(pack.id)).toBe(9);
  });

  it("names the units the call takes: other units are refused; a call over 1 MB + 16 KiB takes 2 units with a proof for 2", async () => {
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    for (const units of [2, 0, 10]) {
      const wrong = await v2Call(g, pack, chat(`units ${units}`), { units });
      expect(wrong.outer.status).toBe(402);
      expect(wrong.outer.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_MISMATCH);
    }
    expect(g.credits.remaining(pack.id)).toBe(10);
    const large = chat("x".repeat(1_020_000));
    expect(unitsOf(pack.token, large)).toBe(2);
    const short = await v2Call(g, pack, large, { units: 1 });
    expect(short.outer.status).toBe(402);
    expect(short.outer.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_MISMATCH);
    const right = await v2Call(g, pack, large);
    expect(right.inner?.status).toBe(200);
    expect(g.credits.remaining(pack.id)).toBe(8);
    expect(g.provider.calls).toHaveLength(1);
  });

  it("a request padded with spaces after its JSON to the units its proof names (the site's chat, near a unit's boundary) is served; its receipt covers the padded bytes", async () => {
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    const body = chat("a short question, credited for 2 units");
    const sealer = await createRequestSealer(g.machine.keys.hpke.publicKey, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
    const proof = await payer.signMessage({ message: creditProofMessageV2(pack.id, body, toHex(sealer.enc), 2) });
    const json = plaintextOf({ "x-credit-token": pack.token, "x-credit-proof": proof }, body);
    const padded = new Uint8Array(AI_SIZE_UNIT_BYTES + 1 - SEALED_REQUEST_OVERHEAD_BYTES).fill(0x20);
    padded.set(json, 0);
    const sealed = await sealer.seal(padded);
    expect(sealed.message.length).toBe(AI_SIZE_UNIT_BYTES + 1);
    const outer = await g.post(sealed.message);
    expect(outer.status).toBe(200);
    const inner = JSON.parse(new TextDecoder().decode(await sealed.openResponse(new Uint8Array(await outer.arrayBuffer())))) as { status: number; receipt: unknown };
    expect(inner.status).toBe(200);
    const receipt = await verifyReceipt(inner.receipt, { expectedSigner: g.machine.keys.address });
    expect(receipt.ok && receipt.receipt).toMatchObject({ requestHash: hashBody(padded), payment: `credit:${pack.id}-2u`, amount: "30000" });
    expect(g.credits.remaining(pack.id)).toBe(8);
  });

  it("a v1 proof or no proof on a v2 pack: credit proof v2 required; a proof v2 by another key or for another body: refused", async () => {
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    const body = chat("v1 on v2");
    const v1proof = await payer.signMessage({ message: creditProofMessage(pack.id, body) });
    const v1 = await g.sealed(PATH, body, { headers: { "x-credit-token": pack.token, "x-credit-proof": v1proof } });
    expect(v1.outer.status).toBe(402);
    expect(v1.outer.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_REQUIRED);
    // the test gateway accepts bare tokens on v1 packs (CREDIT_PROOF=optional): never on a v2 pack
    const bare = await g.sealed(PATH, body, { headers: { "x-credit-token": pack.token } });
    expect(bare.outer.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_REQUIRED);
    const stolen = await v2Call(g, pack, body, { signer: someoneElse });
    expect(stolen.outer.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_MISMATCH);
    // a proof v2 signed for one body, sealed with another
    const sealer = await createRequestSealer(g.machine.keys.hpke.publicKey, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
    const proof = await payer.signMessage({ message: creditProofMessageV2(pack.id, chat("the body signed for"), toHex(sealer.enc), 1) });
    const swapped = await g.post((await sealer.seal(plaintextOf({ "x-credit-token": pack.token, "x-credit-proof": proof }, chat("another body")))).message);
    expect(swapped.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_MISMATCH);
    expect(g.credits.remaining(pack.id)).toBe(10);
    expect(g.provider.calls).toHaveLength(0);
  });

  it("without the sealed message's enc (a way in that does not give it), a v2 pack spends nothing", async () => {
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    const proof = await payer.signMessage({ message: creditProofMessageV2(pack.id, chat(), `0x${"11".repeat(32)}`, 1) });
    expect(await g.credits.use(pack.token, { model: FLASH, body: chat(), proof, units: 1 })).toEqual({ refused: CREDIT_PROOF_V2_MISMATCH });
    expect(await g.credits.use(pack.token, { model: FLASH, body: chat(), proof, units: 1, enc: `0x${"11".repeat(32)}` })).toMatchObject({ use: { amount: 15_000n } });
  });
});

describe("a v1 pack (the bridge) keeps v1 exactly as before", () => {
  it("serves the payer's v1 proof; a v2 proof is not a v1 proof (refused as before, as another payer's)", async () => {
    const g = await gateway();
    const pack = await buy(g, { model: FLASH });
    const body = chat("from the bridge");
    const proof = await payer.signMessage({ message: creditProofMessage(pack.id, body) });
    const served = await g.sealed(PATH, body, { headers: { "x-credit-token": pack.token, "x-credit-proof": proof } });
    expect(served.inner?.status).toBe(200);
    expect(g.credits.remaining(pack.id)).toBe(9);
    // a v1 proof is not bound to its message: on a v1 pack the same proof serves the same body again (the bridge's own payer)
    const again = await g.sealed(PATH, body, { headers: { "x-credit-token": pack.token, "x-credit-proof": proof } });
    expect(again.inner?.status).toBe(200);
    expect(g.credits.remaining(pack.id)).toBe(8);
    const v2 = await v2Call(g, pack, chat("a v2 proof on a v1 pack"));
    expect(v2.outer.status).toBe(402);
    expect(v2.outer.headers.get("x-credit-refused")).toBe("credit token of another payer");
    expect(g.credits.remaining(pack.id)).toBe(8);
  });
});

/**
 * Every machine's replay guard as one that holds `capacity` messages. The kit's holds 2 000 000,
 * oldest dropped first, and free answers (an inner 404) add entries too: whoever kept a spent
 * message's ephemeral key could flush it with about 2 million free sealed requests. Undone after each test.
 */
function smallReplayGuard(capacity: number): void {
  const small = new ReplayGuard({ maxEntries: capacity });
  const reserve = ReplayGuard.prototype.reserve;
  vi.spyOn(ReplayGuard.prototype, "reserve").mockImplementation((message: Uint8Array) => reserve.call(small, message));
}

/** One free sealed request (no such route: an inner 404, answered inside the seal, so the guard keeps its `enc`). */
async function freeAnswer(g: TestGateway): Promise<void> {
  const free = await g.sealed("/no-such-route", {});
  expect(free.inner?.status).toBe(404);
}

describe("single use without the kit's replay guard (review of #138, item 1)", () => {
  it("a spent message's enc is refused even once the replay guard has forgotten it (a guard of 2, flushed by one free sealed request): the pack remembers it", async () => {
    smallReplayGuard(2);
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    const body = chat("once, even past the guard");
    const fixed = await fixedEncSealer(g.machine.keys.hpke.publicKey);
    const proof = await payer.signMessage({ message: creditProofMessageV2(pack.id, body, fixed.enc, unitsOf(pack.token, body)) });
    const headers = { "x-credit-token": pack.token, "x-credit-proof": proof };
    expect((await g.post(await fixed.seal(plaintextOf(headers, body)))).status).toBe(200);
    expect(g.credits.remaining(pack.id)).toBe(9);
    // while the guard holds the enc, another message under it is the kit's replay (400)
    expect((await g.post(await fixed.seal(plaintextOf(headers, body, " ")))).status).toBe(400);
    // one free answer later the guard has dropped it: the same proof, sealed again under the same enc, reaches the pack
    await freeAnswer(g);
    const refused = await g.post(await fixed.seal(plaintextOf(headers, body, "  ")));
    expect(refused.status).toBe(402);
    expect(refused.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_SPENT);
    expect(g.credits.remaining(pack.id)).toBe(9);
    expect(g.provider.calls).toHaveLength(1);
  });

  it("a message whose work failed (nothing charged) gives its enc back: once the guard forgot it, the same bytes are served and charged once, then spent", async () => {
    smallReplayGuard(2);
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    const body = chat("refused by the provider first");
    const fixed = await fixedEncSealer(g.machine.keys.hpke.publicKey);
    const proof = await payer.signMessage({ message: creditProofMessageV2(pack.id, body, fixed.enc, unitsOf(pack.token, body)) });
    const headers = { "x-credit-token": pack.token, "x-credit-proof": proof };
    const message = await fixed.seal(plaintextOf(headers, body));
    // the provider refuses (an inner 429 inside the seal): the unit and the enc go back to the pack
    g.provider.respond = () => new Response(JSON.stringify({ error: { message: "slow down" } }), { status: 429, headers: { "content-type": "application/json" } });
    expect((await g.post(message)).status).toBe(200);
    expect(g.credits.remaining(pack.id)).toBe(10);
    g.provider.respond = null;
    expect((await g.post(message)).status).toBe(400);
    await freeAnswer(g);
    expect((await g.post(message)).status).toBe(200);
    expect(g.credits.remaining(pack.id)).toBe(9);
    expect(g.provider.calls).toHaveLength(2);
    // charged now: past the guard again, other bytes under that enc are the pack's refusal
    expect((await g.post(await fixed.seal(plaintextOf(headers, body, " ")))).status).toBe(400);
    await freeAnswer(g);
    const refused = await g.post(await fixed.seal(plaintextOf(headers, body, "  ")));
    expect(refused.headers.get("x-credit-refused")).toBe(CREDIT_PROOF_V2_SPENT);
    expect(g.credits.remaining(pack.id)).toBe(9);
    expect(g.provider.calls).toHaveLength(2);
  });

  it("the pack holds a message's enc from the start of its use: refused in flight and once spent, usable again once released; at most its units; a v1 pack never looks at it", async () => {
    const g = await gateway();
    const pack = await buy(g, { model: FLASH, proof: "v2" });
    const body = chat("the book itself");
    const enc = `0x${"5a".repeat(32)}`;
    const use = async (e: string) => g.credits.use(pack.token, { model: FLASH, body, proof: await payer.signMessage({ message: creditProofMessageV2(pack.id, body, e, 1) }), units: 1, enc: e });
    const first = await use(enc);
    if (!("use" in first)) throw new Error(first.refused);
    // in flight: refused, nothing more taken
    expect(await use(enc)).toEqual({ refused: CREDIT_PROOF_V2_SPENT });
    expect(g.credits.remaining(pack.id)).toBe(9);
    // released (the work failed, nothing charged): its unit and its enc come back
    first.use.release();
    expect(g.credits.remaining(pack.id)).toBe(10);
    const again = await use(enc);
    if (!("use" in again)) throw new Error(again.refused);
    again.use.commit();
    again.use.release(); // after the commit: nothing changes
    expect(g.credits.remaining(pack.id)).toBe(9);
    // spent: refused for good, the same enc written in capitals too
    expect(await use(enc)).toEqual({ refused: CREDIT_PROOF_V2_SPENT });
    expect(await use(`0x${"5A".repeat(32)}`)).toEqual({ refused: CREDIT_PROOF_V2_SPENT });
    // other messages spend the pack to its end; then any message is "used up"
    for (let i = 1; i <= 9; i++) {
      const u = await use(`0x${i.toString(16).padStart(64, "0")}`);
      if (!("use" in u)) throw new Error(u.refused);
      u.use.commit();
    }
    expect(g.credits.remaining(pack.id)).toBe(0);
    expect(await use(`0x${"77".repeat(32)}`)).toEqual({ refused: "credit pack used up" });

    // a v1 pack (the bridge): the same enc is served twice, as before (a v1 proof names no message)
    const v1 = await buy(g, { model: FLASH });
    const v1proof = await payer.signMessage({ message: creditProofMessage(v1.id, body) });
    for (let i = 0; i < 2; i++) {
      const u = await g.credits.use(v1.token, { model: FLASH, body, proof: v1proof, units: 1, enc });
      if (!("use" in u)) throw new Error(u.refused);
      u.use.commit();
    }
    expect(g.credits.remaining(v1.id)).toBe(8);
  });
});
