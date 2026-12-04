/**
 * The small interfaces the fleet host codes against. The enclave kit (lane A, `enclave/kit`) is
 * written in parallel: these are what it must give, plus the Hedera writes the host needs
 * (docs/ai/journal/2026-12-03-fleet.md lists what to wire).
 *
 * - `HostIdentity`: the host's admitted key (role `fleet-host`), drawn in memory by the kit; it
 *   signs EIP-712 digests (birth certificates). A viem `LocalAccount` fits.
 * - `hpke`: the host's HPKE key pair; its public key is the one admitted on `EnclaveRegistry`.
 * - `AttestationProvider`: the `GET /attestation` document (COMMON.md format).
 * - `AgentHcs`: HCS writes paid and signed by an agent's in-memory key (the kit's HCS writer,
 *   given another key): the agent creates `journal-<agent>` and `ledger-<agent>` and is their
 *   only writer.
 * - `AgentEvm`: EVM transactions signed by an agent's key (vault calls, the ERC-8004
 *   registration), so `msg.sender` is the agent's address.
 * - `HostReads`: `eth_call`, and the mirror node (accounts, topics, contract logs).
 */
import type { AssembleResult, HpkeKeyPair } from "@am/sdk";
import type { Hex } from "viem";
import type { AgentKey } from "./host/agentKey.ts";
import type { Address, EthCall } from "./chain/evm.ts";
import type { OwnerAccountKey } from "./host/launchAuth.ts";

export type HostIdentity = {
  address: string;
  sign(args: { hash: Hex }): Promise<Hex>;
};

/** `GET /attestation` (COMMON.md): `{ v, role: "fleet-host", address, hpkePublicKey, reportData, quote, eventLog, composeHash, dstack, erc8004, ledgerTopic, version }`. */
export type AttestationProvider = {
  document(): Promise<Record<string, unknown>>;
};

export type HostKit = {
  identity: HostIdentity;
  hpke: HpkeKeyPair;
  attestation: AttestationProvider;
  /** The host's image version, shown in `/health`. */
  version?: string;
};

export type TopicCreated = { topicId: string; txId: string };
export type MessageSubmitted = { txId: string };

export type AgentHcs = {
  /** Creates a topic paid by the agent, with the agent key as its only submit key. */
  createTopic(agent: AgentKey, payerAccount: string, memo: string): Promise<TopicCreated>;
  /** Submits a message (chunked by the writer above 1024 bytes), paid and signed by the agent. */
  submit(agent: AgentKey, payerAccount: string, topicId: string, message: Uint8Array): Promise<MessageSubmitted>;
};

export type EvmLog = { address: Address; topics: Hex[]; data: Hex };

export type EvmOutcome = {
  /** `0.0.x-seconds-nanos` (resolved through the mirror node). */
  txId: string;
  /** The EVM transaction hash. */
  hash: Hex;
  status: "success" | "reverted";
  /** The revert string (`AgentVault: over daily cap`), or null. */
  revertReason: string | null;
  logs: EvmLog[];
  /** The fee in tinybars (gas used × gas price). */
  feeTinybars: bigint;
};

export type AgentEvm = {
  /**
   * Signs with the agent key and sends; resolves once the transaction has reached consensus (or reverted).
   * Throws `EvmOutcomeUnknownError` when the relay accepted the transaction but its outcome could not be read, or
   * when sending it failed other than by a JSON-RPC refusal (the relay may have forwarded it before its answer was lost).
   */
  send(agent: AgentKey, call: { to: Address; data: Hex; gas: bigint }): Promise<EvmOutcome>;
};

/**
 * The relay accepted the agent's signed transaction, or may have (its answer to the send was lost), so it may have
 * executed; then its receipt or record could not be read in time (the relay or the mirror node behind,
 * docs/chaos.md § 5, C2). Not "could not be sent": the
 * money may have moved; the journal says so, and nothing is sent again for this action.
 */
export class EvmOutcomeUnknownError extends Error {
  override name = "EvmOutcomeUnknownError";
  readonly hash: Hex;
  constructor(hash: Hex, cause: string) {
    super(`sent; its outcome could not be read (${cause})`);
    this.hash = hash;
  }
}

export type MirrorAccount = { accountId: string; balanceTinybars: bigint };

export type HostReads = {
  ethCall: EthCall;
  /** The Hedera account of an EVM address (alias or long-zero); null until it exists. */
  account(evmAddressOrId: string): Promise<MirrorAccount | null>;
  /** Whole messages of a topic after a consensus timestamp (sdk `mirror.readTopic`). */
  readTopic(topicId: string, afterTimestamp?: string): Promise<AssembleResult>;
  /**
   * True when the contract ever emitted an event with this `topic0` (the mirror node's contract
   * logs; a contract the mirror node does not know yet has none). Throws when it cannot tell.
   */
  hasLog(contract: Address, topic0: Hex): Promise<boolean>;
  /**
   * The key the mirror node shows for an account (`0.0.x`), and its EVM address; null when the
   * account does not exist. Checks a launch's owner signature (`host/launchAuth.ts`).
   */
  ownerKey(accountId: string): Promise<OwnerAccountKey | null>;
};
