/**
 * Property tests of the HPKE channel (spec S2 § 1, invariant I1): what the bridge seals for a
 * machine's admitted key opens there and nowhere else, and any change on the way is refused.
 * Keys are derived from random input key material, so a failure shrinks to a reproducible case.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_HPKE_INFO,
  HPKE_ENC_LENGTH,
  HpkeError,
  deriveHpkeKeyPair,
  hpkeOpen,
  hpkeSeal,
  openRequest,
  sealRequest,
} from "../src/hpke.ts";

/** `PROPERTY_SCALE=10 pnpm test` runs ten times more cases (a deeper local run). */
const runs = (n: number) => Math.max(1, Math.round(n * Number(process.env.PROPERTY_SCALE ?? 1)));

const ikm = fc.uint8Array({ minLength: 32, maxLength: 32 });
/** Plaintexts: empty, small, and up to 16 KiB (the AEAD has no block boundary to hide behind). */
const body = fc.oneof(fc.constant(new Uint8Array(0)), fc.uint8Array({ maxLength: 64 }), fc.uint8Array({ minLength: 1000, maxLength: 16 * 1024 }));
/** An `info`: absent (the default), a string with any Unicode, or raw bytes. */
const info = fc.oneof(fc.constant(undefined), fc.string({ unit: "binary", maxLength: 40 }), fc.uint8Array({ maxLength: 40 }));
const aad = fc.oneof(fc.constant(undefined), fc.uint8Array({ maxLength: 64 }));
/** A byte change: where (as a fraction of the length) and a non-zero XOR mask (so every bit, the top bit of the X25519 key included). */
const flip = fc.record({ at: fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }), mask: fc.integer({ min: 1, max: 255 }) });

const options = (i: string | Uint8Array | undefined, a: Uint8Array | undefined) => ({ ...(i === undefined ? {} : { info: i }), ...(a === undefined ? {} : { aad: a }) });

function flipped(bytes: Uint8Array, f: { at: number; mask: number }): Uint8Array {
  const out = bytes.slice();
  const i = Math.floor(f.at * out.length);
  out[i] = out[i]! ^ f.mask;
  return out;
}

async function refused(task: Promise<unknown>): Promise<boolean> {
  try {
    await task;
    return false;
  } catch (error) {
    return error instanceof HpkeError;
  }
}

describe("hpkeSeal / hpkeOpen (properties)", () => {
  it("round-trips any body, info and aad", async () => {
    await fc.assert(
      fc.asyncProperty(ikm, body, info, aad, async (seed, plaintext, i, a) => {
        const recipient = await deriveHpkeKeyPair(seed);
        const sealed = await hpkeSeal(recipient.publicKey, plaintext, options(i, a));
        expect(sealed.enc).toHaveLength(HPKE_ENC_LENGTH);
        expect(sealed.ciphertext).toHaveLength(plaintext.length + 16);
        expect(await hpkeOpen(recipient, sealed, options(i, a))).toEqual(plaintext);
      }),
      { numRuns: runs(150) },
    );
  });

  it("never opens with another key", async () => {
    await fc.assert(
      fc.asyncProperty(ikm, ikm, body, async (seedA, seedB, plaintext) => {
        fc.pre(Buffer.compare(Buffer.from(seedA), Buffer.from(seedB)) !== 0);
        const [a, b] = [await deriveHpkeKeyPair(seedA), await deriveHpkeKeyPair(seedB)];
        expect(await refused(hpkeOpen(b, await hpkeSeal(a.publicKey, plaintext)))).toBe(true);
      }),
      { numRuns: runs(100) },
    );
  });

  it("never opens a message with one flipped byte, in enc or in the ciphertext", async () => {
    await fc.assert(
      fc.asyncProperty(ikm, body, fc.boolean(), flip, async (seed, plaintext, inEnc, f) => {
        const recipient = await deriveHpkeKeyPair(seed);
        const sealed = await hpkeSeal(recipient.publicKey, plaintext);
        const altered = inEnc ? { enc: flipped(sealed.enc, f), ciphertext: sealed.ciphertext } : { enc: sealed.enc, ciphertext: flipped(sealed.ciphertext, f) };
        expect(await refused(hpkeOpen(recipient, altered))).toBe(true);
      }),
      { numRuns: runs(150) },
    );
  });

  it("never opens with another info or aad", async () => {
    await fc.assert(
      fc.asyncProperty(ikm, body, fc.uint8Array({ maxLength: 32 }), fc.uint8Array({ maxLength: 32 }), fc.boolean(), async (seed, plaintext, x, y, changeInfo) => {
        fc.pre(Buffer.compare(Buffer.from(x), Buffer.from(y)) !== 0);
        const recipient = await deriveHpkeKeyPair(seed);
        const sent = changeInfo ? { info: x } : { aad: x };
        const read = changeInfo ? { info: y } : { aad: y };
        expect(await refused(hpkeOpen(recipient, await hpkeSeal(recipient.publicKey, plaintext, sent), read))).toBe(true);
      }),
      { numRuns: runs(100) },
    );
  });
});

describe("sealRequest / openRequest, the sealed HTTP envelope (properties)", () => {
  const AAD = new TextEncoder().encode("POST /sealed/v1");

  it("round-trips a request and its response, and only the sender reads the response", async () => {
    await fc.assert(
      fc.asyncProperty(ikm, body, body, async (seed, request, response) => {
        const machine = await deriveHpkeKeyPair(seed);
        const sealed = await sealRequest(machine.publicKey, request, { info: DEFAULT_HPKE_INFO, aad: AAD });
        expect(sealed.message).toHaveLength(HPKE_ENC_LENGTH + request.length + 16);
        const opened = await openRequest(machine, sealed.message, { info: DEFAULT_HPKE_INFO, aad: AAD });
        expect(opened.plaintext).toEqual(request);
        const answer = await opened.sealResponse(response);
        expect(await sealed.openResponse(answer)).toEqual(response);
        // another request to the same machine cannot read this answer
        const other = await sealRequest(machine.publicKey, request, { info: DEFAULT_HPKE_INFO, aad: AAD });
        expect(await refused(other.openResponse(answer))).toBe(true);
      }),
      { numRuns: runs(100) },
    );
  });

  it("refuses a request or a response with one flipped byte", async () => {
    await fc.assert(
      fc.asyncProperty(ikm, body, body, flip, flip, async (seed, request, response, f, g) => {
        const machine = await deriveHpkeKeyPair(seed);
        const sealed = await sealRequest(machine.publicKey, request, { aad: AAD });
        expect(await refused(openRequest(machine, flipped(sealed.message, f), { aad: AAD }))).toBe(true);
        const opened = await openRequest(machine, sealed.message, { aad: AAD });
        expect(await refused(sealed.openResponse(flipped(await opened.sealResponse(response), g)))).toBe(true);
      }),
      { numRuns: runs(100) },
    );
  });

  it("refuses any random bytes as a request (never throws anything but HpkeError)", async () => {
    const machine = await deriveHpkeKeyPair(new Uint8Array(32).fill(7));
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.uint8Array({ maxLength: 47 }), fc.uint8Array({ minLength: 48, maxLength: 600 })), async (bytes) => {
        expect(await refused(openRequest(machine, bytes, { aad: AAD }))).toBe(true);
      }),
      { numRuns: runs(200) },
    );
  });
});
