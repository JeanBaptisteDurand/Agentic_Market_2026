/**
 * HOL's guarded HCS-10 registry, as `@hashgraphonline/standards-sdk` 0.1.192 calls it
 * (`HCS10Client.registerAgentWithGuardedRegistry`, default base URL `https://moonscape.tech`):
 *
 * 1. `POST <base>/api/request-register` `{ accountId }` with `X-Network: testnet`: the registry
 *    reads the account's HCS-11 profile (it needs `inboundTopicId` and `outboundTopicId`) and
 *    answers `{ transaction_id, transaction }`, the bytes of a transaction for the agent to sign;
 * 2. the agent signs and executes it;
 * 3. `POST <base>/api/request-confirm` `{ transaction_id }` until `{ status: "success" }`.
 *
 * The SDK signs those bytes blindly. We do not: `inspectRegistryTransaction` accepts only a
 * consensus message to one topic, in ONE chunk (one transaction id), paid by the listing account
 * itself in every body we sign, whose content is the HCS-10 `register` operation for that account,
 * with a capped network fee. A chunked message is refused: the hiero SDK lets each chunk carry its
 * own payer, and `execute` submits every chunk, so a second chunk could make the HOL base account
 * pay (the register message fits in one chunk). The topic's custom fee (HIP-991) is bounded too:
 * either the transaction carries a limit (`maxCustomFees`, HBAR only, at most
 * `MAX_REGISTRY_CUSTOM_FEE_HBAR`), or the topic's fees are read on the mirror node before signing
 * (`mirrorTopicCustomFees`) and must be HBAR only under the same cap. Anything else is refused
 * before any signature. The listing account holds a few HBAR only and no token, which bounds the
 * rest (a fee schedule changed between the read and the execution).
 */
import { Hbar, TopicMessageSubmitTransaction, Transaction } from "@hiero-ledger/sdk";
import { z } from "zod";
import { isEntityId, toDashTransactionId, type FetchLike } from "@am/sdk";
import { NetworkRefused, OpsError, setting, type Env } from "../env.ts";
import { isRegisterMessageFor } from "./formats.ts";

/** The registry `@hashgraphonline/standards-sdk` 0.1.192 names (`guardedRegistryBaseUrl`). */
export const DEFAULT_HOL_REGISTRY_URL = "https://moonscape.tech";

/** The largest network fee we let the registry's transaction carry. */
export const MAX_REGISTRY_TX_FEE_HBAR = 2;

/** The largest topic custom fee (HIP-991) we let the registry's message cost, in HBAR; never a token fee. */
export const MAX_REGISTRY_CUSTOM_FEE_HBAR = 1;

export function holRegistryUrl(env: Env): string {
  const raw = setting(env, "HOL_REGISTRY_URL") ?? DEFAULT_HOL_REGISTRY_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NetworkRefused("HOL_REGISTRY_URL is not a URL");
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") throw new NetworkRefused("HOL_REGISTRY_URL must be a plain https URL");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export type RegistryInspection =
  | {
      ok: true;
      topicId: string;
      message: string;
      maxFeeHbar: string;
      /** The transaction id (dash form), the only one: recorded before the transaction is executed. */
      txId: string;
      /** The HBAR cap on custom fees the transaction carries; null when it carries none (read the topic's fees then). */
      customFeeCapHbar: string | null;
    }
  | { ok: false; reason: string };

/** Checks the registry's transaction bytes before anything signs them (see the module comment). */
export function inspectRegistryTransaction(bytes: Uint8Array, listingAccount: string, maxFeeHbar = MAX_REGISTRY_TX_FEE_HBAR): RegistryInspection {
  let tx: Transaction;
  try {
    tx = Transaction.fromBytes(bytes);
  } catch {
    return { ok: false, reason: "the registry's transaction cannot be decoded" };
  }
  if (!(tx instanceof TopicMessageSubmitTransaction)) return { ok: false, reason: "the registry asked to sign a transaction that is not a topic message: refused" };
  // every body our key would sign (all chunks, all nodes): one transaction id, paid by the listing account
  let signed: Array<{ transactionId: { accountId: { toString(): string } | null; toString(): string } }>;
  try {
    signed = tx.signableNodeBodyBytesList;
  } catch {
    return { ok: false, reason: "the registry's transaction has a body without a transaction id: refused" };
  }
  if (signed.length === 0) return { ok: false, reason: "the registry's transaction has nothing to sign: refused" };
  const ids = new Set(signed.map((b) => b.transactionId.toString()));
  if (ids.size !== 1) return { ok: false, reason: `the registry's transaction has ${ids.size} chunks (transaction ids); a register message fits in one: refused` };
  const payers = new Set(signed.map((b) => b.transactionId.accountId?.toString() ?? "nobody"));
  const payer = tx.transactionId?.accountId?.toString() ?? null;
  if (payer !== listingAccount || payers.size !== 1 || !payers.has(listingAccount)) return { ok: false, reason: `the registry's transaction is paid by ${[...payers].join(", ")}, not by the listing account ${listingAccount}: refused` };
  const topicId = tx.topicId?.toString() ?? null;
  if (topicId === null) return { ok: false, reason: "the registry's transaction names no topic" };
  const raw = tx.getMessage();
  if (raw === null) return { ok: false, reason: "the registry's transaction carries no message" };
  const message = Buffer.from(raw).toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return { ok: false, reason: "the registry's message is not JSON: refused" };
  }
  if (!isRegisterMessageFor(parsed, listingAccount)) return { ok: false, reason: "the registry's message is not the HCS-10 register operation for this account: refused" };
  const fee = tx.maxTransactionFee;
  if (fee === null || fee.toTinybars().greaterThan(new Hbar(maxFeeHbar).toTinybars())) return { ok: false, reason: `the registry's transaction allows a network fee over ${maxFeeHbar} HBAR: refused` };
  // HIP-991: with no limit, the payer accepts the topic's custom fee, whatever it is (checked on the mirror node then)
  const limits = tx.getCustomFeeLimits() ?? [];
  let capTinybars = 0n;
  for (const limit of limits) {
    for (const f of limit.getFees() ?? []) {
      if (f.denominatingTokenId !== null) return { ok: false, reason: "the registry's transaction accepts a custom fee in a token: refused" };
      capTinybars += f.amount === null ? 0n : BigInt(f.amount.toString());
    }
  }
  if (limits.length > 0 && capTinybars > BigInt(new Hbar(MAX_REGISTRY_CUSTOM_FEE_HBAR).toTinybars().toString())) {
    return { ok: false, reason: `the registry's transaction accepts custom fees over ${MAX_REGISTRY_CUSTOM_FEE_HBAR} HBAR: refused` };
  }
  return {
    ok: true,
    topicId,
    message,
    maxFeeHbar: fee.toString(),
    txId: toDashTransactionId([...ids][0] as string),
    customFeeCapHbar: limits.length > 0 ? Hbar.fromTinybars(capTinybars.toString()).toString() : null,
  };
}

