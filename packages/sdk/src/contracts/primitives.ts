/**
 * The small zod schemas every data contract is built from.
 *
 * Conventions (docs/contracts/README.md):
 * - amounts: base-unit integer strings (`"150000"` = 0.15 USDC), never JSON numbers;
 * - in a structure that is hashed or signed: times are unix seconds (integers) and EVM
 *   addresses are lowercase; elsewhere: times are ISO 8601 UTC strings (`...Z`);
 * - transaction ids: the dash form `0.0.x-seconds-nanos`;
 * - links: HashScan testnet links without `@`.
 */
import { isAddress } from "viem";
import { z } from "zod";
import { isBaseUnits } from "../amounts.ts";
import { isHashscanUrl } from "../hashscan.ts";
import { isConsensusTimestamp, isDashTransactionId, isEntityId } from "../ids.ts";

/** A Hedera entity id `shard.realm.num` (`0.0.429274`), no checksum. */
export const EntityIdSchema = z.string().refine(isEntityId, "expected a Hedera entity id like 0.0.1234");

/** An EVM address: 0x + 40 hex digits; a mixed-case address must carry a valid EIP-55 checksum. */
export const AddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "expected an EVM address (0x + 40 hex digits)")
  .refine((v) => isAddress(v, { strict: true }), "bad EIP-55 checksum (write the address in lowercase or with a valid checksum)");

/** An EVM address in lowercase: the form used inside hashed or signed JSON. */
export const LowercaseAddressSchema = z
  .string()
  .regex(/^0x[0-9a-f]{40}$/, "expected a lowercase EVM address (0x + 40 lowercase hex digits)");

/** 32 bytes as 0x + 64 lowercase hex digits (a hash, a nonce). */
export const Bytes32Schema = z.string().regex(/^0x[0-9a-f]{64}$/, "expected 0x + 64 lowercase hex digits");

/** Bytes as 0x + an even number of lowercase hex digits. */
export const HexBytesSchema = z.string().regex(/^0x(?:[0-9a-f]{2})*$/, "expected 0x + lowercase hex bytes");

/** A secp256k1 signature: 65 bytes (r, s, v) as 0x + 130 lowercase hex digits. */
export const SignatureSchema = z.string().regex(/^0x[0-9a-f]{130}$/, "expected a 65-byte signature (0x + 130 lowercase hex digits)");

/** A non-negative integer amount in base units, as a string without leading zeros. */
export const BaseUnitsSchema = z.string().refine(isBaseUnits, "expected base units as an integer string (no sign, no decimals, no leading zeros)");

/** A decimal amount typed by a person or a model (`"2"`, `"0.50"`), at most `decimals` fraction digits. */
export function decimalAmountSchema(decimals: number) {
  return z
    .string()
    .regex(new RegExp(`^\\d+(?:\\.\\d{1,${decimals}})?$`), `expected a decimal amount with at most ${decimals} decimals`);
}

/** A Circle or SaucerSwap USDC amount typed in tool inputs (6 decimals). */
export const UsdcDecimalSchema = decimalAmountSchema(6);
/** An HBAR amount typed in tool inputs (8 decimals). */
export const HbarDecimalSchema = decimalAmountSchema(8);

/** An ISO 8601 UTC date-time ending in `Z` (display APIs). */
export const IsoDateTimeSchema = z.iso.datetime();

/** Unix time in whole seconds (hashed or signed structures). */
export const UnixSecondsSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** A transaction id in the dash form `0.0.x-seconds-nanos` (9 digits of nanos). */
export const TransactionIdSchema = z
  .string()
  .refine(isDashTransactionId, "expected a transaction id in the dash form 0.0.x-seconds-nanos");

/** A consensus timestamp `seconds.nanos` (9 digits of nanos). */
export const ConsensusTimestampSchema = z.string().refine(isConsensusTimestamp, "expected seconds.nanos (9 digits)");

/** A HashScan testnet link of one of the five allowed forms, without `@`. */
export const HashscanUrlSchema = z.string().refine(isHashscanUrl, "expected a https://hashscan.io/testnet/... link without @");

