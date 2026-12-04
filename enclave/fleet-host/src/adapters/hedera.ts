/**
 * The real Hedera adapters of the host's interfaces (src/kit.ts). Not run in tests (no key, no
 * transaction): they are type-checked against the libraries, and tested end to end on testnet
 * only by the team (docs/ai/journal/2026-12-03-fleet.md).
 *
 * - `createHostReads`: `eth_call` through the public relays (Hashio, then thirdweb) and the
 *   mirror node (sdk clients).
 * - `createRelayEvm`: EVM transactions signed by the agent key and sent with
 *   `eth_sendRawTransaction`, so `msg.sender` is the agent's address (the key the vault
 *   registered). The transaction id (`0.0.x-seconds-nanos`) is read back on the mirror node.
 * - `createHieroAgentHcs`: HCS writes with `@hiero-ledger/sdk`, paid and signed by the agent key
 *   through `Client.setOperatorWith` (the private key never leaves the key object). The first one
 *   completes the agent's hollow account.
 */
import { AccountId, Client, PublicKey, TopicCreateTransaction, TopicMessageSubmitTransaction, type TransactionId } from "@hiero-ledger/sdk";
import { HEDERA_TESTNET_CHAIN_ID, JsonRpcError, type JsonRpcClient, type MirrorNodeClient } from "@am/sdk";
import { decodeAbiParameters, keccak256, type Hex } from "viem";
import { lower, type Address } from "../chain/evm.ts";
import type { AgentKey } from "../host/agentKey.ts";
import { ownerKeyFromMirror } from "../host/launchAuth.ts";
import { EvmOutcomeUnknownError, type AgentEvm, type AgentHcs, type EvmLog, type EvmOutcome, type HostReads } from "../kit.ts";

export function createHostReads(options: { rpc: JsonRpcClient; mirror: MirrorNodeClient }): HostReads {
  return {
    ethCall: (call) => options.rpc.ethCall(call),
    async account(addressOrId) {
      const account = await options.mirror.getAccount(addressOrId);
      return account === null || account.deleted ? null : { accountId: account.account, balanceTinybars: account.balanceTinybars };
    },
    readTopic: (topicId, afterTimestamp) => options.mirror.readTopic(topicId, afterTimestamp === undefined ? {} : { afterTimestamp }),
    async hasLog(contract, topic0) {
      const logs = await options.mirror.getContractLogs(contract, { topic0, limit: 1, maxPages: 1 });
      return logs.length > 0;
    },
    async ownerKey(accountId) {
      if (!/^0\.0\.\d{1,12}$/.test(accountId)) return null;
      return ownerKeyFromMirror(await options.mirror.getJson(`/api/v1/accounts/${accountId}?transactions=false`));
    },
  };
}

/** `0.0.x-seconds-nanos` from a Hiero transaction id (nanos on 9 digits). */
export function dashTransactionId(id: TransactionId): string {
  if (id.accountId === null || id.validStart === null) throw new Error("incomplete transaction id");
  return `${id.accountId.toString()}-${id.validStart.seconds.toString()}-${id.validStart.nanos.toString().padStart(9, "0")}`;
}

/** Decodes `Error(string)` revert data; plain text stays as it is. */
export function decodeRevertReason(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === "" || raw === "0x") return null;
  if (/^0x08c379a0[0-9a-fA-F]*$/.test(raw)) {
    try {
      const [reason] = decodeAbiParameters([{ type: "string" }], `0x${raw.slice(10)}` as Hex);
      return reason;
    } catch {
      return raw.slice(0, 200);
    }
  }
  if (/^0x[0-9a-fA-F]*$/.test(raw)) {
    // Hedera statuses sometimes come as the hex of an ASCII name (CONTRACT_REVERT_EXECUTED, …).
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(raw.slice(2).match(/../g) ?? [], (b) => Number.parseInt(b, 16)));
      return /^[\x20-\x7e]+$/.test(text) ? text : raw.slice(0, 200);
    } catch {
      return raw.slice(0, 200);
    }
  }
  return raw.slice(0, 200);
}

type RawReceipt = {
  status?: string;
  gasUsed?: string;
  effectiveGasPrice?: string;
  logs?: Array<{ address: string; topics: string[]; data: string }>;
  revertReason?: string;
};

/** 1 tinybar = 10^10 weibars on Hedera's relay. */
const WEIBARS_PER_TINYBAR = 10_000_000_000n;

