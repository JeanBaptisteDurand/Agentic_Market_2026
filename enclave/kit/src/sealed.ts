/**
 * The sealed HTTP channel (COMMON.md, "Sealed HTTP"): the bridge, the MCP server or another
 * machine seals an inner request to the machine's HPKE key admitted on `EnclaveRegistry`.
 *
 * - `POST /sealed/v1`, `Content-Type: application/octet-stream`, body = `sealRequest(...).message`
 *   of `@am/sdk` (`enc ‖ ciphertext`), HPKE `info` = `DEFAULT_HPKE_INFO`, `aad` = UTF-8 of
 *   `POST /sealed/v1`.
 * - Inner request (UTF-8 JSON): `{ "v": 1, "method": "POST", "path": "/v1/chat/completions", "headers": { "x-credit-token": "…" }, "body": <JSON> }`.
 * - Outer `200` with `sealResponse(...)` bytes; inner response (UTF-8 JSON):
 *   `{ "v": 1, "status", "headers", "body", "receipt": <signed receipt or null> }`.
 *
 * The receipt's hashes are over what is in clear inside the seal:
 * - `requestHash` = sha256 of the exact plaintext bytes of the sealed request (the inner request JSON as sent);
 * - `responseHash` = sha256 of the UTF-8 of `JSON.stringify(body)`, `body` being the inner response's
 *   `body` field (the bridge gets the same text back with `JSON.stringify(JSON.parse(inner).body)`).
 */
import { DEFAULT_HPKE_INFO, hashBody, HpkeError, openRequest, sealRequest, type HpkeKeyPair, type SignedReceipt } from "@am/sdk";
import type { Hex } from "viem";
import { z } from "zod";

export const SEALED_PATH = "/sealed/v1";
export const SEALED_AAD_TEXT = "POST /sealed/v1";
export const SEALED_AAD = new TextEncoder().encode(SEALED_AAD_TEXT);
/** A request is 1 MB at most by default (spec S2 § 2, lesson of ArcHive); the inner JSON adds its wrapping. */
export const MAX_INNER_BODY_BYTES = 1_000_000;
/** The sealed message: the inner request, plus `enc` (32 bytes), the AEAD tag (16) and the wrapping. */
export const MAX_SEALED_BYTES = MAX_INNER_BODY_BYTES + 16 * 1024;
/** What `HPKE` adds to a plaintext (`enc` and the AEAD tag), plus the outer wrapping kept for it. */
export const SEALED_OVERHEAD_BYTES = 16 * 1024;
/**
 * The largest sealed body any machine may accept (`MachineConfig.maxSealedBytes`): a role that
 * declares more (a skill whose manifest takes large files) is refused at start. 64 MiB.
 */
export const MAX_SEALED_BYTES_CEILING = 64 * 1024 * 1024;

/** Checks a per-machine sealed body limit: an integer from `MAX_SEALED_BYTES` to `MAX_SEALED_BYTES_CEILING`. */
export function checkSealedLimit(maxBytes: number): number {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < MAX_SEALED_BYTES || maxBytes > MAX_SEALED_BYTES_CEILING) {
    throw new RangeError(`a sealed body limit is ${MAX_SEALED_BYTES} to ${MAX_SEALED_BYTES_CEILING} bytes`);
  }
  return maxBytes;
}

export class SealedEnvelopeError extends Error {
  override name = "SealedEnvelopeError";
}

export const InnerRequestSchema = z.object({
  v: z.literal(1),
  method: z.enum(["GET", "POST"]),
  path: z.string().regex(/^\/[A-Za-z0-9._~/-]{0,200}$/, "expected a path like /v1/chat/completions"),
  headers: z.record(z.string().regex(/^[a-z0-9-]{1,64}$/), z.string().max(16_384)).default({}),
  body: z.unknown(),
});
export type InnerRequest = z.infer<typeof InnerRequestSchema>;

export type InnerResponse = {
  v: 1;
  status: number;
  headers: Record<string, string>;
  body: unknown;
  /** The signed receipt of a paid call (`{ receipt, signer, signature }`, the sdk's format); null otherwise. */
  receipt: SignedReceipt | null;
};

export type OpenedSealedRequest = {
  request: InnerRequest;
  /**
   * The message's HPKE `enc` (its first `HPKE_ENC_BYTES` bytes, `0x` + 64 lowercase hex): unique per
   * sealed request, the replay guard's key; a credit proof v2 names it (the gateway, 6/12).
   */
  enc: Hex;
  /** sha256 of the exact plaintext: the receipt's `requestHash`. */
  requestHash: Hex;
  /** Size of the plaintext in bytes (for logs). */
  size: number;
  /** Seals the inner response for the sender of this request only. */
  seal(response: InnerResponse): Promise<Uint8Array>;
};

/** sha256 of `JSON.stringify(body)`: the receipt's `responseHash`. */
export function responseHashOf(body: unknown): Hex {
  return hashBody(JSON.stringify(body ?? null));
}

