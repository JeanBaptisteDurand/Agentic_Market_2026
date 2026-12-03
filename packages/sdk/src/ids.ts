/**
 * Hedera identifiers: entity ids (`0.0.n`), long-zero EVM addresses,
 * transaction ids and consensus timestamps.
 *
 * Pure functions, no I/O. Every parser throws a `HederaIdError` with a clear
 * message; every `is*` helper returns a boolean instead.
 */

export class HederaIdError extends Error {
  override name = "HederaIdError";
}

const UINT32_MAX = (1n << 32n) - 1n;
const UINT64_MAX = (1n << 64n) - 1n;

/** The three numbers of an entity id `shard.realm.num`. */
export type EntityIdParts = { shard: bigint; realm: bigint; num: bigint };

const ENTITY_ID_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * Parses `shard.realm.num` (for example `0.0.429274`). Checksum forms
 * (`0.0.123-abcde`) and leading zeros are refused.
 */
export function parseEntityId(id: string): EntityIdParts {
  const m = ENTITY_ID_RE.exec(id);
  if (!m) throw new HederaIdError(`not a Hedera entity id (expected shard.realm.num, e.g. 0.0.1234): ${JSON.stringify(id)}`);
  const shard = BigInt(m[1]!);
  const realm = BigInt(m[2]!);
  const num = BigInt(m[3]!);
  if (shard > UINT32_MAX) throw new HederaIdError(`entity id shard out of range: ${id}`);
  if (realm > UINT64_MAX || num > UINT64_MAX) throw new HederaIdError(`entity id realm or num out of range: ${id}`);
  return { shard, realm, num };
}

export function isEntityId(id: unknown): id is string {
  if (typeof id !== "string") return false;
  try {
    parseEntityId(id);
    return true;
  } catch {
    return false;
  }
}

export function formatEntityId(parts: EntityIdParts): string {
  return `${parts.shard}.${parts.realm}.${parts.num}`;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * The long-zero EVM address of an entity: 4 bytes of shard, 8 bytes of realm,
 * 8 bytes of num. For `0.0.n` this is `0x` + `n` in hex, left-padded to 40
 * digits. Always lowercase.
 */
export function toLongZeroAddress(id: string): `0x${string}` {
  const { shard, realm, num } = parseEntityId(id);
  const hex =
    shard.toString(16).padStart(8, "0") + realm.toString(16).padStart(16, "0") + num.toString(16).padStart(16, "0");
  return `0x${hex}`;
}

/**
 * True when the address is a long-zero address of shard 0, realm 0 (its first
 * 12 bytes are zero). An ECDSA alias (derived from a public key) is not.
 */
export function isLongZeroAddress(address: string): boolean {
  return ADDRESS_RE.test(address) && /^0x0{24}/.test(address);
}

/**
 * `0.0.n` for a long-zero address, or `null` for any other address (an ECDSA
 * alias must be resolved through the mirror node instead).
 */
export function fromLongZeroAddress(address: string): string | null {
  if (!ADDRESS_RE.test(address)) throw new HederaIdError(`not an EVM address: ${JSON.stringify(address)}`);
  if (!isLongZeroAddress(address)) return null;
  return `0.0.${BigInt(`0x${address.slice(26)}`)}`;
}

/** A transaction id: the payer account and the valid-start time. */
export type TransactionIdParts = { accountId: string; seconds: bigint; nanos: number };

// SDK form `0.0.88@1640084590.665216882`, mirror-node / HashScan form `0.0.88-1640084590-665216882`.
// Nanoseconds are always written with 9 digits; shorter forms are refused because they are ambiguous.
const TX_SDK_RE = /^(\d+\.\d+\.\d+)@(\d{1,12})\.(\d{9})$/;
const TX_DASH_RE = /^(\d+\.\d+\.\d+)-(\d{1,12})-(\d{9})$/;

/** Parses a transaction id in either the SDK form (`@`) or the dash form. */
export function parseTransactionId(id: string): TransactionIdParts {
  const m = TX_SDK_RE.exec(id) ?? TX_DASH_RE.exec(id);
  if (!m) {
    throw new HederaIdError(
      `not a Hedera transaction id (expected 0.0.x@seconds.nanos or 0.0.x-seconds-nanos, nanos on 9 digits): ${JSON.stringify(id)}`,
    );
  }
  const accountId = m[1]!;
  parseEntityId(accountId);
  return { accountId, seconds: BigInt(m[2]!), nanos: Number(m[3]!) };
}

export function isTransactionId(id: unknown): id is string {
  if (typeof id !== "string") return false;
  try {
    parseTransactionId(id);
    return true;
  } catch {
    return false;
  }
}

/** True only for the canonical dash form `0.0.x-seconds-nanos` (the form used in our JSON and links). */
export function isDashTransactionId(id: unknown): id is string {
  return typeof id === "string" && TX_DASH_RE.test(id) && isTransactionId(id);
}

/** The dash form used by the mirror node and HashScan: `0.0.x-seconds-nanos`. */
export function toDashTransactionId(id: string): string {
  const { accountId, seconds, nanos } = parseTransactionId(id);
  return `${accountId}-${seconds}-${String(nanos).padStart(9, "0")}`;
}

/** The SDK form: `0.0.x@seconds.nanos`. Never use it in a link. */
export function toSdkTransactionId(id: string): string {
  const { accountId, seconds, nanos } = parseTransactionId(id);
  return `${accountId}@${seconds}.${String(nanos).padStart(9, "0")}`;
}

const TIMESTAMP_RE = /^(\d{1,12})\.(\d{9})$/;

/** A consensus timestamp `seconds.nanos` (9 digits of nanoseconds), as returned by the mirror node. */
export function parseConsensusTimestamp(ts: string): { seconds: bigint; nanos: number } {
  const m = TIMESTAMP_RE.exec(ts);
  if (!m) throw new HederaIdError(`not a consensus timestamp (expected seconds.nanos with 9 digits): ${JSON.stringify(ts)}`);
  return { seconds: BigInt(m[1]!), nanos: Number(m[2]!) };
}

export function isConsensusTimestamp(ts: unknown): ts is string {
  return typeof ts === "string" && TIMESTAMP_RE.test(ts);
}

export function formatConsensusTimestamp(seconds: bigint | number, nanos = 0): string {
  if (!Number.isInteger(nanos) || nanos < 0 || nanos > 999_999_999) throw new HederaIdError(`nanos out of range: ${nanos}`);
  return `${BigInt(seconds)}.${String(nanos).padStart(9, "0")}`;
}

/** -1, 0 or 1, comparing two consensus timestamps exactly (no float). */
export function compareConsensusTimestamps(a: string, b: string): -1 | 0 | 1 {
  const x = parseConsensusTimestamp(a);
  const y = parseConsensusTimestamp(b);
  if (x.seconds !== y.seconds) return x.seconds < y.seconds ? -1 : 1;
  if (x.nanos !== y.nanos) return x.nanos < y.nanos ? -1 : 1;
  return 0;
}

/** Unix seconds (integer part) of a consensus timestamp. */
export function consensusTimestampToUnixSeconds(ts: string): number {
  return Number(parseConsensusTimestamp(ts).seconds);
}

/** ISO 8601 UTC string, millisecond precision (the nanoseconds below 1 ms are dropped). */
export function consensusTimestampToIso(ts: string): string {
  const { seconds, nanos } = parseConsensusTimestamp(ts);
  return new Date(Number(seconds) * 1000 + Math.floor(nanos / 1_000_000)).toISOString();
}
