/**
 * An in-memory Hedera for the host tests: one vault that applies the contract's rules (the same
 * revert strings), the two oracles, the two SaucerSwap venues, the ERC-8004 registry, the mirror
 * node (accounts, topics) and HCS writes. Nothing touches a network.
 */
import {
  buildVaultRules,
  canonicalRulesJson,
  encodeHcsMessage,
  OrderMessageSchema,
  rulesHash,
  toLongZeroAddress,
  type AssembleResult,
  type VaultRules,
} from "@am/sdk";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import type { z } from "zod";
import {
  AGENT_VAULT_ABI,
  CHAINLINK_AGGREGATOR_ABI,
  ENCLAVE_REGISTRY_ABI,
  ERC8004_IDENTITY_ABI,
  SAUCERSWAP_QUOTER_V2_ABI,
  SAUCERSWAP_ROUTER_V1_ABI,
  SUPRA_PUSH_ABI,
} from "../src/abi.ts";
import { lower, type Address } from "../src/chain/evm.ts";
import { WHBAR_ADDRESS } from "../src/chain/saucerswap.ts";
import type { FleetHostDeployments } from "../src/host/fleetHost.ts";
import type { AgentKey } from "../src/host/agentKey.ts";
import type { AgentEvm, AgentHcs, EvmLog, EvmOutcome, HostReads } from "../src/kit.ts";
import { fakeEthCall, FakeRevert } from "./fakeChain.ts";

export const NOW = 1_796_319_600;
export const SAUCER_USDC = toLongZeroAddress("0.0.5449");
export const CIRCLE_USDC = toLongZeroAddress("0.0.429274");
export const DEPLOYMENTS: FleetHostDeployments = {
  enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
  erc8004Identity: "0x8004a818bfb912233c491871b3d84c89a494bd9e",
  chainlinkHbarUsd: "0x59bc155eb6c6c415fe43255af66ecf0523c92b4a",
  supraPush: "0x6cd59830aad978446e6cc7f6cc173af7656fb917",
  quoterV2: "0x00000000000000000000000000000000001535b2",
  routerV1: "0x0000000000000000000000000000000000004b40",
  saucerUsdc: { tokenId: "0.0.5449", address: SAUCER_USDC },
  usdc: { tokenId: "0.0.429274", address: CIRCLE_USDC },
};
export const VAULT: Address = "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4";
export const OWNER: Address = "0x5b38da6a701c568545dcfcb03fcb875f56beddc4";
export const OWNER_ACCOUNT = "0.0.7019100";

/** The demo rules of spec S6 § 2: 0.50 per trade, 2.00 a day, 0.40 of top-up a day, both routers. */
export function demoRules(endsAt = NOW + 7 * 86_400): VaultRules {
  return buildVaultRules({
    template: "smart-dca-plus",
    tokens: [
      { token: "0.0.5449", dailyCap: 2_000_000, maxPerOp: 500_000 },
      { token: "0.0.429274", dailyCap: 400_000, maxPerOp: 400_000 },
    ],
    topUpToken: "0.0.429274",
    topUpDailyCap: 400_000,
    recipients: ["0.0.1414040", "0.0.19264"],
    routerV2: "0.0.1414040",
    routerV1: "0.0.19264",
    endsAt,
  });
}

type TopicMessage = { sequenceNumber: number; consensusTimestamp: string; payer: string; bytes: Uint8Array };

export type FakeVault = {
  owner: Address;
  agent: Address;
  guardian: Address;
  paused: boolean;
  killed: boolean;
  endsAt: number;
  policy: Hex;
  limits: Map<Address, { dailyCap: bigint; maxPerOp: bigint }>;
  spent: Map<Address, bigint>;
  topUpToken: Address;
  topUpDailyCap: bigint;
  topUpSpent: bigint;
};

