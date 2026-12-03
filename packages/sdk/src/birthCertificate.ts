/**
 * Birth certificates: build, hash (EIP-712), sign with the fleet host key, verify.
 * Same domain as receipts (src/eip712.ts). `AgentVault.registerAgent` recomputes the same
 * digest and checks the signer with `ecrecover` (I6).
 */
import { hashTypedData, keccak256, toBytes, type Hex } from "viem";
import {
  BIRTH_CERTIFICATE_VERSION,
  BirthCertificateSchema,
  SignedBirthCertificateSchema,
  type BirthCertificate,
  type SignedBirthCertificate,
} from "./contracts/birthCertificate.ts";
import { TemplateIdSchema } from "./contracts/primitives.ts";
import { EIP712_DOMAIN, recoverDigestSigner, type DigestSigner } from "./eip712.ts";

export const BIRTH_CERTIFICATE_TYPES = {
  BirthCertificate: [
    { name: "version", type: "uint16" },
    { name: "agent", type: "address" },
    { name: "owner", type: "address" },
    { name: "templateHash", type: "bytes32" },
    { name: "rulesHash", type: "bytes32" },
    { name: "vault", type: "address" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

export const BIRTH_CERTIFICATE_TYPE_STRING =
  "BirthCertificate(uint16 version,address agent,address owner,bytes32 templateHash,bytes32 rulesHash,address vault,uint64 issuedAt)";

/** keccak256 of the UTF-8 template id: the certificate's `templateHash`. */
export function templateHash(templateId: string): Hex {
  return keccak256(toBytes(TemplateIdSchema.parse(templateId)));
}

export function buildBirthCertificate(
  input: { agent: string; owner: string; templateId: string; rulesHash: string; vault: string; issuedAt?: number },
  options: { now?: () => number } = {},
): BirthCertificate {
  const now = options.now ?? (() => Date.now());
  return BirthCertificateSchema.parse({
    version: BIRTH_CERTIFICATE_VERSION,
    agent: input.agent.toLowerCase(),
    owner: input.owner.toLowerCase(),
    templateHash: templateHash(input.templateId),
    rulesHash: input.rulesHash.toLowerCase(),
    vault: input.vault.toLowerCase(),
    issuedAt: input.issuedAt ?? Math.floor(now() / 1000),
  });
}

/** The EIP-712 digest of a certificate: what the host signs. */
export function birthCertificateHash(certificate: BirthCertificate): Hex {
  const c = BirthCertificateSchema.parse(certificate);
  return hashTypedData({
    domain: EIP712_DOMAIN,
    types: BIRTH_CERTIFICATE_TYPES,
    primaryType: "BirthCertificate",
    message: {
      version: c.version,
      agent: c.agent as Hex,
      owner: c.owner as Hex,
      templateHash: c.templateHash as Hex,
      rulesHash: c.rulesHash as Hex,
      vault: c.vault as Hex,
      issuedAt: BigInt(c.issuedAt),
    },
  });
}

/** Signs with the fleet host's admitted key (a viem `LocalAccount` or any `DigestSigner`). */
export async function signBirthCertificate(certificate: BirthCertificate, host: DigestSigner): Promise<SignedBirthCertificate> {
  const signature = await host.sign({ hash: birthCertificateHash(certificate) });
  return SignedBirthCertificateSchema.parse({ certificate, host: host.address.toLowerCase(), signature: signature.toLowerCase() });
}

export type BirthCertificateVerification =
  | { ok: true; digest: Hex; host: `0x${string}`; certificate: BirthCertificate }
  | { ok: false; reason: string };

/**
 * Checks a certificate off chain, as the vault does on chain: the signature recovers the
 * stated host key; and, when given, the expected host (the admitted `fleet-host` key) and
 * the expected vault. Reading the host's admission is the caller's job.
 */
export async function verifyBirthCertificate(
  signed: unknown,
  options: { expectedHost?: string; expectedVault?: string; expectedRulesHash?: string } = {},
): Promise<BirthCertificateVerification> {
  const parsed = SignedBirthCertificateSchema.safeParse(signed);
  if (!parsed.success) return { ok: false, reason: `malformed certificate: ${parsed.error.issues[0]?.message ?? "invalid"}` };
  const { certificate, host, signature } = parsed.data;
  const digest = birthCertificateHash(certificate);
  const recovered = await recoverDigestSigner(digest, signature);
  if (!recovered.ok) return { ok: false, reason: recovered.reason };
  if (recovered.signer !== host) return { ok: false, reason: "the signature was not made by the stated host" };
  if (options.expectedHost !== undefined && options.expectedHost.toLowerCase() !== host) {
    return { ok: false, reason: "the certificate is not signed by the expected fleet host" };
  }
  if (options.expectedVault !== undefined && options.expectedVault.toLowerCase() !== certificate.vault) {
    return { ok: false, reason: "the certificate names another vault" };
  }
  if (options.expectedRulesHash !== undefined && options.expectedRulesHash.toLowerCase() !== certificate.rulesHash) {
    return { ok: false, reason: "the certificate names other rules" };
  }
  return { ok: true, digest, host, certificate };
}
