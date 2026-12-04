/**
 * Verifying a sealed machine before sending it anything (invariant I1; spec S3 § 2,
 * ARCHITECTURE F2 and F4), and the gateway's GPU check (`/model-attestation`).
 *
 * 1. The machine's key: the configured one, or the one the machine claims on
 *    `GET /attestation` (a GET with no content; nothing of the person's is sent).
 * 2. `EnclaveRegistry.isAdmitted(key, role)` on Hedera: **no → refused, no content sent.**
 * 3. The HPKE key comes **from the chain** (`admissionOf`), never from the machine.
 * 4. The ERC-8004 identity it claims is only used for the I16 payTo check, which verifies it.
 */
import { AddressSchema, canonicalJson, parseHpkePublicKey, recoverDigestSigner } from "@am/sdk";
import { hashMessage, keccak256, toBytes, type Hex } from "viem";
import { z } from "zod";
import { NotDeployedError, assertTestnet, type ChainReads } from "./chain.ts";

export type MachineRefusalCode =
  | "not-configured"
  | "not-deployed"
  | "not-testnet"
  | "unreachable"
  | "bad-attestation"
  | "wrong-role"
  | "wrong-key"
  | "not-admitted"
  | "no-hpke-key"
  | "gpu-unverified";

export class MachineRefusedError extends Error {
  override name = "MachineRefusedError";
  readonly code: MachineRefusalCode;
  constructor(code: MachineRefusalCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** `GET /attestation` (COMMON.md): only the fields the workstation uses are read. */
export const AttestationSchema = z.object({
  v: z.literal(1),
  role: z.string().min(1).max(64),
  address: AddressSchema,
  hpkePublicKey: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  erc8004: z.object({ agentId: z.union([z.string().regex(/^(0|[1-9]\d{0,77})$/), z.number().int().min(0), z.null()]) }).optional(),
  version: z.string().max(80).optional(),
});

/** `GET /model-attestation` (gateway only), signed by the admitted key over the canonical JSON of the other fields. */
export const ModelAttestationSchema = z.strictObject({
  v: z.literal(1),
  provider: z.string().min(1).max(40),
  model: z.string().min(1).max(120),
  verifiedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  reportHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  verifier: z.string().min(1).max(80),
  ok: z.boolean(),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});
export type ModelAttestation = z.infer<typeof ModelAttestationSchema>;

export type VerifiedMachine = {
  role: string;
  /** The admitted machine key (lowercase EVM address): signs receipts, receives payments. */
  address: `0x${string}`;
  /** From `EnclaveRegistry.admissionOf`, never from the machine. */
  hpkePublicKey: Uint8Array;
  hpkeHex: `0x${string}`;
  /** The ERC-8004 identity the machine claims (checked by I16 before any payment). */
  agentId: string | null;
  /** Admission expiry, unix seconds. */
  expiresAt: number;
  verifiedAt: number;
};

const TIMEOUT_MS = 15_000;

async function getJson(fetchFn: typeof globalThis.fetch, url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchFn(url, { method: "GET", headers: { accept: "application/json" }, signal: controller.signal });
    if (!response.ok) throw new MachineRefusedError("unreachable", `${new URL(url).host} answered HTTP ${response.status} on ${new URL(url).pathname}`);
    return (await response.json()) as unknown;
  } catch (error) {
    if (error instanceof MachineRefusedError) throw error;
    throw new MachineRefusedError("unreachable", `${new URL(url).host} is unreachable (${controller.signal.aborted ? "timeout" : "network error"})`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The refusal of a machine that claims another role. The role it claims is never quoted: it is free
 * text from whoever answers at that URL, read before any check on Hedera, and this message reaches
 * the coding assistant through `skill_run` and `proofs` (red team goal 3, P2).
 */
const wrongRole = (expected: string): string => `the machine at that URL announces a role other than ${expected}: nothing was sent`;

/** The machine's claimed attestation (a GET without content). */
export async function readAttestation(fetchFn: typeof globalThis.fetch, baseUrl: string): Promise<z.infer<typeof AttestationSchema>> {
  const parsed = AttestationSchema.safeParse(await getJson(fetchFn, `${baseUrl}/attestation`));
  if (!parsed.success) throw new MachineRefusedError("bad-attestation", `${new URL(baseUrl).host}/attestation is malformed: ${parsed.error.issues[0]?.message}`);
  return parsed.data;
}

function isPlaceholder(url: string): boolean {
  try {
    return new URL(url).hostname.endsWith(".invalid");
  } catch {
    return true;
  }
}

/**
 * I1: returns the machine only if its key is admitted now for `role` on Hedera, with the
 * HPKE key read on chain. Throws `MachineRefusedError` otherwise; at that point nothing but
 * (at most) a GET of `/attestation` was sent to the machine.
 */
export async function verifyMachine(options: {
  baseUrl: string;
  role: string;
  knownKey?: string | null;
  reads: ChainReads;
  fetch: typeof globalThis.fetch;
  now?: () => number;
}): Promise<VerifiedMachine> {
  const now = options.now ?? (() => Date.now());
  if (isPlaceholder(options.baseUrl)) throw new MachineRefusedError("not-configured", `no machine URL is set for ${options.role} (the domain is not chosen yet)`);
  try {
    await assertTestnet(options.reads);
  } catch (error) {
    if (error instanceof NotDeployedError) throw new MachineRefusedError("not-deployed", error.message);
    if (error instanceof Error && /not Hedera testnet/.test(error.message)) throw new MachineRefusedError("not-testnet", error.message);
    throw new MachineRefusedError("unreachable", "the Hedera JSON-RPC relays did not answer");
  }

  let address: `0x${string}`;
  let agentId: string | null = null;
  const known = options.knownKey ? (options.knownKey.toLowerCase() as `0x${string}`) : null;
  if (known === null) {
    const attestation = await readAttestation(options.fetch, options.baseUrl);
    if (attestation.role !== options.role) throw new MachineRefusedError("wrong-role", wrongRole(options.role));
    address = attestation.address.toLowerCase() as `0x${string}`;
    agentId = attestation.erc8004?.agentId === undefined || attestation.erc8004.agentId === null ? null : String(attestation.erc8004.agentId);
  } else {
    address = known;
  }

  let admitted: boolean;
  let admission: Awaited<ReturnType<ChainReads["admissionOf"]>>;
  try {
    admitted = await options.reads.isAdmitted(address, options.role);
    admission = admitted ? await options.reads.admissionOf(address, options.role) : null;
  } catch (error) {
    if (error instanceof NotDeployedError) throw new MachineRefusedError("not-deployed", error.message);
    throw new MachineRefusedError("unreachable", "the admission could not be read on Hedera (relays unreachable)");
  }
  if (!admitted) throw new MachineRefusedError("not-admitted", `machine ${address} is not admitted now on Hedera for ${options.role}: nothing was sent`);
  if (admission === null) throw new MachineRefusedError("no-hpke-key", `machine ${address} has no HPKE key on Hedera`);
  if (admission.expiresAt * 1000 <= now()) throw new MachineRefusedError("not-admitted", `the admission of ${address} has expired: nothing was sent`);

  if (known !== null) {
    // The key is admitted: now read what the machine claims, to get its ERC-8004 identity.
    const attestation = await readAttestation(options.fetch, options.baseUrl);
    if (attestation.address.toLowerCase() !== known) throw new MachineRefusedError("wrong-key", `the machine at ${new URL(options.baseUrl).host} is not the configured key ${known}`);
    if (attestation.role !== options.role) throw new MachineRefusedError("wrong-role", wrongRole(options.role));
    agentId = attestation.erc8004?.agentId === undefined || attestation.erc8004.agentId === null ? null : String(attestation.erc8004.agentId);
  }

  return {
    role: options.role,
    address,
    hpkePublicKey: parseHpkePublicKey(admission.hpkeKey),
    hpkeHex: admission.hpkeKey,
    agentId,
    expiresAt: admission.expiresAt,
    verifiedAt: now(),
  };
}

export type ModelCheck =
  | { ok: true; provider: string; model: string; expiresAt: string; reportHash: string }
  | { ok: false; reason: string };

/**
 * The second link (the provider's GPU): `/model-attestation`, signed by the admitted key over
 * the canonical JSON of every field but `signature`. Accepted as an EIP-191 message signature
 * or as a signature of the keccak256 of those bytes (both bind the same fields; see the journal).
 */
export async function verifyModelAttestation(raw: unknown, admittedKey: string, now: number): Promise<ModelCheck> {
  const parsed = ModelAttestationSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: `malformed model attestation: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}` };
  const { signature, ...fields } = parsed.data;
  const text = canonicalJson(fields);
  const digests: Hex[] = [hashMessage(text), keccak256(toBytes(text))];
  let signed = false;
  for (const digest of digests) {
    const recovered = await recoverDigestSigner(digest, signature.toLowerCase());
    if (recovered.ok && recovered.signer === admittedKey.toLowerCase()) {
      signed = true;
      break;
    }
  }
  if (!signed) return { ok: false, reason: "the model attestation is not signed by the admitted gateway key" };
  if (!fields.ok) return { ok: false, reason: `the gateway reports the provider's GPU as not verified (${fields.provider})` };
  if (Date.parse(fields.expiresAt) <= now) return { ok: false, reason: "the model attestation has expired" };
  return { ok: true, provider: fields.provider, model: fields.model, expiresAt: fields.expiresAt, reportHash: fields.reportHash.toLowerCase() };
}

/** Reads and checks the gateway's `/model-attestation`. */
export async function checkModelAttestation(fetchFn: typeof globalThis.fetch, baseUrl: string, machine: VerifiedMachine, now: number): Promise<ModelCheck> {
  let raw: unknown;
  try {
    raw = await getJson(fetchFn, `${baseUrl}/model-attestation`);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "model attestation unreachable" };
  }
  return verifyModelAttestation(raw, machine.address, now);
}
