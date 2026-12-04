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
  swapPathV1,
  swapPathV2,
  swapRouteMinRate,
  toLongZeroAddress,
  type AssembleResult,
  type VaultRules,
} from "@am/sdk";
import { PrivateKey } from "@hiero-ledger/sdk";
import { bytesToHex, decodeFunctionData, encodeAbiParameters, encodeEventTopics, parseAbi, type Hex } from "viem";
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
import { launchAuthMessage, type OwnerAccountKey } from "../src/host/launchAuth.ts";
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
/** The owner account's key (a fixed test scalar, never a real key): the mirror node shows its public key. */
export const OWNER_KEY = PrivateKey.fromStringECDSA("5e".repeat(32));

/** A launch body signed as the owner's MCP signs it (`auth`): for `host`, valid `validFor` seconds. */
export function signedLaunch<T extends Record<string, unknown>>(body: T, host: string, nowSeconds: number, options: { key?: PrivateKey; validFor?: number } = {}): T & { auth: { v: 1; host: string; expiresAt: number; signature: Hex } } {
  const expiresAt = nowSeconds + (options.validFor ?? 300);
  const signature = bytesToHex((options.key ?? OWNER_KEY).sign(launchAuthMessage(body, host, expiresAt)));
  return { ...body, auth: { v: 1, host: host.toLowerCase(), expiresAt, signature } };
}

/** The two Smart DCA+ routes: SaucerSwap USDC -> WHBAR on the V2 pool at 0.3 % and on the V1 pair. */
export const DEMO_SWAP_ROUTES = [
  { venue: "V2" as const, path: swapPathV2(["0.0.5449", "0.0.15058"], [3000]) },
  { venue: "V1" as const, path: swapPathV1(["0.0.5449", "0.0.15058"]) },
];

/** The demo rules of spec S6 § 2: 0.50 per trade, 2.00 a day, 0.40 of top-up a day, both routes. */
export function demoRules(endsAt = NOW + 7 * 86_400, extra: { softLimit?: number; swapRoutes?: ReadonlyArray<{ venue: "V2" | "V1"; path: string; minRate?: bigint }> } = {}): VaultRules {
  return buildVaultRules({
    template: "smart-dca-plus",
    tokens: [
      { token: "0.0.5449", dailyCap: 2_000_000, maxPerOp: 500_000, ...(extra.softLimit !== undefined ? { softLimit: extra.softLimit } : {}) },
      { token: "0.0.429274", dailyCap: 400_000, maxPerOp: 400_000 },
    ],
    topUpToken: "0.0.429274",
    topUpDailyCap: 400_000,
    recipients: [],
    routerV2: "0.0.1414040",
    routerV1: "0.0.19264",
    endsAt,
    swapRoutes: extra.swapRoutes ?? DEMO_SWAP_ROUTES,
  });
}

/** `AgentVault.routeKey` stand-in for the fake: venue number and lowercase path. */
export const routeKeyOf = (venue: number, path: string): string => `${venue}|${path.toLowerCase()}`;

/** A large request (P2, I18) as the fake vault keeps it. */
export type FakeRequest = {
  action: number;
  token: Address;
  to: Address;
  amount: bigint;
  requestedAt: number;
  approvedUntil: number;
  executed: boolean;
  /** For a swap: venue, path and minimum output (the contract keeps their hash). */
  terms: string;
  agent: Address;
};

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
  /** Allowed swap routes (`routeKeyOf`) → minRate. */
  routes: Map<string, bigint>;
  softLimits: Map<Address, bigint>;
  requests: FakeRequest[];
  pendingSwap: bigint;
};

/** The fake vault's state from rules (what `createVault` + `initialize` set). */
export function vaultFromRules(r: VaultRules, owner: Address, policy: Hex): FakeVault {
  return {
    owner,
    agent: "0x0000000000000000000000000000000000000000",
    guardian: lower(r.guardian),
    paused: false,
    killed: false,
    endsAt: r.endsAt,
    policy,
    limits: new Map(r.tokens.map((t) => [lower(t.token), { dailyCap: BigInt(t.dailyCap), maxPerOp: BigInt(t.maxPerOp) }])),
    spent: new Map(),
    topUpToken: lower(r.topUpToken),
    topUpDailyCap: BigInt(r.topUpDailyCap),
    topUpSpent: 0n,
    routes: new Map(r.swapRoutes.map((route) => [routeKeyOf(route.venue === "V2" ? 0 : 1, route.path), swapRouteMinRate(route)])),
    softLimits: new Map(r.tokens.filter((t) => (t.softLimit ?? 0) > 0).map((t) => [lower(t.token), BigInt(t.softLimit!)])),
    requests: [],
    pendingSwap: 0n,
  };
}