/** An https URL (pages of our site, ERC-8004 services). */
export const HttpsUrlSchema = z.url({ protocol: /^https$/ });

/**
 * Special-use and private names (RFC 6761, RFC 6762, RFC 8375, ICANN `.internal`): a resolver may
 * send them to loopback or to a local network, so no outside buyer can reach them.
 */
const SPECIAL_USE_HOST = /(?:^|\.)(?:localhost|local|internal|invalid|test|example|home\.arpa)$/;

/**
 * A machine's public URL as it publishes it (its `PUBLIC_URL`: the machine-proof message, its
 * ERC-8004 `agentURI`): https, a public DNS host name (no IP literal, no special-use name such as
 * `localhost`, `.local`, `.internal`, `.test`, `.example`, `.invalid`, `.home.arpa`), no user or
 * password, no query, no fragment, no `@` anywhere, no trailing slash, 200 characters at most.
 * Readers show it and build its routes from it (`<url>/v1/snapshot`); the indexer never fetches it.
 */
export function publicMachineUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 200 || value.includes("@") || /\s/.test(value)) return null;
  // The text itself, before any normalizing: plain path segments only (no `%`, no `.` or `..` segment).
  if (!/^https:\/\/[A-Za-z0-9.:-]+(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(value) || /\/\.{1,2}(?:\/|$)/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  if (value.includes("?") || value.includes("#")) return null;
  const host = url.hostname;
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return null;
  if (SPECIAL_USE_HOST.test(host)) return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (!/^(?:\/[A-Za-z0-9._~-]+)*$/.test(path)) return null;
  return `https://${url.host}${path}`;
}

/** A machine's public URL, in the form `publicMachineUrl` returns (the exact text, already normalized). */
export const PublicMachineUrlSchema = z.string().refine((v) => publicMachineUrl(v) === v, "expected an https URL with a host name, no user, query, fragment, @ or trailing slash");

/** A price in USD as the fleet host formats it (`0.05036552`): a decimal string, no sign. */
export const UsdPriceSchema = z.string().regex(/^\d{1,12}(?:\.\d{1,18})?$/, "expected a decimal USD price like 0.05036552");

/** The short name of an agent, unique per owner (`dca-1`). */
export const AgentNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, "expected a short lowercase name like dca-1");

/** An agent template id (`smart-dca-plus`). */
export const TemplateIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, "expected a template id like smart-dca-plus");

/** A skill id (`video-cut`): lowercase words joined by `-`. */
export const SkillIdSchema = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "expected a skill id like video-cut").max(40);

/** A semantic version `major.minor.patch` (no pre-release tag). */
export const SemverSchema = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, "expected a version like 1.0.0");

/** An AI model id as the gateway names it (`deepseek/deepseek-v4.1-flash-1017`). */
export const AiModelIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,79}$/, "expected a model id like deepseek/deepseek-v4.1-flash-1017");

/** The machine roles of `EnclaveRegistry` (spec S1 § 1; `data-seller`: spec S6 § 2 ter, its own machine). */
export const MachineRoleSchema = z.union([
  z.literal("inference"),
  z.literal("fleet-host"),
  z.literal("verifier"),
  z.literal("data-seller"),
  z.string().regex(/^skill:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "expected skill:<skill id>").max(46),
]);
export type MachineRole = z.infer<typeof MachineRoleSchema>;

/** The roles a payer pays (`inference`, `data-seller` or `skill:<id>`): the roles of receipts and of the payTo check. */
export const PaidRoleSchema = z.union([
  z.literal("inference"),
  z.literal("data-seller"),
  z.string().regex(/^skill:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "expected skill:<skill id>").max(46),
]);
export type PaidRole = z.infer<typeof PaidRoleSchema>;

/** A reference to a Hedera transaction: its id and its HashScan link. */
export const TxRefSchema = z.object({
  txId: TransactionIdSchema,
  url: HashscanUrlSchema,
});
export type TxRef = z.infer<typeof TxRefSchema>;

/** A contract: its EVM address and its `0.0.x` id. */
export const ContractRefSchema = z.object({
  address: AddressSchema,
  contractId: EntityIdSchema,
});
export type ContractRef = z.infer<typeof ContractRefSchema>;
