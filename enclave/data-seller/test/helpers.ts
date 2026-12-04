/**
 * Offline doubles for the data seller's tests: the chain (`eth_call` on the oracles and the
 * venues), the inference gateway (a kit machine of role `inference`), its chain reads (I1, I16), an
 * x402 client that signs nothing real, and the data seller's own machine.
 */
import { silentLogger, type Price, type SealedRoute } from "@am/enclave-kit";
import { createTestMachine, type TestMachine } from "@am/enclave-kit/testing";
import { CHAINLINK_AGGREGATOR_ABI, SAUCERSWAP_QUOTER_V2_ABI, SAUCERSWAP_ROUTER_V1_ABI, SUPRA_PUSH_ABI, type Address, type EthCall } from "@am/fleet-host";
import { DailySpend, PlanBuyer, type GateChainReads } from "@am/skill-base";
import type { PaymentRequirements, SchemeNetworkClient } from "@x402/core/types";
import { JsonRpcError, RelayUnavailableError } from "@am/sdk";
import { decodeFunctionData, encodeFunctionResult, type Abi, type Hex } from "viem";
import { afterEach } from "vitest";
import { AdaptivePrice, type PricePolicy } from "../src/pricing.ts";
import { installDataSeller } from "../src/seller.ts";
import { TESTNET_SOURCES } from "../src/snapshot.ts";
import { SummaryService, type SummaryBuyer } from "../src/summary.ts";

/** 2026-12-04 10:00:00 UTC. */
export const T0 = Date.parse("2026-12-04T10:00:00Z");

export function clock(start = T0) {
  const self = { t: start, now: () => self.t, advance: (ms: number) => void (self.t += ms) };
  return self;
}

// ---------------------------------------------------------------- the chain

/** "revert": the relay answers a JSON-RPC error (as the sdk throws it); "down": no relay answers; "hang": no answer at all. */
export type OracleRead = { price: bigint; updatedAt: number } | "revert" | "down" | "hang";
export type QuoteRead = bigint | "revert" | "down" | "hang";

function failRead(r: "revert" | "down"): never {
  if (r === "revert") throw new JsonRpcError("execution reverted", 3, "0x");
  throw new RelayUnavailableError([{ relay: "hashio", reason: "HTTP 503" }]);
}

export type ChainState = {
  /** Chainlink answer with 8 decimals. */
  chainlink: OracleRead;
  /** Supra price with 18 decimals, time in ms in the contract. */
  supra: OracleRead;
  /** WHBAR out (8 decimals) for 1 test USDC. */
  v2: QuoteRead;
  v1: QuoteRead;
};

/** The testnet of 2/12 (test S9): HBAR ≈ 0.0502 $, the pools ≈ 2.35 test USDC per HBAR (V2), V1 7.4 % apart. */
export function testnetState(nowMs: number): ChainState {
  const s = Math.floor(nowMs / 1000);
  return {
    chainlink: { price: 5_020_000n, updatedAt: s - 240 },
    supra: { price: 50_095_000_000_000_000n, updatedAt: s - 600 },
    v2: 42_553_191n, // 0.42553191 HBAR for 1 test USDC: 2.35 USDC per HBAR
    v1: 39_400_000n,
  };
}

const hang = () => new Promise<never>(() => {});

/** `hold()`: every read made from now waits (counted at once) until the returned release is called. */
export function fakeChain(state: ChainState): EthCall & { calls: string[]; hold(): () => void } {
  const calls: string[] = [];
  let held: Promise<void> | null = null;
  const contracts: Record<string, { abi: Abi; fn: (name: string, args: readonly unknown[]) => unknown }> = {
    [TESTNET_SOURCES.chainlinkHbarUsd.toLowerCase()]: {
      abi: CHAINLINK_AGGREGATOR_ABI,
      fn: () => {
        const r = state.chainlink;
        if (r === "revert" || r === "down") failRead(r);
        if (r === "hang") return hang();
        return [7n, r.price, BigInt(r.updatedAt), BigInt(r.updatedAt), 7n];
      },
    },
    [TESTNET_SOURCES.supraPush.toLowerCase()]: {
      abi: SUPRA_PUSH_ABI,
      fn: () => {
        const r = state.supra;
        if (r === "revert" || r === "down") failRead(r);
        if (r === "hang") return hang();
        return [1n, 18n, BigInt(r.updatedAt) * 1000n, r.price];
      },
    },
    [TESTNET_SOURCES.quoterV2.toLowerCase()]: {
      abi: SAUCERSWAP_QUOTER_V2_ABI,
      fn: () => {
        const r = state.v2;
        if (r === "revert" || r === "down") failRead(r);
        if (r === "hang") return hang();
        return [r, [], [], 100_000n];
      },
    },
    [TESTNET_SOURCES.routerV1.toLowerCase()]: {
      abi: SAUCERSWAP_ROUTER_V1_ABI,
      fn: () => {
        const r = state.v1;
        if (r === "revert" || r === "down") failRead(r);
        if (r === "hang") return hang();
        return [1_000_000n, r];
      },
    },
  };
  const call = async ({ to, data }: { to: Address; data: Hex }): Promise<Hex> => {
    const contract = contracts[to.toLowerCase()];
    if (!contract) throw new Error(`no contract at ${to}`);
    const { functionName, args } = decodeFunctionData({ abi: contract.abi, data });
    calls.push(functionName);
    if (held !== null) await held;
    const result = await contract.fn(functionName, (args ?? []) as readonly unknown[]);
    return encodeFunctionResult({ abi: contract.abi, functionName, result } as never) as Hex;
  };
  const hold = (): (() => void) => {
    let release = () => {};
    held = new Promise<void>((resolve) => {
      release = () => {
        held = null;
        resolve();
      };
    });
    return release;
  };
  return Object.assign(call, { calls, hold });
}

