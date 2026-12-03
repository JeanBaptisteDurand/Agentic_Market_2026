/**
 * The EIP-712 domain of every structure our machines sign (receipts, birth certificates).
 *
 * Domain: `{ name: <product name>, version: "1", chainId: 296 }`, no `verifyingContract`,
 * so a signed receipt does not depend on the address of `ReceiptVotes` (spec S2 § 1).
 * The contracts that check these signatures (`ReceiptVotes`, `AgentVault`) must use the
 * same name: when the product name changes (`BRAND.name`), they change with it.
 */
import { recoverAddress, type Hex } from "viem";
import { BRAND, HEDERA_TESTNET_CHAIN_ID } from "./brand.ts";

export const EIP712_DOMAIN = {
  name: BRAND.name,
  version: "1",
  chainId: HEDERA_TESTNET_CHAIN_ID,
} as const;

/** The domain type string, as hashed into the domain separator. */
export const EIP712_DOMAIN_TYPE = "EIP712Domain(string name,string version,uint256 chainId)";

/** Anything that can sign a 32-byte digest: a viem `LocalAccount` (`privateKeyToAccount`) fits. */
export type DigestSigner = {
  address: string;
  sign: (args: { hash: Hex }) => Promise<Hex>;
};

/** Half the order of secp256k1: a signature with a larger `s` is malleable and refused (as OpenZeppelin's ECDSA does). */
const SECP256K1_HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

export type RecoverResult = { ok: true; signer: `0x${string}` } | { ok: false; reason: string };

/**
 * Recovers the signer of a digest from a 65-byte signature (r, s, v), refusing what
 * `ecrecover` behind OpenZeppelin's ECDSA would refuse: `v` other than 27 or 28, a high `s`.
 * The address is returned in lowercase.
 */
export async function recoverDigestSigner(digest: Hex, signature: string): Promise<RecoverResult> {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return { ok: false, reason: "the signature is not 65 bytes" };
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  const v = Number.parseInt(signature.slice(130, 132), 16);
  if (v !== 27 && v !== 28) return { ok: false, reason: "the signature's v must be 27 or 28" };
  if (s === 0n || s > SECP256K1_HALF_N) return { ok: false, reason: "the signature's s is zero or too high (malleable)" };
  try {
    const signer = await recoverAddress({ hash: digest, signature: signature as Hex });
    return { ok: true, signer: signer.toLowerCase() as `0x${string}` };
  } catch {
    return { ok: false, reason: "the signature does not recover a public key" };
  }
}
