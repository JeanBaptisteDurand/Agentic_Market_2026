// La partie chiffrée du chat, chargée seulement quand le visiteur pose sa première question (import dynamique :
// viem, zod et HPKE restent hors du paquet de la page). Mêmes formats que le pont local du CLI
// (packages/cli/src/sealed.ts, packages/cli/src/chain.ts) : HPKE de `@am/sdk` vers la clé admise lue sur Hedera,
// `info` par défaut du sdk, `aad` = `POST /sealed/v1` ; le reçu signé est vérifié contre l'adresse admise.
// Depuis le 6/12, une question ouvre son contexte HPKE avant son crédit (`prepareSeal`) : son `enc` part avec la demande
// de crédit, la preuve v2 du lanceur le nomme, et la question est scellée avec ce même contexte (un seul usage).
import "@/ai/zodJitless";
import {
  AI_SIZE_UNIT_BYTES,
  DEFAULT_HPKE_INFO,
  PUBLIC_RELAYS,
  SEALED_REQUEST_OVERHEAD_BYTES,
  aiSizeUnits,
  createJsonRpcClient,
  createRequestSealer,
  hashBody,
  parseHpkePublicKey,
  sealRequest,
  verifyReceipt,
  type SealedRequest,
} from "@am/sdk";
import { bytesToHex, decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";

export const SEALED_PATH = "/sealed/v1";
export const SEALED_AAD = new TextEncoder().encode(`POST ${SEALED_PATH}`);
export { SEALED_REQUEST_OVERHEAD_BYTES, aiSizeUnits };

/** Les deux lectures d'`EnclaveRegistry` (contracts/abi/EnclaveRegistry.json ; packages/cli/src/chain.ts). */
export const ENCLAVE_REGISTRY_ABI = parseAbi([
  "function isAdmitted(address key, string role) view returns (bool)",
  "struct Admission { bytes32 imageId; bytes32 hpkeKey; bytes32 quoteHash; uint64 admittedAt; uint64 expiresAt; uint64 hcsTopic; uint64 hcsSequence; uint8 route; }",
  "function admissionOf(address key, string role) view returns (Admission)",
]);

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export type Admission = { admitted: boolean; hpkeKey: `0x${string}` | null; expiresAt: number };

/** `isAdmitted` puis `admissionOf`, lus depuis ce navigateur par les relais publics de Hedera (Hashio, puis thirdweb). */
export async function readAdmission(registry: string, address: string, role: string, fetchFn?: FetchLike): Promise<Admission> {
  const rpc = createJsonRpcClient({ relays: PUBLIC_RELAYS, ...(fetchFn ? { fetch: fetchFn } : {}) });
  const call = async (functionName: "isAdmitted" | "admissionOf") => {
    const data = encodeFunctionData({ abi: ENCLAVE_REGISTRY_ABI, functionName, args: [address as Hex, role] });
    return rpc.ethCall({ to: registry, data });
  };
  const admitted = decodeFunctionResult({ abi: ENCLAVE_REGISTRY_ABI, functionName: "isAdmitted", data: await call("isAdmitted") });
  if (!admitted) return { admitted: false, hpkeKey: null, expiresAt: 0 };
  const a = decodeFunctionResult({ abi: ENCLAVE_REGISTRY_ABI, functionName: "admissionOf", data: await call("admissionOf") });
  const key = a.hpkeKey.toLowerCase() as `0x${string}`;
  return { admitted: true, hpkeKey: a.admittedAt === 0n || /^0x0{64}$/.test(key) ? null : key, expiresAt: Number(a.expiresAt) };
}

export type InnerRequest = { v: 1; method: "POST"; path: string; headers: Record<string, string>; body: unknown };
export type InnerResponse = { v: 1; status: number; headers: Record<string, string>; body: unknown; receipt: unknown };
export type SealedMessage = { sealed: SealedRequest; plaintext: Uint8Array };

/** Chiffre la demande intérieure vers la clé HPKE admise (32 octets, lue sur Hedera). */
export async function sealInner(hpkeKey: `0x${string}`, inner: InnerRequest): Promise<SealedMessage> {
  const plaintext = new TextEncoder().encode(JSON.stringify(inner));
  const sealed = await sealRequest(parseHpkePublicKey(hpkeKey), plaintext, { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
  return { sealed, plaintext };
}

/** Une question dont le contexte HPKE existe avant le crédit (la preuve v2 nomme son `enc`). */
export type QuestionSealer = {
  /** L'`enc` HPKE de la question à venir (`0x` et 64 chiffres hexadécimaux minuscules) : les 32 premiers octets du message scellé. */
  enc: `0x${string}`;
  /** Scelle la demande intérieure avec ce contexte (une seule fois), complétée par des espaces jusqu'à `units` unités de taille. */
  seal(inner: InnerRequest, units?: number): Promise<SealedMessage>;
};

/**
 * Ouvre le contexte HPKE d'une question vers la clé admise, avant de demander son crédit : le lanceur signe une preuve v2
 * sur cet `enc` et sur les unités de la question (docs/contracts/enclave-api.md), la passerelle la vérifie contre le
 * message qu'elle ouvre, et sa garde contre le rejeu ne sert qu'un message par `enc` : la preuve ne sert qu'une fois.
 */
export async function prepareSeal(hpkeKey: `0x${string}`): Promise<QuestionSealer> {
  const sealer = await createRequestSealer(parseHpkePublicKey(hpkeKey), { info: DEFAULT_HPKE_INFO, aad: SEALED_AAD });
  return {
    enc: bytesToHex(sealer.enc),
    async seal(inner, units) {
      const plaintext = padToUnits(new TextEncoder().encode(JSON.stringify(inner)), units);
      return { sealed: await sealer.seal(plaintext), plaintext };
    },
  };
}

/**
 * Complète une demande intérieure par des espaces après son JSON (permis par JSON : la passerelle lit la même demande, et
 * le `requestHash` du reçu porte sur ces octets-là) pour que sa taille scellée prenne `units` unités. La preuve v2 nomme
 * les unités que l'appel prend, et celles du crédit viennent d'une estimation un peu au-dessus de la vraie taille (le jeton
 * n'est connu qu'après le crédit) : à moins de 2 Kio sous la frontière d'une unité, la question est complétée jusqu'à elle.
 */
export function padToUnits(plaintext: Uint8Array, units: number | undefined): Uint8Array {
  if (units === undefined || !Number.isSafeInteger(units) || units <= 1) return plaintext;
  const least = (units - 1) * AI_SIZE_UNIT_BYTES + 1 - SEALED_REQUEST_OVERHEAD_BYTES;
  if (plaintext.length >= least) return plaintext;
  const out = new Uint8Array(least).fill(0x20);
  out.set(plaintext, 0);
  return out;
}

export class SealedAnswerError extends Error {
  override name = "SealedAnswerError";
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Ouvre la réponse scellée de la machine et lit la réponse intérieure. */
export async function openInner(message: SealedMessage, bytes: Uint8Array): Promise<InnerResponse> {
  let opened: Uint8Array;
  try {
    opened = await message.sealed.openResponse(bytes);
  } catch {
    throw new SealedAnswerError("the gateway's answer cannot be opened with this question's key");
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(opened));
  } catch {
    throw new SealedAnswerError("the gateway's answer is not JSON");
  }
  if (!isObj(json) || json.v !== 1 || typeof json.status !== "number" || !Number.isInteger(json.status) || json.status < 100 || json.status > 599) {
    throw new SealedAnswerError("the gateway's answer is malformed");
  }
  const headers: Record<string, string> = {};
  if (isObj(json.headers)) for (const [k, v] of Object.entries(json.headers)) if (typeof v === "string") headers[k] = v;
  return { v: 1, status: json.status, headers, body: json.body, receipt: json.receipt };
}

export type ReceiptCheck = { ok: true; receiptHash: `0x${string}`; amount: string; payment: string } | { ok: false; reason: string };

/**
 * Le reçu d'une réponse (docs/contracts/receipts.md, « What each lane checks » ; `checkReceipt` du CLI) : signé par la
 * clé admise pour `inference`, pour ce rôle, payé par notre compte de démo (le payeur du crédit), et pour ce qu'on a
 * envoyé (`requestHash` sur les octets de la demande intérieure, ou sur le JSON de son corps).
 */
export async function checkReceipt(raw: unknown, expected: { signer: string; payer: string | readonly string[]; sent: SealedMessage; sentBody: unknown }): Promise<ReceiptCheck> {
  const verified = await verifyReceipt(raw, { expectedSigner: expected.signer });
  if (!verified.ok) return { ok: false, reason: verified.reason };
  const r = verified.receipt;
  if (r.role !== "inference") return { ok: false, reason: `the receipt is for ${r.role}, not the AI gateway` };
  // le compte de démo, sous l'une de ses formes EVM (son alias, ou l'adresse longue en zéros de son 0.0.x)
  const payers = (typeof expected.payer === "string" ? [expected.payer] : expected.payer).map((p) => p.toLowerCase());
  if (!payers.includes(r.payer)) return { ok: false, reason: "the receipt names another payer than our demo account" };
  const candidates = new Set<string>([hashBody(expected.sent.plaintext), hashBody(JSON.stringify(expected.sentBody))]);
  if (!candidates.has(r.requestHash)) return { ok: false, reason: "the receipt is not for the question we sent" };
  return { ok: true, receiptHash: verified.receiptHash, amount: r.amount, payment: r.payment };
}
