/**
 * Property tests of canonical JSON (the bytes we hash and sign: rules hash, credit tokens, model
 * attestations): one value has exactly one encoding, whatever the key order or the spacing it
 * arrived with, the encoding reads back to the value, and refused values never yield bytes.
 */
import { isDeepStrictEqual } from "node:util";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CanonicalJsonError, canonicalJson, canonicalJsonBytes, keccak256CanonicalJson, type JsonValue } from "../src/canonicalJson.ts";

const runs = (n: number) => Math.max(1, Math.round(n * Number(process.env.PROPERTY_SCALE ?? 1)));

/** Strings of any Unicode scalar (astral included), plus the characters JSON escapes. */
const text = fc.oneof(
  fc.string({ unit: "binary", maxLength: 12 }),
  fc.string({ unit: fc.constantFrom("\\", '"', "\n", "\u0000", "\u001f", " ", " ", "é", "😀", "a", "\u007f"), maxLength: 8 }),
);
/** Keys: short, so that collisions and prefixes (`a`, `ab`, `aB`) come often; `__proto__` and numbers too. */
const key = fc.oneof(fc.string({ unit: fc.constantFrom("a", "b", "B", "é", "😀", "0", "1", "_"), maxLength: 3 }), fc.constantFrom("__proto__", "constructor", "10", "9", "-1", ""));
const integer = fc.oneof(fc.integer(), fc.maxSafeInteger(), fc.constantFrom(0, -0, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER));

const { value: jsonValue } = fc.letrec<{ value: JsonValue }>((tie) => ({
  value: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    fc.constant(null),
    fc.boolean(),
    integer,
    text,
    fc.array(tie("value"), { maxLength: 4 }),
    fc.dictionary(key, tie("value"), { maxKeys: 5 }),
  ),
}));

/** The same value rebuilt with every object's keys inserted in another order (a permutation drawn by fast-check). */
function reorder(value: JsonValue, order: number[]): JsonValue {
  let k = 0;
  const walk = (v: JsonValue): JsonValue => {
    if (Array.isArray(v)) return v.map(walk);
    if (v === null || typeof v !== "object") return v;
    const entries = Object.entries(v);
    const shuffled: Array<[string, JsonValue]> = [];
    const pool = [...entries];
    while (pool.length > 0) shuffled.push(pool.splice((order[k++ % Math.max(order.length, 1)] ?? 0) % pool.length, 1)[0]!);
    const out: Record<string, JsonValue> = {};
    for (const [name, item] of shuffled) Object.defineProperty(out, name, { value: walk(item), enumerable: true, writable: true, configurable: true });
    return out;
  };
  return walk(value);
}

/** An independent writer: JSON.stringify for leaves, keys compared code unit by code unit. */
function byCodeUnits(v: JsonValue): string {
  if (Array.isArray(v)) return `[${v.map(byCodeUnits).join(",")}]`;
  if (v === null || typeof v !== "object") return JSON.stringify(Object.is(v, -0) ? 0 : v);
  const keys = Object.keys(v).sort((a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a.charCodeAt(i) !== b.charCodeAt(i)) return a.charCodeAt(i) - b.charCodeAt(i);
    return a.length - b.length;
  });
  return `{${keys.map((k) => `${JSON.stringify(k)}:${byCodeUnits(v[k]!)}`).join(",")}}`;
}

/** -0 reads back as 0: the only value whose canonical text is another value's. */
const normalized = (v: JsonValue): JsonValue => JSON.parse(JSON.stringify(v, (_k, x: unknown) => (Object.is(x, -0) ? 0 : x))) as JsonValue;

describe("canonicalJson (properties)", () => {
  it("does not depend on key order or on the spacing of the text it came from", () => {
    fc.assert(
      fc.property(jsonValue, fc.array(fc.nat(), { minLength: 1, maxLength: 20 }), fc.constantFrom(0, 1, 2, "\t"), (v, order, space) => {
        const once = canonicalJson(v);
        expect(canonicalJson(reorder(v, order))).toBe(once);
        expect(canonicalJson(JSON.parse(JSON.stringify(reorder(v, order), null, space)))).toBe(once);
      }),
      { numRuns: runs(400) },
    );
  });

  it("round-trips: the text reads back to the value, and encoding it again gives the same bytes", () => {
    fc.assert(
      fc.property(jsonValue, (v) => {
        const once = canonicalJson(v);
        const back = JSON.parse(once) as JsonValue;
        expect(back).toEqual(normalized(v));
        expect(canonicalJson(back)).toBe(once);
        expect(new TextDecoder().decode(canonicalJsonBytes(v))).toBe(once);
        // keys in UTF-16 code unit order (RFC 8785), no space outside strings
        expect(once).toBe(byCodeUnits(v));
      }),
      { numRuns: runs(400) },
    );
  });

  it("never gives two values the same encoding (nor the same hash)", () => {
    // a small domain, so that near-equal pairs (same keys, one leaf apart; -0 and 0) come often
    const { tiny } = fc.letrec<{ tiny: JsonValue }>((tie) => ({
      tiny: fc.oneof(
        { depthSize: "small" },
        fc.constantFrom<JsonValue>(null, true, false, 0, -0, 1, "", "0", "a", "\u00e9", "e\u0301"),
        fc.array(tie("tiny"), { maxLength: 3 }),
        fc.dictionary(fc.constantFrom("a", "b", "10", "9"), tie("tiny"), { maxKeys: 3 }),
      ),
    }));
    fc.assert(
      fc.property(tiny, tiny, (a, b) => {
        const same = isDeepStrictEqual(normalized(a), normalized(b));
        expect(canonicalJson(a) === canonicalJson(b)).toBe(same);
        expect(keccak256CanonicalJson(a) === keccak256CanonicalJson(b)).toBe(same);
      }),
      { numRuns: runs(1000) },
    );
  });

  it("refuses, anywhere in a value, a float, NaN, an unsafe integer, a bigint, undefined in an array, a lone surrogate or a class instance", () => {
    const bad = fc.oneof(
      fc.double({ noInteger: true }),
      fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, -(2 ** 60)),
      fc.bigInt(),
      fc.constantFrom("\ud800", "a\udc00", "\udbffA", "😀".slice(0, 1)),
      fc.constant(new Date(0)),
      fc.constant(new Map()),
      fc.constant([undefined]),
    );
    const at = fc.array(fc.oneof(fc.constant("array" as const), key), { maxLength: 4 });
    fc.assert(
      fc.property(bad, at, fc.boolean(), (poison, path, asKey) => {
        // bury the bad value (or a lone surrogate as a key) under a random path of arrays and objects
        let v: unknown = asKey && typeof poison === "string" ? { [poison]: 1 } : poison;
        for (const step of path) v = step === "array" ? [v] : Object.defineProperty({}, step, { value: v, enumerable: true });
        expect(() => canonicalJson(v)).toThrow(CanonicalJsonError);
      }),
      { numRuns: runs(300) },
    );
  });
});
