import { AccountId, Timestamp, TransactionId } from "@hiero-ledger/sdk";
import type { JsonRpcClient, MirrorNodeClient } from "@am/sdk";
import { encodeAbiParameters, keccak256, parseTransaction, recoverTransactionAddress, toBytes, type Hex, type TransactionSerialized } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { createHostReads, createRelayEvm, dashTransactionId, decodeRevertReason } from "../src/adapters/hedera.ts";
import { agentKeyFromAccount } from "../src/host/agentKey.ts";
import { deploymentsForHost } from "../src/service.ts";

const agent = agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes("adapters test: agent"))));
const VAULT = "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4";
const errorString = (reason: string): Hex => `0x08c379a0${encodeAbiParameters([{ type: "string" }], [reason]).slice(2)}`;

function fakeRpc(receipt: Record<string, unknown>) {
  const sent: string[] = [];
  const rpc = {
    async request(method: string, params: readonly unknown[] = []) {
      if (method === "eth_getTransactionCount") return "0x3";
      if (method === "eth_gasPrice") return "0x2540be400"; // 10^10 weibars
      if (method === "eth_sendRawTransaction") {
        sent.push(params[0] as string);
        return `0x${"cd".repeat(32)}`;
      }
      if (method === "eth_getTransactionReceipt") return receipt;
      throw new Error(`unexpected ${method}`);
    },
    ethCall: async () => "0x",
  } as unknown as JsonRpcClient;
  return { rpc, sent };
}

const fakeMirror = {
  getContractResult: async () => ({ consensusTimestamp: "1796319600.123456789", errorMessage: errorString("AgentVault: over daily cap"), logs: [] }),
  getJson: async (path: string) => {
    expect(path).toBe("/api/v1/transactions?timestamp=1796319600.123456789&limit=1");
    return { transactions: [{ transaction_id: "0.0.7019501-1796319590-000000000" }] };
  },
  getAccount: async (id: string) => (id === "0.0.7019501" ? { account: "0.0.7019501", evmAddress: null, deleted: false, balanceTinybars: 42n, tokens: [] } : null),
  readTopic: async () => ({ messages: [], resumeAfter: null, incompleteChunks: 0 }),
  getContractLogs: async (contract: string, options: { topic0?: string; limit?: number; maxPages?: number }) => {
    expect(options).toMatchObject({ limit: 1, maxPages: 1 });
    return contract === VAULT && options.topic0 === `0x${"22".repeat(32)}` ? [{ address: VAULT, topics: [options.topic0], data: "0x" }] : [];
  },
} as unknown as MirrorNodeClient;

