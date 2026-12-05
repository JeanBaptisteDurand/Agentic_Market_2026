/**
 * HPKE (RFC 9180) for the bridge ↔ enclave channel (spec S2 § 1): DHKEM(X25519, HKDF-SHA256),
 * HKDF-SHA256, AES-128-GCM, base mode, with `@hpke/core`.
 *
 * - `hpkeSeal` / `hpkeOpen`: one message to a recipient's public key.
 * - `sealRequest` / `openRequest`: a request and its response. The request is
 *   `enc (32 bytes) ‖ ciphertext`. The response is encrypted with a key exported from the
 *   request's HPKE context, as Oblivious HTTP does (RFC 9458 § 4.4): only the sender of the
 *   request can read it. Response = `response_nonce (16 bytes) ‖ ciphertext`.
 *
 * The recipient's public key must be the one admitted on Hedera for the machine (read on
 * chain, never the one the machine announces): checking that is the bridge's job (I1).
 */
import { Aes128Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";

export class HpkeError extends Error {
  override name = "HpkeError";
}

const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });

/** WebCrypto key types, as `@hpke/core` declares them (no DOM lib needed). */
type KemKeyPair = Awaited<ReturnType<typeof suite.kem.generateKeyPair>>;
export type HpkePrivateKey = KemKeyPair["privateKey"];

export const HPKE_SUITE = "DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM" as const;
/** Length of `enc` (the sender's ephemeral X25519 public key). */
export const HPKE_ENC_LENGTH = 32;
export const HPKE_PUBLIC_KEY_LENGTH = 32;
/** The default HPKE `info`: binds every message to this channel and its version. */
export const DEFAULT_HPKE_INFO = "hpke-channel/v1";
/** The exporter context of the response key (RFC 9458 uses "message/bhttp response" for its own format). */
export const RESPONSE_EXPORT_LABEL = "hpke-channel/v1 response";

const AEAD_KEY_LENGTH = 16;
const AEAD_NONCE_LENGTH = 12;
const RESPONSE_NONCE_LENGTH = Math.max(AEAD_KEY_LENGTH, AEAD_NONCE_LENGTH);

const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
/** A copy backed by a plain ArrayBuffer (what WebCrypto accepts). */
const own = (bytes: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> => new Uint8Array(bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes);

export type HpkeKeyPair = {
  /** The 32-byte X25519 public key: what goes in REPORTDATA and on `EnclaveRegistry`. */
  publicKey: Uint8Array;
  /** Stays in memory (in the enclave). */
  privateKey: HpkePrivateKey;
};

export type HpkeOptions = {
  /** Default: `DEFAULT_HPKE_INFO`. */
  info?: Uint8Array | string;
  /** Additional authenticated data (not encrypted, but checked). */
  aad?: Uint8Array;
};

const infoBytes = (options: HpkeOptions): Uint8Array<ArrayBuffer> =>
  typeof options.info === "string" ? utf8(options.info) : options.info ? own(options.info) : utf8(DEFAULT_HPKE_INFO);

async function toKeyPair(pair: KemKeyPair): Promise<HpkeKeyPair> {
  return { publicKey: own(await suite.kem.serializePublicKey(pair.publicKey)), privateKey: pair.privateKey };
}

/** A new key pair, drawn at random in memory. */
export async function generateHpkeKeyPair(): Promise<HpkeKeyPair> {
  return toKeyPair(await suite.kem.generateKeyPair());
}

/** RFC 9180 `DeriveKeyPair(ikm)`: a deterministic key pair (test vectors; never for a machine key). */
export async function deriveHpkeKeyPair(ikm: Uint8Array): Promise<HpkeKeyPair> {
  return toKeyPair(await suite.kem.deriveKeyPair(own(ikm)));
}

/** The 32-byte public key from `0x` + 64 hex digits (as stored on chain). */
export function parseHpkePublicKey(hex: string): Uint8Array {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new HpkeError("an HPKE public key is 32 bytes (0x + 64 hex digits)");
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = Number.parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16);
  return bytes;
}

async function importPublicKey(publicKey: Uint8Array): Promise<KemKeyPair["publicKey"]> {
  if (publicKey.length !== HPKE_PUBLIC_KEY_LENGTH) throw new HpkeError("an HPKE public key is 32 bytes");
  try {
    return await suite.kem.deserializePublicKey(own(publicKey));
  } catch {
    throw new HpkeError("not a valid X25519 public key");
  }
}

/** Encrypts one message to the recipient's public key. */
export async function hpkeSeal(
  recipientPublicKey: Uint8Array,
  plaintext: Uint8Array,
  options: HpkeOptions = {},
): Promise<{ enc: Uint8Array; ciphertext: Uint8Array }> {
  const sender = await suite.createSenderContext({ recipientPublicKey: await importPublicKey(recipientPublicKey), info: infoBytes(options) });
  const ciphertext = await sender.seal(own(plaintext), options.aad ? own(options.aad) : undefined);
  return { enc: own(sender.enc), ciphertext: own(ciphertext) };
}

/** Decrypts one message; throws `HpkeError` if the key is wrong or the message was altered. */
export async function hpkeOpen(
  recipient: HpkeKeyPair,
  sealed: { enc: Uint8Array; ciphertext: Uint8Array },
  options: HpkeOptions = {},
): Promise<Uint8Array> {
  try {
    const context = await suite.createRecipientContext({ recipientKey: recipient.privateKey, enc: own(sealed.enc), info: infoBytes(options) });
    return own(await context.open(own(sealed.ciphertext), options.aad ? own(options.aad) : undefined));
  } catch {
    throw new HpkeError("cannot open: wrong key, wrong info or aad, or altered message");
  }
}

