/**
 * Property tests of a machine's sealed door (`POST /sealed/v1`) and of the body reader under it:
 * - `readBodyLimited`: for random bodies at and around the limit, split in random chunks, with a
 *   true, false, absent or nonsense `content-length`, the answer is the body or null exactly as the
 *   limit says, and no more than the limit plus one chunk is ever pulled; with a pace (on a fake
 *   clock, so no flaky timing), a sender is cut off exactly when it falls behind the pace.
 * - the endpoint: any body that is not a request sealed for this machine's key gets an outer 400
 *   and reaches no route; a sealed request is served at most once whatever the order and overlap
 *   of its copies (replay guard), and an altered copy sent first does not block the real one.
 */
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { deriveHpkeKeyPair, sealRequest } from "@am/sdk";
import { BodyTooSlowError, readBodyLimited } from "../src/body.ts";
import type { Machine, SealedRoute } from "../src/machine.ts";
import { MAX_SEALED_BYTES, SEALED_AAD, sealInnerRequest } from "../src/sealed.ts";
import { createTestMachine } from "../src/testing.ts";

const runs = (n: number) => Math.max(1, Math.round(n * Number(process.env.PROPERTY_SCALE ?? 1)));

// ---------------------------------------------------------------- readBodyLimited

/** A body as a stream of the given chunk sizes, counting what the reader pulled. */
function streamOf(sizes: number[], options: { delays?: number[] } = {}) {
  let i = 0;
  let pulled = 0;
  let byte = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (i >= sizes.length) return controller.close();
      const delay = options.delays?.[i];
      if (delay !== undefined) await new Promise((r) => setTimeout(r, delay));
      const chunk = new Uint8Array(sizes[i]!).map(() => byte++ & 0xff);
      i++;
      pulled += chunk.length;
      try {
        controller.enqueue(chunk);
        if (i >= sizes.length) controller.close();
      } catch {
        // the reader cancelled while this chunk was on its way
      }
    },
  });
  return { stream, pulled: () => pulled };
}

/** What `readBodyLimited` reads: the headers and the body stream (no HTTP library in between). */
const message = (stream: ReadableStream<Uint8Array> | null, contentLength?: string) =>
  ({ headers: new Headers(contentLength === undefined ? {} : { "content-length": contentLength }), body: stream }) as unknown as Request;

const expectedBytes = (total: number) => new Uint8Array(total).map((_, k) => k & 0xff);

describe("readBodyLimited (properties)", () => {
  it("returns the body, or null when it is over the limit (declared or read), and never pulls more than the limit plus one chunk", async () => {
    const arb = fc
      .record({ max: fc.integer({ min: 0, max: 4096 }), around: fc.integer({ min: -3, max: 3 }), far: fc.boolean() })
      .chain(({ max, around, far }) => {
        const total = Math.max(0, far ? max * 3 + around : max + around);
        return fc.record({
          max: fc.constant(max),
          total: fc.constant(total),
          // random chunk sizes summing to total (cut points), empty chunks included
          cuts: fc.array(fc.integer({ min: 0, max: total }), { maxLength: 8 }),
          declared: fc.oneof(
            fc.constant(undefined),
            fc.constant(String(total)),
            fc.integer({ min: 0, max: 10_000 }).map(String),
            fc.constantFrom("", "abc", "-1", " 5 ", "1e9", "0x10", "Infinity", String(max), String(max + 1)),
          ),
        });
      });
    await fc.assert(
      fc.asyncProperty(arb, async ({ max, total, cuts, declared }) => {
        const points = [0, ...[...cuts].sort((a, b) => a - b), total];
        const sizes = points.slice(1).map((p, k) => p - points[k]!);
        const { stream, pulled } = streamOf(sizes);
        const body = await readBodyLimited(message(stream, declared), max);
        const declaredOver = declared !== undefined && Number(declared) > max;
        if (declaredOver || total > max) expect(body).toBeNull();
        else expect(body).toEqual(expectedBytes(total));
        expect(pulled()).toBeLessThanOrEqual(max + Math.max(0, ...sizes));
      }),
      { numRuns: runs(500) },
    );
  });

  describe("with a pace, on a fake clock", () => {
    beforeAll(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    });
    afterAll(() => {
      vi.useRealTimers();
    });

    it("cuts a sender off exactly when its bytes fall behind grace + size / rate", async () => {
      const arb = fc.record({
        graceMs: fc.integer({ min: 0, max: 2000 }),
        minBytesPerSecond: fc.integer({ min: 1, max: 5000 }),
        chunks: fc.array(fc.record({ size: fc.integer({ min: 1, max: 3000 }), delay: fc.integer({ min: 0, max: 3000 }) }), { minLength: 1, maxLength: 6 }),
      });
      await fc.assert(
        fc.asyncProperty(arb, async ({ graceMs, minBytesPerSecond, chunks }) => {
          // the model: chunk k arrives at the sum of the delays; after k chunks the next must come before grace + bytes / rate
          let at = 0;
          let bytes = 0;
          let cut = false;
          let tie = false;
          for (const c of chunks) {
            at += c.delay;
            const due = graceMs + (bytes / minBytesPerSecond) * 1000;
            if (Math.abs(at - due) < 2) tie = true;
            if (at > due) {
              cut = true;
              break;
            }
            bytes += c.size;
          }
          fc.pre(!tie);
          const max = 1_000_000;
          const { stream, pulled } = streamOf(chunks.map((c) => c.size), { delays: chunks.map((c) => c.delay) });
          const reading = readBodyLimited(message(stream), max, { graceMs, minBytesPerSecond }).then(
            (b) => ({ ok: true as const, b }),
            (e: unknown) => ({ ok: false as const, e }),
          );
          await vi.runAllTimersAsync();
          const result = await reading;
          if (cut) {
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.e).toBeInstanceOf(BodyTooSlowError);
            expect(pulled()).toBeLessThanOrEqual(bytes + Math.max(...chunks.map((c) => c.size)));
          } else {
            expect(result).toEqual({ ok: true, b: expectedBytes(chunks.reduce((n, c) => n + c.size, 0)) });
          }
          expect(vi.getTimerCount()).toBe(0);
        }),
        { numRuns: runs(300) },
      );
    });
  });
});