// ---------------------------------------------------------------- the gateway

/** The payer the mock gateway knows (its payer directory): the data seller, in these tests. */
export const SELLER_AS_PAYER = { account: "0.0.8001", address: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4" } as const;

const machines: TestMachine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.machine.stop();
});

/** The inference gateway, offline: a kit machine of role `inference` selling one chat completion. */
export async function mockGateway(answer: string | (() => string), amount = 15_000n) {
  const t = await createTestMachine({ role: "inference" });
  machines.push(t);
  const calls: unknown[] = [];
  const price: Price = { amount, resource: "https://gateway.example/sealed/v1", description: "one call", discovery: { input: {}, inputSchema: { type: "object" } } };
  const route: SealedRoute = {
    price: () => price,
    async handle(request) {
      calls.push(request.body);
      return { status: 200, body: { object: "chat.completion", choices: [{ message: { role: "assistant", content: typeof answer === "string" ? answer : answer() } }] } };
    },
  };
  t.machine.sealedRoute("/v1/chat/completions", route);
  await t.boot();
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => t.machine.app.request(new URL(String(url)).pathname, init)) as typeof globalThis.fetch;
  return { gateway: t, calls, fetch, account: t.machine.state.account!, address: t.machine.keys.address, hpke: t.machine.keys.hpkePublicKey };
}

type Gateway = Awaited<ReturnType<typeof mockGateway>>;

/** The chain as the purchase reads it: the gateway admitted for `inference`, its agent wallet. */
export function gatewayReads(g: Gateway, options: { agentWallet?: string; admitted?: boolean; payToAccount?: string } = {}): GateChainReads {
  const accounts: Record<string, string> = { [g.address.toLowerCase()]: options.payToAccount ?? g.account };
  const no = async (): Promise<never> => {
    throw new Error("not read");
  };
  return {
    async isAdmitted(address) {
      return options.admitted !== false && address.toLowerCase() === g.address.toLowerCase();
    },
    async admissionOf(address) {
      return address.toLowerCase() === g.address.toLowerCase() ? { hpkeKey: g.hpke, expiresAt: 4_000_000_000 } : null;
    },
    async evmAddressOf(accountId) {
      return Object.entries(accounts).find(([, id]) => id === accountId)?.[0] ?? null;
    },
    async agentWalletOf() {
      return options.agentWallet ?? g.address.toLowerCase();
    },
    skill: no,
    operatorOf: no,
    platform: no,
    accountIdOf: no,
  };
}

/** A Hedera `exact` client that signs nothing real: it counts how often it was asked to sign. */
export function countingScheme(): SchemeNetworkClient & { signed: PaymentRequirements[] } {
  const self = {
    scheme: "exact",
    signed: [] as PaymentRequirements[],
    async createPaymentPayload(x402Version: number, requirements: PaymentRequirements) {
      self.signed.push(requirements);
      return { x402Version, payload: { transaction: "mock-ok", payer: SELLER_AS_PAYER.account, nonce: self.signed.length } };
    },
  };
  return self;
}

export function summaryBuyer(g: Gateway, options: { reads?: GateChainReads; dailyCap?: bigint; now?: () => number } = {}) {
  const scheme = countingScheme();
  const buyer = new PlanBuyer({
    gatewayUrl: "https://gateway.example",
    reads: options.reads ?? gatewayReads(g),
    scheme: () => scheme,
    machineAddress: SELLER_AS_PAYER.address,
    price: 15_000n,
    daily: new DailySpend(options.dailyCap ?? 360_000n, options.now),
    log: silentLogger,
    fetch: g.fetch,
    ...(options.now ? { now: options.now } : {}),
  });
  return { buyer, scheme };
}

// ---------------------------------------------------------------- the data seller

export async function sellerMachine(options: {
  chain?: ChainState;
  buyer?: SummaryBuyer | null;
  policy?: Partial<PricePolicy>;
  balance?: { value: bigint | "fail" };
  now?: ReturnType<typeof clock>;
  windowMs?: number;
  /** One relay read at most (ms); 200 by default here. */
  readTimeoutMs?: number;
} = {}) {
  const c = options.now ?? clock();
  const t = await createTestMachine({ role: "data-seller", now: c.now });
  machines.push(t);
  const state = options.chain ?? testnetState(c.t);
  const chain = fakeChain(state);
  const balance = options.balance ?? { value: 1_000_000n };
  const pricing = new AdaptivePrice({
    policy: { base: 20_000n, step: 5_000n, cap: 50_000n, floor: 15_000n, stopBelow: null, ...options.policy },
    balanceOf: async () => {
      if (balance.value === "fail") throw new Error("relay down");
      return balance.value;
    },
    log: silentLogger,
    now: c.now,
  });
  const summary = new SummaryService({
    buyer: options.buyer ?? null,
    ...(options.windowMs === undefined ? {} : { windowMs: options.windowMs }),
    canAfford: () => pricing.canPay(15_000n),
    ledger: t.machine.ledger,
    log: silentLogger,
    now: c.now,
  });
  const seller = installDataSeller({ machine: t.machine, ethCall: chain, summary, pricing, log: silentLogger, now: c.now, limits: { readTimeoutMs: options.readTimeoutMs ?? 200 } });
  await t.boot();
  return { ...t, seller, pricing, summary, chain, state, balance, clock: c };
}
