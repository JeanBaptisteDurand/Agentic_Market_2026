/**
 * Relayed orders signed by the owner (a launch from a browser wallet, docs/contracts/fleet-host-api.md,
 * "Relayed orders"). A browser wallet cannot create an HCS topic nor post to one, so our launch relay
 * (`services/demo-runner`, `/launch/*`) creates `orders-<agent>` with its own submit key and posts the
 * owner's orders on it. The relay must not be able to give an order of its own, so on such a topic
 * every order carries the owner's signature:
 *
 * - the message on the topic: the order (sdk `OrderMessageSchema`) plus one field, `ownerSig`
 *   `{ v: 1, nonce, expiresAt, signature }`, written as canonical JSON;
 * - signed bytes: the canonical JSON (sdk) of `{ domain: "fleet-order/v1", ordersTopic, nonce,
 *   expiresAt, order }`, `order` being the message without `ownerSig`, exactly as posted;
 * - the signature: EIP-191 (`personal_sign` of those bytes), 65 bytes; it must recover to the
 *   vault's owner (the address the birth certificate names);
 * - `nonce`: 16 to 32 random bytes, hex; a nonce already seen for this agent is ignored (a relay that
 *   posts the same order again does nothing);
 * - `expiresAt` (unix seconds): the order counts only if it reached consensus at or before it, and it
 *   may be at most `ORDER_AUTH_MAX_VALIDITY_SECONDS` after that consensus time.
 *
 * A launch says it uses such a topic with `ordersSigned: true` (inside the signed launch body, so the
 * relay cannot drop it); a launch signed with EIP-191 always does. On such a topic an order without a
 * valid `ownerSig` is ignored (logged, never applied). Today's path (a topic the owner created, whose
 * only submit key is the owner's key) is unchanged: there `ownerSig` is neither needed nor read.
 */
import { canonicalJsonBytes, OrderMessageSchema, type OrderMessage } from "@am/sdk";
import type { Hex } from "viem";
import { z } from "zod";
import { lower, type Address } from "../chain/evm.ts";
import { eip191Signer } from "./launchAuth.ts";

export const ORDER_AUTH_DOMAIN = "fleet-order/v1";
/** An owner-signed order is valid at most this long after it reaches consensus (the browser signs right before it posts). */
export const ORDER_AUTH_MAX_VALIDITY_SECONDS = 3600;

export const OwnerSigSchema = z.strictObject({
  v: z.literal(1),
  nonce: z.string().regex(/^0x[0-9a-f]{32,64}$/),
  expiresAt: z.number().int().positive(),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});
export type OwnerSig = z.infer<typeof OwnerSigSchema>;

/** The bytes the owner signs for one order (the same function in the relay and in the browser library). */
export function orderAuthMessage(ordersTopic: string, nonce: string, expiresAt: number, order: Record<string, unknown>): Uint8Array {
  return canonicalJsonBytes({ domain: ORDER_AUTH_DOMAIN, ordersTopic, nonce, expiresAt, order });
}

export type RelayedOrderCheck =
  | { ok: true; order: OrderMessage; nonce: string }
  | { ok: false; reason: "not-json" | "unsigned" | "bad-order" | "expired" | "bad-signature" | "replayed" };

/** `seconds.nanos` → whole seconds (rounded down); NaN when malformed. */
function consensusSeconds(timestamp: string): number {
  return /^\d+\.\d{1,9}$/.test(timestamp) || /^\d+$/.test(timestamp) ? Number(timestamp.split(".")[0]) : Number.NaN;
}

/**
 * Checks one message of an owner-signed orders topic. `owner`: the vault's owner (the certificate's
 * `owner`); `seen`: the nonces already applied for this agent (a valid one is added by the caller).
 */
export async function checkRelayedOrder(
  bytes: Uint8Array,
  input: { ordersTopic: string; owner: Address; consensusTimestamp: string; seen: ReadonlySet<string> },
): Promise<RelayedOrderCheck> {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { ok: false, reason: "not-json" };
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return { ok: false, reason: "not-json" };
  const { ownerSig: rawSig, ...order } = json as Record<string, unknown>;
  const sig = OwnerSigSchema.safeParse(rawSig);
  if (!sig.success) return { ok: false, reason: "unsigned" };
  const parsed = OrderMessageSchema.safeParse(order);
  if (!parsed.success) return { ok: false, reason: "bad-order" };
  const at = consensusSeconds(input.consensusTimestamp);
  if (!Number.isFinite(at) || sig.data.expiresAt < at || sig.data.expiresAt > at + ORDER_AUTH_MAX_VALIDITY_SECONDS) return { ok: false, reason: "expired" };
  if (input.seen.has(sig.data.nonce)) return { ok: false, reason: "replayed" };
  let message: Uint8Array;
  try {
    message = orderAuthMessage(input.ordersTopic, sig.data.nonce, sig.data.expiresAt, order);
  } catch {
    return { ok: false, reason: "bad-order" };
  }
  const signer = await eip191Signer(message, sig.data.signature as Hex);
  if (signer === null || signer !== lower(input.owner)) return { ok: false, reason: "bad-signature" };
  return { ok: true, order: parsed.data, nonce: sig.data.nonce };
}
