/**
 * The machine's keys, born at random in memory at boot (spec S2 § 1, ARCHITECTURE F1 step 2):
 * - a secp256k1 key: it signs receipts and documents, and it is the machine's Hedera account
 *   (its EVM address is the alias the operator funds with 25 HBAR);
 * - an X25519 key for HPKE: the bridge seals requests to it.
 *
 * Never from Phala's key service nor `getKey()` (lesson of the 5/11 incident), never written to
 * disk, never logged, never returned by a route. A restarted VM gets new keys, so a new identity.
 *
 * The private bytes live in this module's closure. They leave it in one place only,
 * `privateKeyBytesForHederaSdk()`, which the Hedera client calls once to build its signer.
 */
import { generateHpkeKeyPair, type HpkeKeyPair } from "@am/sdk";
import { bytesToHex, hexToBytes, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

export type MachineKeys = {
  /** The secp256k1 key's EVM address, lowercase: the machine's account alias and receipt signer. */
  readonly address: `0x${string}`;
  /** The uncompressed secp256k1 public key (0x04 ‖ x ‖ y). */
  readonly publicKey: Hex;
  /** A viem account: signs digests, EIP-191 messages and EVM transactions. Holds no readable key. */
  readonly account: PrivateKeyAccount;
  /** The HPKE key pair; its private half is a WebCrypto key that never leaves memory. */
  readonly hpke: HpkeKeyPair;
  /** The 32-byte X25519 public key, `0x` + 64 hex digits: what goes in REPORTDATA and on `EnclaveRegistry`. */
  readonly hpkePublicKey: Hex;
  /**
   * The 32 raw bytes of the secp256k1 key, for the Hedera SDK signer only (a copy). Never log,
   * store, send or serialize them.
   */
  privateKeyBytesForHederaSdk(): Uint8Array;
};

export type KeyOptions = {
  /**
   * Tests only: a fixed secp256k1 key and a fixed HPKE pair, so vectors can be pinned.
   * A machine never passes this.
   */
  fixed?: { secp256k1: Hex; hpke: HpkeKeyPair };
};

const REDACTED = "[machine keys: private parts redacted]";

/** Draws the two keys at random, in memory. */
export async function createMachineKeys(options: KeyOptions = {}): Promise<MachineKeys> {
  const secret: Hex = options.fixed?.secp256k1 ?? generatePrivateKey();
  const account = privateKeyToAccount(secret);
  const hpke = options.fixed?.hpke ?? (await generateHpkeKeyPair());
  const address = account.address.toLowerCase() as `0x${string}`;
  const hpkePublicKey = bytesToHex(hpke.publicKey);
  const keys: MachineKeys = {
    address,
    publicKey: account.publicKey,
    account,
    hpke,
    hpkePublicKey,
    privateKeyBytesForHederaSdk: () => hexToBytes(secret),
  };
  // Serializing or printing the object never shows a private part.
  Object.defineProperty(keys, "toJSON", { value: () => ({ address, hpkePublicKey }), enumerable: false });
  Object.defineProperty(keys, Symbol.for("nodejs.util.inspect.custom"), { value: () => REDACTED, enumerable: false });
  return Object.freeze(keys);
}
