import { keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import {
  CanonicalJsonError,
  canonicalJson,
  canonicalJsonBytes,
  keccak256CanonicalJson,
} from "../src/canonicalJson.ts";

describe("canonical JSON", () => {
  it("sorts keys at every depth and writes no spaces", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: true, y: null }], c: "x" } })).toBe(
      '{"a":{"c":"x","d":[3,{"y":null,"z":true}]},"b":1}',
    );
  });

  it("keeps array order", () => {
    expect(canonicalJson(["b", "a", 2, 1])).toBe('["b","a",2,1]');
  });

  it("sorts keys by UTF-16 code units, as RFC 8785 says", () => {
    // U+FFFF sorts after U+1F600 by code point, but before it by UTF-16 code unit (0xD83D < 0xFFFF).
    const last = String.fromCodePoint(0xffff);
    expect(canonicalJson({ [last]: 1, "😀": 2, "€": 3, é: 4, a: 5, Z: 6 })).toBe(
      `{"Z":6,"a":5,"é":4,"€":3,"😀":2,"${last}":1}`,
    );
  });

  it("escapes strings exactly like JSON.stringify", () => {
    expect(canonicalJson({ s: 'quote " backslash \\ newline \n tab \t ctrl \u0001 é' })).toBe(
      '{"s":"quote \\" backslash \\\\ newline \\n tab \\t ctrl \\u0001 é"}',
    );
  });

  it("leaves out object keys whose value is undefined", () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });

  it("refuses what has no single canonical form", () => {
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    for (const bad of [
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      2 ** 53,
      10n,
      [undefined],
      new Date(0),
      new Map(),
      () => 1,
      Symbol("x"),
      circular,
      { lone: "\ud800" },
      { "\udc00": 1 },
    ]) {
      expect(() => canonicalJson(bad), String(typeof bad)).toThrow(CanonicalJsonError);
    }
  });

  it("allows a repeated (non-circular) reference", () => {
    const shared = { x: 1 };
    expect(canonicalJson({ a: shared, b: shared })).toBe('{"a":{"x":1},"b":{"x":1}}');
  });

  it("writes -0 as 0 and accepts objects without a prototype", () => {
    const bare = Object.create(null) as Record<string, number>;
    bare["k"] = -0;
    expect(canonicalJson(bare)).toBe('{"k":0}');
  });

  it("hashes the UTF-8 bytes of the canonical text with keccak256", () => {
    const value = { é: "€", a: [1, 2] };
    const text = '{"a":[1,2],"é":"€"}';
    expect(new TextDecoder().decode(canonicalJsonBytes(value))).toBe(text);
    expect(keccak256CanonicalJson(value)).toBe(keccak256(toBytes(text)));
    expect(keccak256CanonicalJson(value)).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
