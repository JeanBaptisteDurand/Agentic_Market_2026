/**
 * Running the data seller for real: the kit's machine (`createMachineFromEnv`, role `data-seller`:
 * funding line, ledger, admission, operator, ERC-8004 identity whose `agentWallet` is the machine's
 * account, its x402 `payTo`), the chain reads through the keyless relays, the AI summaries bought
 * with the skill base's `PlanBuyer`, the adaptive price, and the declared VM cost.
 */
import {
  createMachineFromEnv,
  machineRelays,
  scheduleCostLines,
  CostMeter,
  type Logger,
  type Machine,
  type MachineEnv,
} from "@am/enclave-kit";
import { tokenBalanceReader, type Address, type EthCall } from "@am/fleet-host";
import { createJsonRpcClient, createMirrorNodeClient, HEDERA_TESTNET_EXTERNAL, payToReadsFromChain, publicMachineUrl, type JsonRpcClient, type MirrorNodeClient } from "@am/sdk";
import { DailySpend, ENCLAVE_REGISTRY_ABI, PlanBuyer, type GateChainReads } from "@am/skill-base";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { decodeFunctionResult, encodeFunctionData, type Hex } from "viem";
import type { DataSellerEnv } from "./env.ts";
import { AdaptivePrice } from "./pricing.ts";
import { DATA_SELLER_ROLE, installDataSeller, SNAPSHOT_PATH, type DataSeller } from "./seller.ts";
import { SummaryService, type SummaryBuyer } from "./summary.ts";

const notUsed = (what: string) => async (): Promise<never> => {
  throw new Error(`${what} is not read by the data seller`);
};

/**
 * The reads `PlanBuyer` makes (I1 and I16: `isAdmitted`, `admissionOf`, the payTo reads), on chain.
 * The skill registry reads of `GateChainReads` are never made by the purchase: they refuse.
 */
export function summaryChainReads(options: { rpc: JsonRpcClient; mirror: MirrorNodeClient; enclaveRegistry: string }): GateChainReads {
  const { rpc } = options;
  return {
    ...payToReadsFromChain({ rpc, mirror: options.mirror, enclaveRegistry: options.enclaveRegistry, identityRegistry: HEDERA_TESTNET_EXTERNAL.erc8004.identity }),
    async admissionOf(address, role) {
      const data = encodeFunctionData({ abi: ENCLAVE_REGISTRY_ABI, functionName: "admissionOf", args: [address as Hex, role] });
      const raw = await rpc.ethCall({ to: options.enclaveRegistry, data });
      const a = decodeFunctionResult({ abi: ENCLAVE_REGISTRY_ABI, functionName: "admissionOf", data: raw }) as { hpkeKey: Hex; expiresAt: bigint };
      if (/^0x0{64}$/.test(a.hpkeKey)) return null;
      return { hpkeKey: a.hpkeKey.toLowerCase() as Hex, expiresAt: Number(a.expiresAt) };
    },
    skill: notUsed("SkillRegistry"),
    operatorOf: notUsed("operatorOf"),
    platform: notUsed("the platform"),
    accountIdOf: notUsed("accountIdOf"),
  };
}

/** Its page on our site (how to buy a snapshot), named in its ERC-8004 file as `web`. */
export const DATA_SELLER_SITE_PAGE = "/data-seller";

/**
 * The services of its ERC-8004 registration file (`/.well-known/agent-registration.json`): its
 * public URL's paid route (`x402`: `GET <PUBLIC_URL>/v1/snapshot`), its sealed route, its proof,
 * and its page on our site. The agentURI it registers is `<PUBLIC_URL>/.well-known/agent-registration.json`,
 * so the URL is on chain too (the kit's ERC-8004 step).
 */
export function dataSellerServices(publicUrl: string | null, siteUrl: string | null): Array<{ name: string; endpoint: string }> {
  const machine = publicUrl?.replace(/\/+$/, "") || null;
  const site = siteUrl?.replace(/\/+$/, "") || null;
  return [
    ...(machine
      ? [
          { name: "x402", endpoint: `${machine}${SNAPSHOT_PATH}` },
          { name: "x402-sealed", endpoint: `${machine}/sealed/v1` },
          { name: "tee-attestation", endpoint: `${machine}/attestation` },
        ]
      : []),
    ...(site ? [{ name: "web", endpoint: `${site}${DATA_SELLER_SITE_PAGE}` }] : []),
  ];
}