// ---------------------------------------------------------------- the sealed endpoint

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

async function freeMachine() {
  const served: string[] = [];
  const route: SealedRoute = {
    async handle(request) {
      served.push(JSON.stringify(request.body));
      await new Promise((r) => setTimeout(r, Math.random() < 0.5 ? 0 : 2));
      return { status: 200, body: { ok: true } };
    },
  };
  const t = await createTestMachine({ role: "skill:video-cut", config: { skillVersion: "1.0.0" } });
  machines.push(t.machine);
  t.machine.sealedRoute("/run", route);
  await t.boot();
  return { machine: t.machine, served };
}

const post = (machine: Machine, body: Uint8Array | ReadableStream<Uint8Array>, headers: Record<string, string> = {}) =>
  machine.app.request("/sealed/v1", { method: "POST", body: body as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream", ...headers }, ...(body instanceof ReadableStream ? { duplex: "half" } : {}) } as RequestInit);

const flip = fc.record({ at: fc.nat(), mask: fc.integer({ min: 1, max: 255 }) });
const flipped = (bytes: Uint8Array, f: { at: number; mask: number }) => {
  const out = bytes.slice();
  out[f.at % out.length] = out[f.at % out.length]! ^ f.mask;
  return out;
};

describe("POST /sealed/v1 (properties)", () => {
  it("answers 400, and serves nothing, to any body that is not a request sealed for this machine", async () => {
    const { machine, served } = await freeMachine();
    const other = await deriveHpkeKeyPair(new Uint8Array(32).fill(9));
    const enc = new TextEncoder();
    const notSealed = fc.oneof(
      fc.uint8Array({ maxLength: 47 }),
      fc.uint8Array({ minLength: 48, maxLength: 2000 }),
      // sealed for another key
      fc.jsonValue().map((v) => ({ to: "other" as const, plaintext: enc.encode(JSON.stringify({ v: 1, method: "POST", path: "/run", headers: {}, body: v })) })),
      // sealed for this key with another aad, or with another info
      fc.jsonValue().map((v) => ({ to: "wrong-aad" as const, plaintext: enc.encode(JSON.stringify({ v: 1, method: "POST", path: "/run", headers: {}, body: v })) })),
      // sealed for this key, but the inner request is not one (not JSON, not UTF-8, bad fields)
      fc.oneof(
        fc.uint8Array({ maxLength: 64 }),
        fc.constantFrom("", "null", "[]", '{"v":2,"method":"POST","path":"/run","body":{}}', '{"v":1,"method":"PUT","path":"/run","body":{}}', '{"v":1,"method":"POST","path":"run","body":{}}', '{"v":1,"method":"POST","path":"/../x y","body":{}}', '{"v":1,"method":"POST","path":"/run","headers":{"X Bad":"a"},"body":{}}').map((s) => enc.encode(s)),
      ).map((plaintext) => ({ to: "self-bad-inner" as const, plaintext })),
      // a real sealed request with one flipped byte
      fc.tuple(fc.jsonValue(), flip).map(([v, f]) => ({ to: "flipped" as const, plaintext: enc.encode(JSON.stringify({ v: 1, method: "POST", path: "/run", headers: {}, body: v })), f })),
    );
    await fc.assert(
      fc.asyncProperty(notSealed, async (input) => {
        let body: Uint8Array;
        if (input instanceof Uint8Array) body = input;
        else if (input.to === "other") body = (await sealRequest(other.publicKey, input.plaintext, { aad: SEALED_AAD })).message;
        else if (input.to === "wrong-aad") body = (await sealRequest(machine.keys.hpke.publicKey, input.plaintext, { aad: new TextEncoder().encode("POST /sealed/v2") })).message;
        else if (input.to === "self-bad-inner") {
          // JSON that parses but is not an inner request, or bytes that are not UTF-8 JSON
          const text = new TextDecoder().decode(input.plaintext);
          let valid = false;
          try {
            const v = JSON.parse(text) as { v?: unknown; method?: unknown; path?: unknown };
            valid = v !== null && typeof v === "object" && v.v === 1 && v.method === "POST" && v.path === "/run";
          } catch {
            valid = false;
          }
          fc.pre(!valid);
          body = (await sealRequest(machine.keys.hpke.publicKey, input.plaintext, { aad: SEALED_AAD })).message;
        } else body = flipped((await sealRequest(machine.keys.hpke.publicKey, input.plaintext, { aad: SEALED_AAD })).message, input.f);
        const before = served.length;
        const response = await post(machine, body);
        expect(response.status).toBe(400);
        expect(served.length).toBe(before);
      }),
      { numRuns: runs(300) },
    );
  });

  it("serves each sealed request at most once, whatever the order and overlap of its copies, and an altered copy first blocks nothing", async () => {
    const { machine, served } = await freeMachine();
    const arb = fc.record({
      count: fc.integer({ min: 1, max: 4 }),
      // batches of sends at the same time: which request, and whether this copy is altered (a flipped byte)
      batches: fc.array(fc.array(fc.record({ pick: fc.nat(), altered: fc.option(flip, { nil: null, freq: 4 }) }), { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 4 }),
    });
    await fc.assert(
      fc.asyncProperty(arb, async ({ count, batches }) => {
        const tag = Math.random().toString(36).slice(2);
        const requests = await Promise.all(Array.from({ length: count }, (_, k) => sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body: { tag, k } })));
        const okBy = new Map<number, number>();
        for (const batch of batches) {
          const responses = await Promise.all(batch.map((s) => post(machine, s.altered ? flipped(requests[s.pick % count]!.message, s.altered) : requests[s.pick % count]!.message)));
          for (const [k, response] of responses.entries()) {
            const s = batch[k]!;
            if (s.altered) expect(response.status).toBe(400);
            else if (response.status === 200) okBy.set(s.pick % count, (okBy.get(s.pick % count) ?? 0) + 1);
            // 409: a second copy sent while the first is served and another copy already waits for it
            else expect([400, 409]).toContain(response.status);
          }
        }
        const sentReal = new Set(batches.flat().filter((s) => !s.altered).map((s) => s.pick % count));
        for (const k of sentReal) expect(okBy.get(k)).toBe(1);
        const mine = served.filter((s) => s.includes(tag));
        expect(mine.length).toBe(sentReal.size);
        expect(new Set(mine).size).toBe(mine.length);
      }),
      { numRuns: runs(60) },
    );
  });

  it("answers 413 above the limit and 400 at or below it, for unsealed bodies sent whole or chunked", async () => {
    const { machine, served } = await freeMachine();
    const max = machine.maxSealedBytes;
    expect(max).toBe(MAX_SEALED_BYTES);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: -2, max: 2 }), fc.boolean(), fc.integer({ min: 1, max: 255 }), async (around, chunked, fill) => {
        const size = max + around;
        const bytes = new Uint8Array(size).fill(fill);
        let pulled = 0;
        const chunk = 64 * 1024;
        const body = chunked
          ? new ReadableStream<Uint8Array>({
              pull(c) {
                if (pulled >= size) return c.close();
                const n = Math.min(chunk, size - pulled);
                pulled += n;
                c.enqueue(bytes.subarray(pulled - n, pulled));
              },
            })
          : bytes;
        const response = await post(machine, body);
        expect(response.status).toBe(size > max ? 413 : 400);
        if (chunked) expect(pulled).toBeLessThanOrEqual(max + 2 * chunk);
        expect(served).toEqual([]);
      }),
      { numRuns: runs(15) },
    );
  });

  it("serves a sealed request of exactly the limit, and refuses one byte more with 413", async () => {
    const { machine, served } = await freeMachine();
    const max = machine.maxSealedBytes;
    const sized = async (total: number) => {
      // pad the body so that the sealed message is `total` bytes (enc 32 + plaintext + tag 16)
      const empty = (await sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body: { pad: "" } })).message.length;
      return sealInnerRequest(machine.keys.hpke.publicKey, { path: "/run", body: { pad: "A".repeat(total - empty) } });
    };
    const exact = await sized(max);
    expect(exact.message.length).toBe(max);
    expect((await post(machine, exact.message)).status).toBe(200);
    const over = await sized(max + 1);
    expect((await post(machine, over.message)).status).toBe(413);
    expect(served).toHaveLength(1);
  });
});
