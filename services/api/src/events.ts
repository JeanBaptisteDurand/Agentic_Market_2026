/**
 * Decoding our contracts' event logs, as the mirror node returns them, with the ABIs the
 * contracts lane exports (`contracts/abi/*.json`). A log no ABI event matches is counted and
 * skipped, never fatal: a newer contract may emit events this reader does not know.
 */
import { decodeEventLog, type Abi } from "viem";
import type { ContractLog } from "@am/sdk";
import agentVaultAbiJson from "../../../contracts/abi/AgentVault.json" with { type: "json" };
import agentVaultFactoryAbiJson from "../../../contracts/abi/AgentVaultFactory.json" with { type: "json" };
import enclaveRegistryAbiJson from "../../../contracts/abi/EnclaveRegistry.json" with { type: "json" };
import receiptVotesAbiJson from "../../../contracts/abi/ReceiptVotes.json" with { type: "json" };
import skillRegistryAbiJson from "../../../contracts/abi/SkillRegistry.json" with { type: "json" };

export const ABIS = {
  EnclaveRegistry: enclaveRegistryAbiJson as unknown as Abi,
  SkillRegistry: skillRegistryAbiJson as unknown as Abi,
  ReceiptVotes: receiptVotesAbiJson as unknown as Abi,
  AgentVaultFactory: agentVaultFactoryAbiJson as unknown as Abi,
  AgentVault: agentVaultAbiJson as unknown as Abi,
} as const;
export type AbiName = keyof typeof ABIS;

/** One decoded event, with where it is on Hedera. */
export type ChainEvent = {
  name: string;
  /** Named arguments; addresses lowercase, integers as bigint, tuples as objects. */
  args: Record<string, unknown>;
  /** Consensus timestamp of the transaction (`seconds.nanos`): its HashScan link. */
  timestamp: string;
  index: number;
  transactionHash: string | null;
  /** Unique per log: `<timestamp>#<index>`. */
  key: string;
};

function lowerAddresses(value: unknown): unknown {
  if (typeof value === "string") return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : value;
  if (Array.isArray(value)) return value.map(lowerAddresses);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = lowerAddresses(v);
    return out;
  }
  return value;
}

/** Decodes one log with an ABI; null when no event of the ABI matches it. */
export function decodeLog(abi: Abi, log: ContractLog): ChainEvent | null {
  if (log.topics.length === 0 || !log.consensusTimestamp) return null;
  try {
    const decoded = decodeEventLog({
      abi,
      data: (log.data || "0x") as `0x${string}`,
      topics: log.topics as [`0x${string}`, ...`0x${string}`[]],
      strict: true,
    });
    const args = decoded.args;
    if (args === undefined || args === null || Array.isArray(args) || typeof args !== "object") return null;
    return {
      name: String(decoded.eventName),
      args: lowerAddresses(args) as Record<string, unknown>,
      timestamp: log.consensusTimestamp,
      index: log.index,
      transactionHash: log.transactionHash,
      key: `${log.consensusTimestamp}#${log.index}`,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- typed reads of arguments

export class EventShapeError extends Error {
  override name = "EventShapeError";
}

function arg(event: ChainEvent, name: string): unknown {
  if (!(name in event.args)) throw new EventShapeError(`${event.name} has no argument ${name}`);
  return event.args[name];
}

export function argAddress(event: ChainEvent, name: string): `0x${string}` {
  const v = arg(event, name);
  if (typeof v !== "string" || !/^0x[0-9a-f]{40}$/.test(v)) throw new EventShapeError(`${event.name}.${name} is not an address`);
  return v as `0x${string}`;
}

export function argBytes32(event: ChainEvent, name: string): `0x${string}` {
  const v = arg(event, name);
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new EventShapeError(`${event.name}.${name} is not 32 bytes`);
  return v.toLowerCase() as `0x${string}`;
}

/** Dynamic bytes (a swap path), lowercase. */
export function argBytes(event: ChainEvent, name: string): `0x${string}` {
  const v = arg(event, name);
  if (typeof v !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(v)) throw new EventShapeError(`${event.name}.${name} is not bytes`);
  return v.toLowerCase() as `0x${string}`;
}

export function argBigint(event: ChainEvent, name: string): bigint {
  const v = arg(event, name);
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isInteger(v)) return BigInt(v);
  throw new EventShapeError(`${event.name}.${name} is not an integer`);
}

export function argNumber(event: ChainEvent, name: string): number {
  const v = argBigint(event, name);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new EventShapeError(`${event.name}.${name} is too large`);
  return Number(v);
}

export function argString(event: ChainEvent, name: string): string {
  const v = arg(event, name);
  if (typeof v !== "string") throw new EventShapeError(`${event.name}.${name} is not a string`);
  return v;
}

export function argBool(event: ChainEvent, name: string): boolean {
  const v = arg(event, name);
  if (typeof v !== "boolean") throw new EventShapeError(`${event.name}.${name} is not a boolean`);
  return v;
}

export function argObject(event: ChainEvent, name: string): ChainEvent {
  const v = arg(event, name);
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new EventShapeError(`${event.name}.${name} is not a tuple`);
  return { ...event, name: `${event.name}.${name}`, args: v as Record<string, unknown> };
}

/** Compares two consensus timestamps (`seconds.nanos`) exactly. */
export function compareTimestamps(a: string, b: string): number {
  const [as = "0", an = "0"] = a.split(".");
  const [bs = "0", bn = "0"] = b.split(".");
  const ds = BigInt(as) - BigInt(bs);
  if (ds !== 0n) return ds < 0n ? -1 : 1;
  const dn = Number(an.padEnd(9, "0")) - Number(bn.padEnd(9, "0"));
  return dn < 0 ? -1 : dn > 0 ? 1 : 0;
}

/** Chronological order of events (timestamp, then log index). */
export function byChainOrder(a: ChainEvent, b: ChainEvent): number {
  return compareTimestamps(a.timestamp, b.timestamp) || a.index - b.index;
}