export function fakeHedera(options: { rules?: VaultRules; chainlinkUsd?: bigint; supraUsd18?: bigint; admitted?: boolean } = {}) {
  let clock = NOW;
  let txCounter = 0;
  let topicCounter = 9000;
  const rules = options.rules ?? demoRules();
  const rulesJson = canonicalRulesJson(rules);
  const vaults = new Map<Address, FakeVault>();
  const newVault = (address: Address, r: VaultRules, owner = OWNER): FakeVault => {
    const v: FakeVault = {
      owner,
      agent: "0x0000000000000000000000000000000000000000",
      guardian: lower(r.guardian),
      paused: false,
      killed: false,
      endsAt: r.endsAt,
      policy: rulesHash(r),
      limits: new Map(r.tokens.map((t) => [lower(t.token), { dailyCap: BigInt(t.dailyCap), maxPerOp: BigInt(t.maxPerOp) }])),
      spent: new Map(),
      topUpToken: lower(r.topUpToken),
      topUpDailyCap: BigInt(r.topUpDailyCap),
      topUpSpent: 0n,
    };
    vaults.set(address, v);
    return v;
  };
  const vault = newVault(VAULT, rules);
  const topics = new Map<string, TopicMessage[]>();
  const accounts = new Map<string, { accountId: string; balanceTinybars: bigint }>();
  const admitted = new Set<string>();
  let nextAgentId = 212n;
  const chainlink = { price: options.chainlinkUsd ?? 5_036_552n, count: 2400 };
  let supraPrice = options.supraUsd18 ?? 50_500_000_000_000_000n;

  const ts = () => `${clock}.${String(++txCounter).padStart(9, "0")}`;

  function vaultContract(address: Address) {
    const v = () => vaults.get(address)!;
    return {
      abi: AGENT_VAULT_ABI,
      functions: {
        owner: () => v().owner,
        agent: () => v().agent,
        guardian: () => v().guardian,
        paused: () => v().paused,
        killed: () => v().killed,
        endsAt: () => BigInt(v().endsAt),
        isStopped: () => v().killed || clock >= v().endsAt,
        policyOf: () => v().policy,
        topUpToken: () => v().topUpToken,
        topUpDailyCap: () => v().topUpDailyCap,
        topUpSpentInWindow: () => v().topUpSpent,
        limitOf: (token: string) => {
          const l = v().limits.get(lower(token));
          return l ? [true, l.dailyCap, l.maxPerOp] : [false, 0n, 0n];
        },
        spentInWindow: (token: string) => v().spent.get(lower(token)) ?? 0n,
        remainingInWindow: (token: string) => {
          const l = v().limits.get(lower(token));
          if (!l) return 0n;
          const s = v().spent.get(lower(token)) ?? 0n;
          return s >= l.dailyCap ? 0n : l.dailyCap - s;
        },
      },
    };
  }

  const chainlinkRound = (n: bigint) => {
    if (n < 1n || n > BigInt(chainlink.count)) throw new FakeRevert("no round");
    const at = BigInt(clock - 60 - (chainlink.count - Number(n)) * 300);
    // Usually 0.0520 USD; the last 10 rounds at the current price (cheaper than usual).
    const answer = Number(n) > chainlink.count - 10 ? chainlink.price : 5_200_000n;
    const id = (1n << 64n) | n;
    return [id, answer, at, at, id] as const;
  };

  const contracts = () => {
    const all: Record<string, { abi: never; functions: Record<string, (...args: never[]) => unknown> }> = {
      [DEPLOYMENTS.enclaveRegistry]: {
        abi: ENCLAVE_REGISTRY_ABI as never,
        functions: { isAdmitted: (key: string, role: string) => admitted.has(`${lower(key)}|${role}`), isRevoked: () => false },
      },
      [DEPLOYMENTS.chainlinkHbarUsd]: {
        abi: CHAINLINK_AGGREGATOR_ABI as never,
        functions: {
          decimals: () => 8,
          latestRoundData: () => chainlinkRound(BigInt(chainlink.count)),
          getRoundData: (id: bigint) => chainlinkRound(id & ((1n << 64n) - 1n)),
        },
      },
      [DEPLOYMENTS.supraPush]: { abi: SUPRA_PUSH_ABI as never, functions: { getSvalue: () => [1n, 18n, BigInt(clock - 600) * 1000n, supraPrice] } },
      [DEPLOYMENTS.quoterV2]: {
        abi: SAUCERSWAP_QUOTER_V2_ABI as never,
        functions: { quoteExactInput: (_path: string, amountIn: bigint) => [(amountIn * 42_380_807n) / 1_000_000n, [], [], 0n] },
      },
      [DEPLOYMENTS.routerV1]: {
        abi: SAUCERSWAP_ROUTER_V1_ABI as never,
        functions: { getAmountsOut: (amountIn: bigint) => [amountIn, (amountIn * 39_469_369n) / 1_000_000n] },
      },
    };
    for (const address of vaults.keys()) all[address] = vaultContract(address) as never;
    return all;
  };

  const ethCall = (call: { to: Address; data: Hex }) => fakeEthCall(contracts())(call);

  const reads: HostReads = {
    ethCall,
    async account(addressOrId) {
      return accounts.get(lower(addressOrId)) ?? accounts.get(addressOrId) ?? null;
    },
    async readTopic(topicId, afterTimestamp): Promise<AssembleResult> {
      const all = topics.get(topicId) ?? [];
      const after = afterTimestamp === undefined ? -1 : Number(afterTimestamp);
      const messages = all
        .filter((m) => Number(m.consensusTimestamp) > after)
        .map((m) => ({ sequenceNumber: m.sequenceNumber, lastSequenceNumber: m.sequenceNumber, consensusTimestamp: m.consensusTimestamp, payerAccountId: m.payer, bytes: m.bytes }));
      return { messages, resumeAfter: messages.at(-1)?.consensusTimestamp ?? afterTimestamp ?? null, incompleteChunks: 0 };
    },
  };

  /** Who created which topic, with which submit key (the agent's address). */
  const topicOwners = new Map<string, string>();

  const hcs: AgentHcs = {
    async createTopic(agent, payer, memo) {
      const topicId = `0.0.${++topicCounter}`;
      topics.set(topicId, []);
      topicOwners.set(topicId, agent.address);
      return { topicId, txId: `${payer}-${clock}-${String(++txCounter).padStart(9, "0")}`, memo } as never;
    },
    async submit(agent, payer, topicId, message) {
      if (topicOwners.get(topicId) !== agent.address) throw new Error("INVALID_SIGNATURE: not the topic's submit key");
      const list = topics.get(topicId)!;
      list.push({ sequenceNumber: list.length + 1, consensusTimestamp: ts(), payer, bytes: message });
      return { txId: `${payer}-${clock}-${String(++txCounter).padStart(9, "0")}` };
    },
  };

  const sent: Array<{ from: Address; to: Address; fn: string; args: readonly unknown[]; outcome: EvmOutcome }> = [];

  function vaultTx(address: Address, from: Address, fn: string, args: readonly unknown[]): { revert: string | null; logs: EvmLog[] } {
    const v = vaults.get(address)!;
    const active = () => {
      if (from !== v.agent) return "AgentVault: only the registered agent";
      if (v.killed) return "AgentVault: vault killed";
      if (v.paused) return "AgentVault: vault paused";
      if (clock >= v.endsAt) return "AgentVault: past end date";
      return null;
    };
    const spend = (token: Address, amount: bigint) => {
      if (amount === 0n) return "AgentVault: zero amount";
      const l = v.limits.get(token);
      if (!l) return "AgentVault: token not in the rules";
      const s = v.spent.get(token) ?? 0n;
      if (amount > l.dailyCap || s + amount > l.dailyCap) return "AgentVault: over daily cap";
      if (amount > l.maxPerOp) return "AgentVault: over per-operation max";
      v.spent.set(token, s + amount);
      return null;
    };
    if (fn === "pause") {
      if (from !== v.owner && !(from === v.guardian && v.guardian !== "0x0000000000000000000000000000000000000000")) {
        return { revert: "AgentVault: only the owner or the guardian can pause", logs: [] };
      }
      v.paused = true;
      return { revert: null, logs: [] };
    }
    const inactive = active();
    if (inactive) return { revert: inactive, logs: [] };
    if (fn === "swap") {
      const [amountIn, minOut, path, venue] = args as [bigint, bigint, Hex, number];
      const tokenIn = lower(`0x${path.slice(2, 42)}`);
      const over = spend(tokenIn, amountIn);
      if (over) return { revert: over, logs: [] };
      const amountOut = venue === 0 ? (amountIn * 42_380_807n) / 1_000_000n : (amountIn * 39_469_369n) / 1_000_000n;
      if (amountOut < minOut) return { revert: "Too little received", logs: [] };
      const topics = encodeEventTopics({ abi: AGENT_VAULT_ABI, eventName: "Swapped", args: { agent: from, tokenIn, tokenOut: WHBAR_ADDRESS } });
      const data = encodeAbiParameters([{ type: "uint8" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [venue, amountIn, minOut, amountOut]);
      return { revert: null, logs: [{ address, topics: topics as Hex[], data }] };
    }
    if (fn === "topUp") {
      const [amount] = args as [bigint];
      if (amount > v.topUpDailyCap || v.topUpSpent + amount > v.topUpDailyCap) return { revert: "AgentVault: over top-up cap", logs: [] };
      const over = spend(v.topUpToken, amount);
      if (over) return { revert: over, logs: [] };
      v.topUpSpent += amount;
      return { revert: null, logs: [] };
    }
    return { revert: `AgentVault: ${fn} not in this fake`, logs: [] };
  }

  const evm: AgentEvm = {
    async send(agent: AgentKey, call) {
      const to = lower(call.to);
      const from = agent.address;
      const account = accounts.get(from);
      const txId = `${account?.accountId ?? "0.0.1"}-${clock}-${String(++txCounter).padStart(9, "0")}`;
      let fn: string;
      let args: readonly unknown[];
      let result: { revert: string | null; logs: EvmLog[] };
      if (to === lower(DEPLOYMENTS.erc8004Identity)) {
        const decoded = decodeFunctionData({ abi: ERC8004_IDENTITY_ABI, data: call.data });
        fn = decoded.functionName;
        args = decoded.args ?? [];
        const id = nextAgentId++;
        const topicsT = encodeEventTopics({ abi: ERC8004_IDENTITY_ABI, eventName: "Transfer", args: { from: "0x0000000000000000000000000000000000000000", to: from, tokenId: id } });
        result = { revert: null, logs: [{ address: to, topics: topicsT as Hex[], data: "0x" }] };
      } else if (vaults.has(to)) {
        const decoded = decodeFunctionData({ abi: AGENT_VAULT_ABI, data: call.data });
        fn = decoded.functionName;
        args = decoded.args ?? [];
        result = vaultTx(to, from, fn, args);
      } else {
        throw new Error(`no contract at ${to}`);
      }
      const outcome: EvmOutcome = {
        txId,
        hash: `0x${txCounter.toString(16).padStart(64, "0")}`,
        status: result.revert === null ? "success" : "reverted",
        revertReason: result.revert,
        logs: result.logs,
        feeTinybars: 1_234_567n,
      };
      sent.push({ from, to, fn, args, outcome });
      return outcome;
    },
  };

  const ordersTopic = "0.0.8001";
  topics.set(ordersTopic, []);

  function publishOrder(topicId: string, message: z.input<typeof OrderMessageSchema>): number {
    const list = topics.get(topicId) ?? [];
    topics.set(topicId, list);
    list.push({ sequenceNumber: list.length + 1, consensusTimestamp: ts(), payer: OWNER_ACCOUNT, bytes: encodeHcsMessage(OrderMessageSchema, message) });
    return list.length;
  }

  return {
    rules,
    rulesJson,
    vault,
    vaults,
    newVault,
    topics,
    accounts,
    admitted,
    sent,
    reads,
    hcs,
    evm,
    ordersTopic,
    publishOrder,
    admit: (key: string, role: string) => admitted.add(`${lower(key)}|${role}`),
    /** The owner sends HBAR to an EVM address: a hollow account appears. */
    fund: (address: string, tinybars: bigint, accountId: string) => accounts.set(lower(address), { accountId, balanceTinybars: tinybars }),
    setSupra: (price18: bigint) => {
      supraPrice = price18;
    },
    advance: (seconds: number) => {
      clock += seconds;
    },
    now: () => clock * 1000,
    topicMessages: (topicId: string) => topics.get(topicId) ?? [],
  };
}

export type FakeHedera = ReturnType<typeof fakeHedera>;