export function createRelayEvm(options: {
  rpc: JsonRpcClient;
  mirror: MirrorNodeClient;
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for the receipt and the mirror node; default 60 s. */
  timeoutMs?: number;
  /**
   * The EIP-155 chain id the agent signs for: Hedera testnet (296) by default and in the image.
   * Only the local rehearsal (docs/rehearsal.md, chain 298) passes another one.
   */
  chainId?: number;
}): AgentEvm {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = options.timeoutMs ?? 60_000;

  async function poll<T>(read: () => Promise<T | null>, what: string): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await read().catch(() => null);
      if (value !== null) return value;
      if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
      await sleep(1500);
    }
  }

  return {
    async send(agent: AgentKey, call: { to: Address; data: Hex; gas: bigint }): Promise<EvmOutcome> {
      const [nonce, gasPrice] = await Promise.all([
        options.rpc.request<string>("eth_getTransactionCount", [agent.address, "latest"]),
        options.rpc.request<string>("eth_gasPrice"),
      ]);
      const serialized = await agent.account.signTransaction({
        type: "legacy",
        chainId: options.chainId ?? HEDERA_TESTNET_CHAIN_ID,
        nonce: Number(BigInt(nonce)),
        gasPrice: BigInt(gasPrice),
        gas: call.gas,
        to: call.to,
        data: call.data,
        value: 0n,
      });
      // The hash is known before sending: a relay that forwards the transaction and then loses its answer
      // (a time-out, a reset socket, an outage) leaves a transaction that may execute (review of the chaos lane,
      // finding 5). Only a JSON-RPC refusal (nonce too low, insufficient funds, a revert at pre-check) proves it
      // was not sent; any other failure is an unknown outcome, never "could not be sent".
      const localHash = keccak256(serialized);
      let hash: Hex;
      try {
        hash = (await options.rpc.request<string>("eth_sendRawTransaction", [serialized])).toLowerCase() as Hex;
      } catch (error) {
        if (error instanceof JsonRpcError) throw error;
        throw new EvmOutcomeUnknownError(localHash, error instanceof Error ? error.message : String(error));
      }
      // From here the transaction was accepted: a failure to read its outcome is not a failure to send it.
      try {
        return await outcomeOf(hash, gasPrice);
      } catch (error) {
        throw new EvmOutcomeUnknownError(hash, error instanceof Error ? error.message : String(error));
      }
    },
  };

  async function outcomeOf(hash: Hex, gasPrice: string): Promise<EvmOutcome> {
    const receipt = await poll(() => options.rpc.request<RawReceipt | null>("eth_getTransactionReceipt", [hash]), "the receipt");
    const result = await poll(() => options.mirror.getContractResult(hash), "the mirror node");
    const page = (await poll(
      () => options.mirror.getJson(`/api/v1/transactions?timestamp=${result.consensusTimestamp}&limit=1`),
      "the transaction id",
    )) as { transactions?: Array<{ transaction_id?: string }> };
    const txId = page.transactions?.[0]?.transaction_id;
    if (!txId) throw new Error("the mirror node gave no transaction id");
    const success = receipt.status === "0x1";
    const logs: EvmLog[] = (receipt.logs ?? []).map((l) => ({ address: lower(l.address), topics: l.topics as Hex[], data: l.data as Hex }));
    const gasUsed = receipt.gasUsed ? BigInt(receipt.gasUsed) : 0n;
    const price = receipt.effectiveGasPrice ? BigInt(receipt.effectiveGasPrice) : BigInt(gasPrice);
    return {
      txId,
      hash,
      status: success ? "success" : "reverted",
      revertReason: success ? null : decodeRevertReason(receipt.revertReason ?? result.errorMessage),
      logs,
      feeTinybars: (gasUsed * price) / WEIBARS_PER_TINYBAR,
    };
  }
}

export function createHieroAgentHcs(options: { maxChunks?: number } = {}): AgentHcs {
  const clientFor = (agent: AgentKey, payer: string): Client =>
    Client.forTestnet().setOperatorWith(AccountId.fromString(payer), PublicKey.fromStringECDSA(agent.publicKeyCompressed.slice(2)), (message) =>
      agent.signHederaBytes(message),
    );
  return {
    async createTopic(agent, payer, memo) {
      const client = clientFor(agent, payer);
      try {
        const response = await new TopicCreateTransaction()
          .setTopicMemo(memo.slice(0, 100))
          .setSubmitKey(PublicKey.fromStringECDSA(agent.publicKeyCompressed.slice(2)))
          .execute(client);
        const receipt = await response.getReceipt(client);
        if (receipt.topicId === null) throw new Error("no topic id in the receipt");
        return { topicId: receipt.topicId.toString(), txId: dashTransactionId(response.transactionId) };
      } finally {
        client.close();
      }
    },
    async submit(agent, payer, topicId, message) {
      const client = clientFor(agent, payer);
      try {
        const responses = await new TopicMessageSubmitTransaction()
          .setTopicId(topicId)
          .setMessage(message)
          .setMaxChunks(options.maxChunks ?? 20)
          .executeAll(client);
        const first = responses[0];
        if (!first) throw new Error("no transaction was sent");
        for (const r of responses) await r.getReceipt(client);
        return { txId: dashTransactionId(first.transactionId) };
      } finally {
        client.close();
      }
    },
  };
}
