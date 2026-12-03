/**
 * Canonical JSON: the one byte string we hash and sign for a JSON value.
 *
 * It is RFC 8785 (JCS) restricted to the values we use, so that every language can
 * reproduce it without a JCS library:
 * - objects: keys sorted by UTF-16 code units (JavaScript's default sort), no spaces;
 * - strings: escaped exactly as `JSON.stringify` does;
 * - numbers: safe integers only (amounts are base-unit strings, never numbers);
 * - `true`, `false`, `null`, arrays;
 * - an object key whose value is `undefined` is left out (as `JSON.stringify` does);
 *   anything else (floats, NaN, bigint, `undefined` in an array, Date, Map, class
 *   instances, functions, circular references, lone UTF-16 surrogates) is refused.
 *
 * The bytes are the UTF-8 encoding of that string.
 */
import { keccak256, type Hex } from "viem";

export class CanonicalJsonError extends Error {
  override name = "CanonicalJsonError";
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

// A lone UTF-16 surrogate is not valid Unicode (I-JSON, RFC 7493), so JCS refuses it.
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function writeString(value: string, path: string): string {
  if (LONE_SURROGATE_RE.test(value)) throw new CanonicalJsonError(`${path}: string contains a lone surrogate`);
  return JSON.stringify(value);
}

function write(value: unknown, path: string, open: Set<object>): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return writeString(value, path);
    case "number":
      if (!Number.isSafeInteger(value)) {
        throw new CanonicalJsonError(
          `${path}: only safe integers are allowed (write amounts as base-unit strings), got ${value}`,
        );
      }
      return Object.is(value, -0) ? "0" : String(value);
    case "object": {
      if (open.has(value)) throw new CanonicalJsonError(`${path}: circular reference`);
      open.add(value);
      try {
        return writeContainer(value, path, open);
      } finally {
        open.delete(value);
      }
    }
    default:
      throw new CanonicalJsonError(`${path}: a ${typeof value} cannot be written as canonical JSON`);
  }
}

function writeContainer(value: object, path: string, open: Set<object>): string {
  if (Array.isArray(value)) {
    const items = value.map((item: unknown, i) => {
      if (item === undefined) throw new CanonicalJsonError(`${path}[${i}]: undefined in an array`);
      return write(item, `${path}[${i}]`, open);
    });
    return `[${items.join(",")}]`;
  }
  if (!isPlainObject(value)) throw new CanonicalJsonError(`${path}: only plain objects are allowed`);
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const item = record[key];
    if (item === undefined) continue;
    parts.push(`${writeString(key, `${path} key`)}:${write(item, `${path}.${key}`, open)}`);
  }
  return `{${parts.join(",")}}`;
}

/** The canonical JSON text of a value (see the module comment for the rules). */
export function canonicalJson(value: unknown): string {
  return write(value, "$", new Set());
}

/** The UTF-8 bytes of the canonical JSON text: what we hash. */
export function canonicalJsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalJson(value));
}

/** keccak256 of the canonical JSON bytes, as `0x` + 64 lowercase hex digits. */
export function keccak256CanonicalJson(value: unknown): Hex {
  return keccak256(canonicalJsonBytes(value));
}
