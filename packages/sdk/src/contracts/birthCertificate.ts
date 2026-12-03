/**
 * The birth certificate of a night agent (ARCHITECTURE § 5.3, spec S6 § 1): signed by the
 * fleet host's admitted key, it ties the agent key to its owner, its template, its rules
 * and its vault. The vault checks it in `registerAgent` (I6): the signer must be admitted
 * for `fleet-host`, and the certificate must name this vault, its owner and its current
 * `policyOf()`. Signed as EIP-712 typed data (docs/contracts/receipts.md § birth certificate).
 *
 * Field names and order are those of `AgentVault.BirthCertificate` (contracts/src/AgentVault.sol).
 */
import { z } from "zod";
import { Bytes32Schema, LowercaseAddressSchema, SignatureSchema, UnixSecondsSchema } from "./primitives.ts";

export const BirthCertificateSchema = z.strictObject({
  /** The agent key's EVM address (its Hedera account was created from it). */
  agent: LowercaseAddressSchema,
  /** The owner's EVM address (the vault's owner). */
  owner: LowercaseAddressSchema,
  /** keccak256 of the template id (`templateHash("smart-dca-plus")`). */
  templateHash: Bytes32Schema,
  /** The rules hash: equals the vault's `policyOf()`. */
  rulesHash: Bytes32Schema,
  /** The vault this agent may spend through; it exists before the agent is born. */
  vault: LowercaseAddressSchema,
  /** When the agent was born (the host signed), unix seconds. */
  bornAt: UnixSecondsSchema,
});
export type BirthCertificate = z.infer<typeof BirthCertificateSchema>;

export const SignedBirthCertificateSchema = z.strictObject({
  certificate: BirthCertificateSchema,
  /** The fleet host's admitted key (lowercase EVM address). */
  host: LowercaseAddressSchema,
  signature: SignatureSchema,
});
export type SignedBirthCertificate = z.infer<typeof SignedBirthCertificateSchema>;
