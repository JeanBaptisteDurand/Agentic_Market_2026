/**
 * An agent's key: secp256k1, drawn at random in memory when the agent is born (spec S6 § 1).
 * Its EVM address is the agent's Hedera account (a hollow account until its first transaction).
 * The private key is never returned, logged or written: it lives in the viem account's closure.
 * A restarted VM loses it, on purpose: the vault bounds the loss and the owner launches again.
 */
import { bytesToHex, hexToBytes, keccak256, type Hex, type LocalAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { lower, type Address } from "../chain/evm.ts";

export type AgentKey = {
  address: Address;
  /** Compressed public key (33 bytes): the Hedera account's ECDSA key. */
  publicKeyCompressed: Hex;
  /** Signs a 32-byte digest: 65 bytes (r ‖ s ‖ v), low s. */
  sign(args: { hash: Hex }): Promise<Hex>;
  /**
   * Signs a Hedera transaction body: ECDSA over keccak256 of the bytes, 64 bytes (r ‖ s),
   * as the Hedera SDK's `setOperatorWith` and `signWith` expect.
   */
  signHederaBytes(message: Uint8Array): Promise<Uint8Array>;
  /** The viem account, to sign EVM transactions. */
  account: LocalAccount;
};

export function compressPublicKey(uncompressed: Hex): Hex {
  const bytes = hexToBytes(uncompressed);
  if (bytes.length !== 65 || bytes[0] !== 4) throw new Error("expected an uncompressed secp256k1 public key");
  const out = new Uint8Array(33);
  out[0] = (bytes[64]! & 1) === 0 ? 2 : 3;
  out.set(bytes.subarray(1, 33), 1);
  return bytesToHex(out);
}

/** Wraps a viem account (tests pass a deterministic one; the host draws a new one). */
export function agentKeyFromAccount(account: LocalAccount): AgentKey {
  return {
    address: lower(account.address),
    publicKeyCompressed: compressPublicKey(account.publicKey),
    sign: (args) => account.sign!(args),
    async signHederaBytes(message) {
      const signature = await account.sign!({ hash: keccak256(message) });
      return hexToBytes(signature).slice(0, 64);
    },
    account,
  };
}

/** A new agent key, drawn at random in memory. */
export function createAgentKey(): AgentKey {
  return agentKeyFromAccount(privateKeyToAccount(generatePrivateKey()));
}