/**
 * Opens a sealed request with the machine's in-memory HPKE key. Throws `SealedEnvelopeError` (outer 400).
 * `maxBytes`: the machine's limit (`MachineConfig.maxSealedBytes`), `MAX_SEALED_BYTES` by default.
 */
export async function openSealedRequest(hpke: HpkeKeyPair, message: Uint8Array, options: { maxBytes?: number } = {}): Promise<OpenedSealedRequest> {
  const maxBytes = options.maxBytes === undefined ? MAX_SEALED_BYTES : checkSealedLimit(options.maxBytes);
  if (message.length > maxBytes) throw new SealedEnvelopeError("sealed request too large");
  let opened: Awaited<ReturnType<typeof openRequest>>;
  try {
    opened = await openRequest(hpke, message, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
  } catch (error) {
    if (error instanceof HpkeError) throw new SealedEnvelopeError("cannot open: not sealed for this machine's key, or altered");
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(opened.plaintext));
  } catch {
    throw new SealedEnvelopeError("the inner request is not UTF-8 JSON");
  }
  if (typeof json === "object" && json !== null && !Array.isArray(json)) {
    const headers = (json as { headers?: unknown }).headers;
    if (typeof headers === "object" && headers !== null && !Array.isArray(headers)) {
      (json as { headers: Record<string, unknown> }).headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    }
  }
  const parsed = InnerRequestSchema.safeParse(json);
  if (!parsed.success) throw new SealedEnvelopeError(`malformed inner request: ${parsed.error.issues[0]?.path.join(".") ?? "?"}`);
  return {
    request: parsed.data,
    enc: `0x${Buffer.from(message.subarray(0, HPKE_ENC_BYTES)).toString("hex")}`,
    requestHash: hashBody(opened.plaintext),
    size: opened.plaintext.length,
    seal: (response) => opened.sealResponse(new TextEncoder().encode(JSON.stringify(response))),
  };
}

/**
 * The client side (the bridge, the MCP server, a machine buying from another): seals an inner
 * request to the HPKE key admitted on chain, and opens the answer. Given here for tests and for
 * the lanes that call machines.
 */
export async function sealInnerRequest(
  admittedHpkePublicKey: Uint8Array,
  request: { path: string; body: unknown; headers?: Record<string, string>; method?: "GET" | "POST" },
): Promise<{ message: Uint8Array; plaintext: Uint8Array; openResponse(bytes: Uint8Array): Promise<InnerResponse> }> {
  const plaintext = new TextEncoder().encode(
    JSON.stringify({ v: 1, method: request.method ?? "POST", path: request.path, headers: request.headers ?? {}, body: request.body }),
  );
  const sealed = await sealRequest(admittedHpkePublicKey, plaintext, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
  return {
    message: sealed.message,
    plaintext,
    async openResponse(bytes) {
      return JSON.parse(new TextDecoder().decode(await sealed.openResponse(bytes))) as InnerResponse;
    },
  };
}

/** The HPKE `enc` (X25519: 32 bytes) at the head of a sealed message: unique per request. */
export const HPKE_ENC_BYTES = 32;

/**
 * Refuses a sealed message seen before (a replay by whoever copied it on the way). A message is
 * reserved while it is served and remembered once the machine has answered it inside the seal;
 * an outer 402 or 503 (no sealed answer) gives it back, so the client may retry the same bytes
 * with its `X-PAYMENT` header, as x402 does. Remembered for `ttlMs` (default 8 days: longer than
 * a credit pack and an admission, so a replay can never consume a credit), `maxEntries` at most.
 */
export class ReplayGuard {
  readonly #seen = new Map<string, number>();
  readonly #inFlight = new Set<string>();
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #now: () => number;

  constructor(options: { ttlMs?: number; maxEntries?: number; now?: () => number } = {}) {
    this.#ttlMs = options.ttlMs ?? 8 * 86_400_000;
    this.#maxEntries = options.maxEntries ?? 2_000_000;
    this.#now = options.now ?? Date.now;
  }

  /** The replay key of a sealed message: its `enc`, in hex. */
  static keyOf(message: Uint8Array): string {
    return Buffer.from(message.subarray(0, HPKE_ENC_BYTES)).toString("hex");
  }

  /** Reserves a message; null if it was answered before or is being served now. */
  reserve(message: Uint8Array): { commit(): void; release(): void } | null {
    this.#prune();
    const key = ReplayGuard.keyOf(message);
    if (this.#seen.has(key) || this.#inFlight.has(key)) return null;
    this.#inFlight.add(key);
    let done = false;
    return {
      commit: () => {
        if (done) return;
        done = true;
        this.#inFlight.delete(key);
        this.#seen.set(key, this.#now());
      },
      release: () => {
        if (done) return;
        done = true;
        this.#inFlight.delete(key);
      },
    };
  }

  get size(): number {
    return this.#seen.size;
  }

  #prune(): void {
    const oldest = this.#now() - this.#ttlMs;
    for (const [key, at] of this.#seen) {
      if (at > oldest && this.#seen.size < this.#maxEntries) break;
      this.#seen.delete(key);
    }
  }
}