/** A topic's custom fees (HIP-991) as the mirror node shows them; null when they cannot be read. */
export type TopicFeeReader = (topicId: string) => Promise<{ hbarTinybars: bigint; tokenFees: number } | null>;

const TopicFeesSchema = z.object({
  custom_fees: z.object({
    fixed_fees: z.array(z.object({ amount: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]), denominating_token_id: z.string().nullable().optional() }).passthrough()).max(50),
  }).passthrough(),
}).passthrough();

/** `GET <mirror>/api/v1/topics/<id>` (read-only, public). Fails closed: anything unreadable is null. */
export function mirrorTopicCustomFees(mirrorBaseUrl: string, fetchFn: FetchLike = (u, i) => fetch(u, i)): TopicFeeReader {
  return async (topicId) => {
    if (!isEntityId(topicId)) return null;
    try {
      const response = await fetchFn(`${mirrorBaseUrl}/api/v1/topics/${topicId}`, { headers: { accept: "application/json" } });
      if (!response.ok) return null;
      const parsed = TopicFeesSchema.safeParse(await response.json());
      if (!parsed.success) return null;
      let hbarTinybars = 0n;
      let tokenFees = 0;
      for (const f of parsed.data.custom_fees.fixed_fees) {
        if (f.denominating_token_id) tokenFees++;
        else hbarTinybars += BigInt(f.amount);
      }
      return { hbarTinybars, tokenFees };
    } catch {
      return null;
    }
  };
}

/** Why the topic's custom fees refuse the registry's transaction (no limit in it), or null when they are acceptable. */
export function topicFeesRefusal(fees: { hbarTinybars: bigint; tokenFees: number } | null, topicId: string): string | null {
  if (fees === null) return `the custom fees of the registry topic ${topicId} cannot be read on the mirror node, and the transaction sets no limit: refused`;
  if (fees.tokenFees > 0) return `the registry topic ${topicId} charges a custom fee in a token: refused`;
  if (fees.hbarTinybars > BigInt(new Hbar(MAX_REGISTRY_CUSTOM_FEE_HBAR).toTinybars().toString())) return `the registry topic ${topicId} charges a custom fee over ${MAX_REGISTRY_CUSTOM_FEE_HBAR} HBAR: refused`;
  return null;
}

export type HolRegistry = {
  /** Asks the registry to register an account; the transaction to sign (base64), or null when it sends none. */
  request(accountId: string): Promise<{ transactionId: string; transaction: string | null }>;
  confirm(transactionId: string): Promise<"success" | "pending" | "failed">;
};

const RequestAnswerSchema = z.object({ transaction_id: z.string().min(1).max(120), transaction: z.string().max(20000).nullable().optional() }).passthrough();
const ConfirmAnswerSchema = z.object({ status: z.string() }).passthrough();

/** The registry over HTTP (testnet header always). Errors carry the registry's own words, cut short. */
export function httpHolRegistry(baseUrl: string, fetchFn: FetchLike = (u, i) => fetch(u, i)): HolRegistry {
  const post = async (path: string, body: unknown): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", "x-network": "testnet" }, body: JSON.stringify(body) });
    } catch {
      throw new OpsError(`the HOL registry did not answer on ${path}`);
    }
    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    if (!response.ok) {
      const said = (json as { error?: unknown } | null)?.error;
      throw new OpsError(`the HOL registry answered HTTP ${response.status} on ${path}${typeof said === "string" ? `: ${said.slice(0, 200)}` : ""}`);
    }
    return json;
  };
  return {
    async request(accountId) {
      const a = RequestAnswerSchema.parse(await post("/api/request-register", { accountId }));
      return { transactionId: a.transaction_id, transaction: a.transaction ?? null };
    },
    async confirm(transactionId) {
      const a = ConfirmAnswerSchema.parse(await post("/api/request-confirm", { transaction_id: transactionId }));
      return a.status === "success" ? "success" : a.status === "failed" ? "failed" : "pending";
    },
  };
}