async function hkdf(secret: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, label: string, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: utf8(label) }, key, length * 8));
}

/** RFC 9458 § 4.4: the response key and nonce from the exported secret, `enc` and the response nonce. */
async function responseCipher(secret: Uint8Array<ArrayBuffer>, enc: Uint8Array, responseNonce: Uint8Array) {
  const salt = new Uint8Array(enc.length + responseNonce.length);
  salt.set(enc, 0);
  salt.set(responseNonce, enc.length);
  const keyBytes = await hkdf(secret, salt, "key", AEAD_KEY_LENGTH);
  const iv = await hkdf(secret, salt, "nonce", AEAD_NONCE_LENGTH);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, iv };
}

export type SealedRequest = {
  /** `enc ‖ ciphertext`: what the bridge sends. */
  message: Uint8Array;
  /** Decrypts the machine's response to this request. */
  openResponse(response: Uint8Array): Promise<Uint8Array>;
};

/** The bridge side: encrypts a request to the machine's admitted key, and keeps what is needed to read the response. */
export async function sealRequest(recipientPublicKey: Uint8Array, plaintext: Uint8Array, options: HpkeOptions = {}): Promise<SealedRequest> {
  return (await createRequestSealer(recipientPublicKey, options)).seal(plaintext);
}

/**
 * One request whose HPKE context exists before its plaintext: its `enc` (the first 32 bytes of the
 * sealed message) is known first, so a payer can sign a proof that names it and seal that proof
 * inside the same message (the gateway's credit proof v2, docs/contracts/enclave-api.md). `seal`
 * works once (the machine opens the context's first message only); `sealRequest` is this in one step.
 */
export type RequestSealer = {
  /** The sender's ephemeral X25519 public key: the first `HPKE_ENC_LENGTH` bytes of the sealed message. */
  readonly enc: Uint8Array;
  /** Seals the request with this context (once: a second call throws `HpkeError`). */
  seal(plaintext: Uint8Array): Promise<SealedRequest>;
};

/** The HPKE sender context of one request to the machine's admitted key (`info` and `aad` as for `sealRequest`). */
export async function createRequestSealer(recipientPublicKey: Uint8Array, options: HpkeOptions = {}): Promise<RequestSealer> {
  const sender = await suite.createSenderContext({ recipientPublicKey: await importPublicKey(recipientPublicKey), info: infoBytes(options) });
  const enc = own(sender.enc);
  const aad = options.aad ? own(options.aad) : undefined;
  let used = false;
  return {
    enc: enc.slice(),
    async seal(plaintext) {
      if (used) throw new HpkeError("this request's HPKE context has sealed its request already");
      used = true;
      const ciphertext = own(await sender.seal(own(plaintext), aad));
      const secret = own(await sender.export(utf8(RESPONSE_EXPORT_LABEL), RESPONSE_NONCE_LENGTH));
      const message = new Uint8Array(enc.length + ciphertext.length);
      message.set(enc, 0);
      message.set(ciphertext, enc.length);
      return {
        message,
        async openResponse(response) {
          if (response.length < RESPONSE_NONCE_LENGTH + 16) throw new HpkeError("response too short");
          const { key, iv } = await responseCipher(secret, enc, response.subarray(0, RESPONSE_NONCE_LENGTH));
          try {
            return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, own(response.subarray(RESPONSE_NONCE_LENGTH))));
          } catch {
            throw new HpkeError("cannot open the response: altered, or not for this request");
          }
        },
      };
    },
  };
}

export type OpenedRequest = {
  plaintext: Uint8Array;
  /** Encrypts the response so that only the sender of this request can read it. */
  sealResponse(response: Uint8Array): Promise<Uint8Array>;
};

/** The machine side: decrypts a request with its in-memory key, and gets the way to answer it. */
export async function openRequest(recipient: HpkeKeyPair, message: Uint8Array, options: HpkeOptions & { randomBytes?: (n: number) => Uint8Array } = {}): Promise<OpenedRequest> {
  if (message.length < HPKE_ENC_LENGTH + 16) throw new HpkeError("request too short");
  const enc = own(message.subarray(0, HPKE_ENC_LENGTH));
  let context: Awaited<ReturnType<typeof suite.createRecipientContext>>;
  let plaintext: Uint8Array;
  try {
    context = await suite.createRecipientContext({ recipientKey: recipient.privateKey, enc, info: infoBytes(options) });
    plaintext = own(await context.open(own(message.subarray(HPKE_ENC_LENGTH)), options.aad ? own(options.aad) : undefined));
  } catch {
    throw new HpkeError("cannot open the request: wrong key, wrong info or aad, or altered message");
  }
  const secret = own(await context.export(utf8(RESPONSE_EXPORT_LABEL), RESPONSE_NONCE_LENGTH));
  const randomBytes = options.randomBytes ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  return {
    plaintext,
    async sealResponse(response) {
      const responseNonce = own(randomBytes(RESPONSE_NONCE_LENGTH));
      if (responseNonce.length !== RESPONSE_NONCE_LENGTH) throw new HpkeError("bad response nonce");
      const { key, iv } = await responseCipher(secret, enc, responseNonce);
      const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, own(response)));
      const out = new Uint8Array(RESPONSE_NONCE_LENGTH + ciphertext.length);
      out.set(responseNonce, 0);
      out.set(ciphertext, RESPONSE_NONCE_LENGTH);
      return out;
    },
  };
}