export function fakeHedera(options: { rules?: VaultRules; chainlinkUsd?: bigint; supraUsd18?: bigint; admitted?: boolean } = {}) {
  let clock = NOW;
  let txCounter = 0;
  let topicCounter = 9000;
  const rules = options.rules ?? demoRules();
  const rulesJson = canonicalRulesJson(rules);
  const vaults = new Map<Address, FakeVault>();
  const newVault = (address: Address, r: VaultRules, owner = OWNER): FakeVault => {
    const v = vaultFromRules(r, owner, rulesHash(r));
    vaults.set(address, v);
    return v;
  };
  const vault = newVault(VAULT, rules);
  const topics = new Map<string, TopicMessage[]>();
  const accounts = new Map<string, { accountId: string; balanceTinybars: bigint }>();
  /** The mirror node's account keys (`ownerKey`); the owner's ECDSA key, its alias = OWNER. */
  const ownerKeys = new Map<string, OwnerAccountKey>([[OWNER_ACCOUNT, { keyType: "ecdsa", publicKey: OWNER_KEY.publicKey.toStringRaw(), evmAddress: OWNER }]]);
  const keyReads = { count: 0 };
  const admitted = new Set<string>();
  let nextAgentId = 212n;
  const chainlink = { price: options.chainlinkUsd ?? 5_036_552n, count: 2400 };
  let supraPrice = options.supraUsd18 ?? 50_500_000_000_000_000n;
  let mirrorDown = false;
  /** The two pools: WHBAR base units out per 1 USDC (1e6 base units) in, on V2 and V1 (test S9). */
  const poolRates = { v2: 42_380_807n, v1: 39_469_369n };
  /** Vault functions whose receipts come back without logs (a receipt read that lost them). */
  const logsDropped = new Set<string>();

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
        swapRouteOf: (venue: number, path: string) => {
          const minRate = v().routes.get(routeKeyOf(venue, path));
          return [minRate !== undefined, minRate ?? 0n];
        },
        softLimitOf: (token: string) => v().softLimits.get(lower(token)) ?? 0n,
        requestOf: (id: bigint) => {
          const r = v().requests[Number(id) - 1];
          const zero = "0x0000000000000000000000000000000000000000";
          return r === undefined
            ? { action: 0, token: zero, to: zero, amount: 0n, requestedAt: 0n, approvedUntil: 0n, executed: false, terms: `0x${"00".repeat(32)}`, agent: zero }
            : { ...r, requestedAt: BigInt(r.requestedAt), approvedUntil: BigInt(r.approvedUntil), terms: `0x${"00".repeat(32)}` };
        },
        pendingRequestOf: (action: number) => (action === 2 ? v().pendingSwap : 0n),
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

  // The owner's Circle USDC: what `topUp`'s transferFrom can pull (HIP-336 allowance to each vault, balance).
  const ownerUsdc = { balance: 100_000_000n, allowances: new Map<Address, bigint>() };
  const allowanceOf = (vaultAddress: Address) => ownerUsdc.allowances.get(lower(vaultAddress)) ?? 10_000_000n;

  const contracts = () => {
    const all: Record<string, { abi: never; functions: Record<string, (...args: never[]) => unknown> }> = {
      [CIRCLE_USDC]: {
        abi: parseAbi(["function allowance(address owner, address spender) view returns (uint256)", "function balanceOf(address account) view returns (uint256)"]) as never,
        functions: {
          allowance: (owner: string, spender: string) => (lower(owner) === OWNER ? allowanceOf(lower(spender)) : 0n),
          balanceOf: (account: string) => (lower(account) === OWNER ? ownerUsdc.balance : 0n),
        },
      },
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
        functions: { quoteExactInput: (_path: string, amountIn: bigint) => [(amountIn * poolRates.v2) / 1_000_000n, [], [], 0n] },
      },
      [DEPLOYMENTS.routerV1]: {
        abi: SAUCERSWAP_ROUTER_V1_ABI as never,
        functions: { getAmountsOut: (amountIn: bigint) => [amountIn, (amountIn * poolRates.v1) / 1_000_000n] },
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
    async ownerKey(accountId) {
      keyReads.count += 1;
      if (mirrorDown) throw new Error("mirror node unreachable (network error)");
      return ownerKeys.get(accountId) ?? null;
    },
    async hasLog(contract, topic0) {
      if (mirrorDown) throw new Error("mirror node unreachable (network error)");
      return sent.some((s) => s.outcome.logs.some((l) => lower(l.address) === lower(contract) && l.topics[0]?.toLowerCase() === topic0.toLowerCase()));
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
    // As AgentVault._checkSwap: an allowed route, a non-zero minimum at or above its floor.
    const checkSwap = (amountIn: bigint, minOut: bigint, path: Hex, venue: number): string | null => {
      const minRate = v.routes.get(routeKeyOf(venue, path));
      if (minRate === undefined) return "AgentVault: swap route not allowed";
      if (minOut === 0n || minOut < (amountIn * minRate) / 10n ** 18n) return "AgentVault: minimum output too low";
      return null;
    };
    if (fn === "requestLargeSwap") {
      const [amountIn, minOut, path, venue] = args as [bigint, bigint, Hex, number];
      const bad = checkSwap(amountIn, minOut, path, venue);
      if (bad) return { revert: bad, logs: [] };
      const tokenIn = lower(`0x${path.slice(2, 42)}`);
      v.requests.push({ action: 2, token: tokenIn, to: lower(DEPLOYMENTS.routerV1), amount: amountIn, requestedAt: clock, approvedUntil: 0, executed: false, terms: `${venue}|${path.toLowerCase()}|${minOut}`, agent: from });
      const id = BigInt(v.requests.length);
      v.pendingSwap = id;
      const topics = encodeEventTopics({ abi: AGENT_VAULT_ABI, eventName: "LargeSwapRequested", args: { id } });
      const data = encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }, { type: "uint256" }], [venue, path, minOut]);
      return { revert: null, logs: [{ address, topics: topics as Hex[], data }] };
    }
    if (fn === "swap") {
      const [amountIn, minOut, path, venue] = args as [bigint, bigint, Hex, number];
      const tokenIn = lower(`0x${path.slice(2, 42)}`);
      const bad = checkSwap(amountIn, minOut, path, venue);
      if (bad) return { revert: bad, logs: [] };
      const over = spend(tokenIn, amountIn);
      if (over) return { revert: over, logs: [] };
      const soft = v.softLimits.get(tokenIn) ?? 0n;
      if (soft !== 0n && amountIn > soft) {
        const terms = `${venue}|${path.toLowerCase()}|${minOut}`;
        const r = v.requests.find((q) => q.terms === terms && q.amount === amountIn && q.agent === from && !q.executed && clock <= q.approvedUntil);
        if (!r) return { revert: "AgentVault: above the soft limit without the owner's approval", logs: [] };
        r.executed = true;
      }
      const amountOut = venue === 0 ? (amountIn * poolRates.v2) / 1_000_000n : (amountIn * poolRates.v1) / 1_000_000n;
      if (amountOut < minOut) return { revert: "Too little received", logs: [] };
      const topics = encodeEventTopics({ abi: AGENT_VAULT_ABI, eventName: "Swapped", args: { agent: from, tokenIn, tokenOut: WHBAR_ADDRESS } });
      const data = encodeAbiParameters([{ type: "uint8" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [venue, amountIn, minOut, amountOut]);
      return { revert: null, logs: [{ address, topics: topics as Hex[], data }] };
    }
    if (fn === "topUp") {
      const [amount] = args as [bigint];
      if (amount > v.topUpDailyCap || v.topUpSpent + amount > v.topUpDailyCap) return { revert: "AgentVault: over top-up cap", logs: [] };
      // transferFrom(owner, agent): HTS refuses above the allowance or the balance (checked first: a revert changes nothing).
      if (amount > allowanceOf(address) || amount > ownerUsdc.balance) return { revert: "SPENDER_DOES_NOT_HAVE_ALLOWANCE", logs: [] };
      const over = spend(v.topUpToken, amount);
      if (over) return { revert: over, logs: [] };
      ownerUsdc.allowances.set(lower(address), allowanceOf(address) - amount);
      ownerUsdc.balance -= amount;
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
        logs: logsDropped.has(fn) ? [] : result.logs,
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
    ownerKeys,
    keyReads,
    admitted,
    sent,
    reads,
    ownerUsdc,
    hcs,
    evm,
    ordersTopic,
    publishOrder,
    admit: (key: string, role: string) => admitted.add(`${lower(key)}|${role}`),
    /** The owner approves request `id` of a vault (`AgentVault.approve`): 30 minutes to use it. */
    approve(id: bigint, address: Address = VAULT) {
      const v = vaults.get(address)!;
      const r = v.requests[Number(id) - 1]!;
      if (v.pendingSwap !== id || clock > r.requestedAt + 3600 || r.agent !== v.agent) throw new Error("AgentVault: approve refused");
      r.approvedUntil = clock + 1800;
    },
    /** The owner sends HBAR to an EVM address: a hollow account appears. */
    fund: (address: string, tinybars: bigint, accountId: string) => accounts.set(lower(address), { accountId, balanceTinybars: tinybars }),
    /** Moves the two pools (WHBAR base units per 1 USDC in): a quote and a swap both follow. */
    setPoolRates: (v2: bigint, v1: bigint) => {
      poolRates.v2 = v2;
      poolRates.v1 = v1;
    },
    setSupra: (price18: bigint) => {
      supraPrice = price18;
    },
    /** The latest Chainlink round's price (8 decimals); the last 10 rounds move with it. */
    setChainlink: (price8: bigint) => {
      chainlink.price = price8;
    },
    /** The receipts of vault function `fn` come back without their logs (or with them again). */
    dropReceiptLogs: (fn: string, dropped = true) => {
      if (dropped) logsDropped.add(fn);
      else logsDropped.delete(fn);
    },
    /** The mirror node's contract logs fail (`hasLog` throws). */
    setMirrorDown: (down: boolean) => {
      mirrorDown = down;
    },
    advance: (seconds: number) => {
      clock += seconds;
    },
    now: () => clock * 1000,
    topicMessages: (topicId: string) => topics.get(topicId) ?? [],
  };
}

export type FakeHedera = ReturnType<typeof fakeHedera>;