export type DataSellerMachine = { machine: Machine; seller: DataSeller; pricing: AdaptivePrice; summary: SummaryService; costs: { stop(): void } };

export async function createDataSellerFromEnv(env: MachineEnv, ds: DataSellerEnv, log: Logger): Promise<DataSellerMachine> {
  if (!env.ENCLAVE_REGISTRY) throw new Error("ENCLAVE_REGISTRY is not set: the data seller is never admitted without it");
  const publicUrl = env.PUBLIC_URL?.replace(/\/+$/, "") ?? null;
  // Discovery reads it from its machine-proof message and its ERC-8004 agentURI: only a public
  // https URL (sdk `publicMachineUrl`) is listed by the indexer and the discovery files.
  if (publicUrl !== null && publicMachineUrl(publicUrl) === null) {
    log.warn("data-seller.config", { reason: "PUBLIC_URL is not a public https URL: the indexer and the discovery files will not list it" });
  }
  const machine = await createMachineFromEnv(
    {
      role: DATA_SELLER_ROLE,
      identity: {
        name: "Hedera DeFi snapshot (data seller)",
        description:
          "Sells a signed Hedera testnet DeFi snapshot to other agents in x402 (Circle USDC): Chainlink and Supra HBAR/USD with their age, SaucerSwap V1 and V2 quotes, the pool-vs-market and V1-V2 gaps. Runs in an Intel TDX machine admitted on Hedera, pays for its own AI summaries, and writes every sale and cost on its HCS ledger. Data, not advice.",
        services: dataSellerServices(publicUrl, ds.SITE_URL ?? null),
      },
      maxInFlightPerPayer: 5,
      requestTimeoutMs: 60_000,
    },
    env,
    log,
  );
  const rpc = createJsonRpcClient({ relays: machineRelays(env) });
  const mirror = createMirrorNodeClient({ baseUrl: env.MIRROR_NODE_URL });
  const ethCall: EthCall = (call) => rpc.ethCall(call);
  const usdcOf = tokenBalanceReader(ethCall, HEDERA_TESTNET_EXTERNAL.usdc.address as Address);
  const pricing = new AdaptivePrice({
    policy: { base: ds.SNAPSHOT_PRICE, step: ds.PRICE_STEP, cap: ds.PRICE_CAP, floor: ds.BALANCE_FLOOR, stopBelow: ds.STOP_BELOW ?? null },
    balanceOf: () => usdcOf(machine.keys.address as Address),
    log,
  });

  let buyer: SummaryBuyer | null = null;
  if (ds.GATEWAY_URL) {
    const keys = machine.keys;
    let scheme: ExactHederaScheme | null = null;
    buyer = new PlanBuyer({
      gatewayUrl: ds.GATEWAY_URL,
      reads: summaryChainReads({ rpc, mirror, enclaveRegistry: env.ENCLAVE_REGISTRY }),
      // the machine's own account pays; its key stays in memory (the Hedera SDK signs with it)
      scheme: () => {
        const account = machine.state.account;
        if (account === null) throw new Error("the machine's account is not funded yet");
        scheme ??= new ExactHederaScheme(createClientHederaSigner(account, PrivateKey.fromBytesECDSA(keys.privateKeyBytesForHederaSdk()), { network: "hedera:testnet" }));
        return scheme;
      },
      machineAddress: keys.address,
      price: ds.SUMMARY_PRICE,
      daily: new DailySpend(ds.AI_DAILY_CAP),
      log,
    });
  } else {
    log.warn("data-seller.config", { reason: "GATEWAY_URL is not set: summaries are built from the numbers" });
  }
  const summary = new SummaryService({
    buyer,
    model: ds.SUMMARY_MODEL,
    windowMs: ds.SUMMARY_WINDOW_MS,
    canAfford: () => pricing.canPay(ds.SUMMARY_PRICE),
    ledger: machine.ledger,
    log,
  });
  const seller = installDataSeller({
    machine,
    ethCall,
    limits: { readTimeoutMs: ds.READ_TIMEOUT_MS, chainlinkMaxAgeSeconds: ds.CHAINLINK_MAX_AGE_S, supraMaxAgeSeconds: ds.SUPRA_MAX_AGE_S },
    summary,
    pricing,
    log,
  });
  const costs = scheduleCostLines({ ledger: machine.ledger, meter: new CostMeter(), fixed: [{ vendor: "phala", microUsdPerDay: env.VM_COST_MICRO_USD_PER_DAY }], periodMs: ds.COSTS_FLUSH_MS });
  return { machine, seller, pricing, summary, costs };
}