describe("Hedera adapters", () => {
  it("send a legacy transaction for chain 296 signed by the agent key, and read the refusal back", async () => {
    const { rpc, sent } = fakeRpc({ status: "0x0", gasUsed: "0x5208", effectiveGasPrice: "0x2540be400", logs: [], revertReason: errorString("AgentVault: over daily cap") });
    const evm = createRelayEvm({ rpc, mirror: fakeMirror, sleep: async () => undefined });
    const outcome = await evm.send(agent, { to: VAULT, data: "0x8456cb59", gas: 150_000n });
    expect(outcome).toMatchObject({ status: "reverted", revertReason: "AgentVault: over daily cap", txId: "0.0.7019501-1796319590-000000000", feeTinybars: 21_000n });
    const tx = parseTransaction(sent[0] as TransactionSerialized);
    expect(tx).toMatchObject({ type: "legacy", chainId: 296, nonce: 3, to: VAULT, data: "0x8456cb59", gas: 150_000n });
    expect((await recoverTransactionAddress({ serializedTransaction: sent[0] as TransactionSerialized })).toLowerCase()).toBe(agent.address);
  });

  it("sign for another chain only when told (the local rehearsal's 298); 296 stays the default", async () => {
    const { rpc, sent } = fakeRpc({ status: "0x1", gasUsed: "0x100", logs: [] });
    await createRelayEvm({ rpc, mirror: fakeMirror, sleep: async () => undefined, chainId: 298 }).send(agent, { to: VAULT, data: "0x", gas: 21_000n });
    await createRelayEvm({ rpc, mirror: fakeMirror, sleep: async () => undefined }).send(agent, { to: VAULT, data: "0x", gas: 21_000n });
    expect(parseTransaction(sent[0] as TransactionSerialized).chainId).toBe(298);
    expect(parseTransaction(sent[1] as TransactionSerialized).chainId).toBe(296);
  });

  it("report a success with its logs", async () => {
    const { rpc } = fakeRpc({ status: "0x1", gasUsed: "0x100", logs: [{ address: VAULT.toUpperCase().replace("0X", "0x"), topics: [`0x${"11".repeat(32)}`], data: "0x" }] });
    const evm = createRelayEvm({ rpc, mirror: fakeMirror, sleep: async () => undefined });
    const outcome = await evm.send(agent, { to: VAULT, data: "0x", gas: 21_000n });
    expect(outcome.status).toBe("success");
    expect(outcome.revertReason).toBeNull();
    expect(outcome.logs[0]!.address).toBe(VAULT);
  });

  it("decode revert reasons and write transaction ids in the dash form", () => {
    expect(decodeRevertReason(errorString("AgentVault: vault paused"))).toBe("AgentVault: vault paused");
    expect(decodeRevertReason(`0x${Buffer.from("CONTRACT_REVERT_EXECUTED").toString("hex")}`)).toBe("CONTRACT_REVERT_EXECUTED");
    expect(decodeRevertReason("0x")).toBeNull();
    expect(decodeRevertReason(null)).toBeNull();
    const id = TransactionId.withValidStart(AccountId.fromString("0.0.7019501"), new Timestamp(1_796_319_590, 5));
    expect(dashTransactionId(id)).toBe("0.0.7019501-1796319590-000000005");
  });

  it("read accounts and topics through the mirror node", async () => {
    const reads = createHostReads({ rpc: fakeRpc({}).rpc, mirror: fakeMirror });
    expect(await reads.account("0.0.7019501")).toEqual({ accountId: "0.0.7019501", balanceTinybars: 42n });
    expect(await reads.account("0.0.1")).toBeNull();
    expect((await reads.readTopic("0.0.8001")).messages).toEqual([]);
    expect(await reads.hasLog(VAULT, `0x${"22".repeat(32)}`)).toBe(true);
    expect(await reads.hasLog(VAULT, `0x${"33".repeat(32)}`)).toBe(false);
  });

  it("take the host's addresses from the deployments file", () => {
    const deployments = deploymentsForHost({
      network: "hedera-testnet",
      chainId: 296,
      updatedAt: "2026-12-04T10:00:00Z",
      contracts: { EnclaveRegistry: { address: "0x00000000000000000000000000000000006B1A01", contractId: "0.0.7019009", deployTx: `0x${"01".repeat(32)}` } },
      external: {
        usdc: { tokenId: "0.0.429274", address: "0x0000000000000000000000000000000000068cda", decimals: 6 },
        saucerUsdc: { tokenId: "0.0.5449", address: "0x0000000000000000000000000000000000001549", decimals: 6 },
        erc8004: { identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e", reputation: "0x8004B663056A597Dffe9eCcC1965A193B7388713", validation: "0x8004Cb1BF31DAf7788923b405b754f57acEB4272" },
        saucerswap: {
          swapRouterV2: { contractId: "0.0.1414040", address: "0x0000000000000000000000000000000000159398" },
          quoterV2: { contractId: "0.0.1390002", address: "0x00000000000000000000000000000000001535b2" },
          routerV1: { contractId: "0.0.19264", address: "0x0000000000000000000000000000000000004b40" },
        },
        oracles: { chainlinkHbarUsd: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a", supraPush: "0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917" },
        daimoP256Verifier: "0xc2b78104907F722DABAc4C69f826a522B2754De4",
      },
      topics: {},
    });
    expect(deployments.enclaveRegistry).toBe("0x00000000000000000000000000000000006b1a01");
    expect(deployments.saucerUsdc).toEqual({ tokenId: "0.0.5449", address: "0x0000000000000000000000000000000000001549" });
    expect(deployments.erc8004Identity).toBe("0x8004a818bfb912233c491871b3d84c89a494bd9e");
  });
});
