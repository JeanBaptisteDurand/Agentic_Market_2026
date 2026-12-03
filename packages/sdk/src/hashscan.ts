/**
 * HashScan links for Hedera testnet, always without `@`:
 * - a transaction: `https://hashscan.io/testnet/transaction/<ref>`, where `<ref>` is the
 *   dash form of the transaction id (`0.0.88-1640084590-665216882`) or a consensus
 *   timestamp (`1640084590.665216882`);
 * - an account, a topic, a contract or a token: `/testnet/<kind>/0.0.x`.
 *
 * The desktop app and VS Code do not open a link that contains `@` (spec S7 § 10.4).
 */
import {
  HederaIdError,
  fromLongZeroAddress,
  isConsensusTimestamp,
  isEntityId,
  isTransactionId,
  parseEntityId,
  toDashTransactionId,
} from "./ids.ts";

export const HASHSCAN_TESTNET_BASE = "https://hashscan.io/testnet";

export type HashscanKind = "transaction" | "account" | "topic" | "contract" | "token";

/** A transaction link, from a transaction id (either form) or a consensus timestamp. */
export function hashscanTransactionUrl(ref: string): string {
  if (isConsensusTimestamp(ref)) return `${HASHSCAN_TESTNET_BASE}/transaction/${ref}`;
  if (isTransactionId(ref)) return `${HASHSCAN_TESTNET_BASE}/transaction/${toDashTransactionId(ref)}`;
  throw new HederaIdError(`not a transaction id or consensus timestamp: ${JSON.stringify(ref)}`);
}

function entityUrl(kind: "account" | "topic" | "token", id: string): string {
  parseEntityId(id);
  return `${HASHSCAN_TESTNET_BASE}/${kind}/${id}`;
}

export function hashscanAccountUrl(accountId: string): string {
  return entityUrl("account", accountId);
}

export function hashscanTopicUrl(topicId: string): string {
  return entityUrl("topic", topicId);
}

export function hashscanTokenUrl(tokenId: string): string {
  return entityUrl("token", tokenId);
}

/**
 * A contract link from its `0.0.x` id or its long-zero address. A contract created by
 * another contract (CREATE) has a non-long-zero address: resolve its `0.0.x` id first
 * (mirror node `GET /api/v1/contracts/<address>`).
 */
export function hashscanContractUrl(contractIdOrLongZeroAddress: string): string {
  if (isEntityId(contractIdOrLongZeroAddress)) return `${HASHSCAN_TESTNET_BASE}/contract/${contractIdOrLongZeroAddress}`;
  const id = fromLongZeroAddress(contractIdOrLongZeroAddress);
  if (id === null) {
    throw new HederaIdError(
      `not a long-zero address; resolve the contract's 0.0.x id first: ${contractIdOrLongZeroAddress}`,
    );
  }
  return `${HASHSCAN_TESTNET_BASE}/contract/${id}`;
}

const HASHSCAN_URL_RE =
  /^https:\/\/hashscan\.io\/testnet\/(?:transaction\/(?:\d+\.\d+\.\d+-\d{1,12}-\d{9}|\d{1,12}\.\d{9})|(?:account|topic|contract|token)\/\d+\.\d+\.\d+)$/;

/** True for a testnet HashScan link of one of the five allowed forms (never with `@`). */
export function isHashscanUrl(url: unknown): url is string {
  return typeof url === "string" && !url.includes("@") && HASHSCAN_URL_RE.test(url);
}
