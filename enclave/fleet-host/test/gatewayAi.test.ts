/**
 * The agent's AI decision against a fake gateway built on the real kit (`Machine`, its sealed
 * endpoint, x402 gate, receipts) and the real gateway code (`installGateway`), with a fake model
 * provider and a fake facilitator. The agent's side is the real one: the workstation's I1 check,
 * the x402 payer with its I16 hook, and the agent's own x402 signer (a real Hedera transfer signed
 * with the in-memory key). Nothing touches a network.
 */
import { createLogger, createMachineKeys, createMockAttester, CostMeter, Machine, PaymentGate, type MachineKeys } from "@am/enclave-kit";
import { createMockAdmission, createMockErc8004, createMockFacilitator, createMockHedera, createMockPayers, createMockRegistryOperator } from "@am/enclave-kit/testing";
import { CreditBook, installGateway, ProviderGuard, type ProviderSession, type ProviderVerifier } from "@am/gateway";
import type { ChainReads } from "@am/cli/gateway-client";
import { PublicKey, Transaction, TransferTransaction } from "@hiero-ledger/sdk";
import { hexToBytes, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiAgentContext, AiDecisionRequest } from "../src/host/ai.ts";
import { agentKeyFromAccount, type AgentKey } from "../src/host/agentKey.ts";
import { createAgentX402Signer } from "../src/host/agentX402.ts";
import { AI_DECISION_MAX_TOKENS, createGatewayAiDecider, DEFAULT_TOP_UP } from "../src/host/gatewayAi.ts";

const GATEWAY_URL = "https://gateway.example";
const AGENT_ACCOUNT = "0.0.9001";
const OTHER_ACCOUNT = "0.0.9002";
const OTHER_ADDRESS = "0x1111111111111111111111111111111111111111";
const ANSWER = '{"buy": true, "amount": "0.30", "reason": "Price is under its 7-day average."}';

const REQUEST: AiDecisionRequest = {
  templateId: "smart-dca-plus",
  proposal: "Price 3.1% below its 7-day average.",
  facts: { chainlinkPrice: "0.0503", average7d: "0.0519" },
  bounds: { maxAmount: 500_000n, minAmount: 10_000n },
};

/** RedPill behind a fake ACI check: every answer is `ANSWER`, with a receipt id. */
function fakeProvider() {
  const self = {
    calls: 0,
    /** The JSON bodies the provider got (what the gateway forwards upstream). */
    bodies: [] as Array<Record<string, unknown>>,
    /** What it answers: a reasoning model that used its whole bound answers content "" with finish_reason "length". */
    content: ANSWER,
    finishReason: "stop",
    failing: null as string | null,
    async verify(): Promise<{ ok: true; session: ProviderSession } | { ok: false; reason: string }> {
      if (self.failing) return { ok: false, reason: self.failing };
      const verifiedAt = Date.now();
      return {
        ok: true,
        session: {
          check: { provider: "redpill", verifiedAt, expiresAt: verifiedAt + 3_600_000, reportHash: keccak256(toBytes("report")), composeHash: "ab".repeat(32), verdict: "VERIFIED (4 pass)" },
          async fetch(_input: unknown, init?: { body?: unknown }) {
            self.calls++;
            if (typeof init?.body === "string") self.bodies.push(JSON.parse(init.body) as Record<string, unknown>);
            const body = { id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: self.content }, finish_reason: self.finishReason }], usage: { prompt_tokens: 300, completion_tokens: 40 } };
            return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", "x-receipt-id": `rcpt-${self.calls}` } });
          },
          async verifyReceipt() {
            return { ok: true, detail: "VERIFIED" };
          },
        },
      };
    },
  };
  return self satisfies ProviderVerifier;
}

type World = Awaited<ReturnType<typeof world>>;
const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

async function world() {
  const agentAccount = privateKeyToAccount(keccak256(toBytes("gateway ai test: agent")));
  const agent: AgentKey = agentKeyFromAccount(agentAccount);
  const keys: MachineKeys = await createMachineKeys();
  const log = createLogger({ sink: () => {} });
  // The facilitator names the payer by its account, and checks the agent really signed the transfer.
  const facilitator = createMockFacilitator();
  const signedBy: boolean[] = [];
  const facilitatorPayer = { value: AGENT_ACCOUNT };
  facilitator.verify = async (payload) => {
    facilitator.verified.push(payload);
    const tx = Transaction.fromBytes(Buffer.from(String((payload.payload as { transaction?: unknown }).transaction), "base64"));
    signedBy.push(tx instanceof TransferTransaction && PublicKey.fromBytesECDSA(hexToBytes(agent.publicKeyCompressed)).verifyTransaction(tx));
    return { isValid: true, payer: facilitatorPayer.value };
  };
  const hedera = createMockHedera();
  // A lying gateway (H4): its 402 names another account as payTo, its /attestation another identity.
  const lie = { payTo: null as string | null, agentId: null as string | null };
  let machine: Machine | null = null;
  machine = await Machine.create(
    {
      role: "inference",
      imageVersion: "0.1.0-test",
      publicUrl: GATEWAY_URL,
      enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
      identity: { name: "test gateway", description: "A gateway in a test.", services: [] },
      pollMs: { funding: 5, admission: 5, retry: 5 },
    },
    {
      keys,
      attester: createMockAttester(),
      hedera,
      admission: createMockAdmission(true),
      erc8004: createMockErc8004({ owner: keys.address }),
      registry: createMockRegistryOperator(),
      payments: new PaymentGate({ facilitators: [facilitator], payTo: () => lie.payTo ?? machine?.payTo ?? null, log }),
      payers: createMockPayers({ [AGENT_ACCOUNT]: agent.address, [OTHER_ACCOUNT]: OTHER_ADDRESS }),
      log,
    },
  );
  machines.push(machine);
  const provider = fakeProvider();
  const guard = new ProviderGuard({ verifier: provider, retryMs: 0 });
  installGateway({ machine, guard, credits: new CreditBook({ machine: keys.address, signer: keys.account }), costs: new CostMeter(), log, upstream: { baseURL: "https://api.redpill.ai/v1", apiKey: "rp-test-key-not-real" } });
  await machine.start();
  const gateway = machine;

  // The chain: the gateway's key admitted for inference, its ERC-8004 wallet (212 is the mock's first id).
  // `otherAdmitted`: another inference machine (OTHER_ACCOUNT, identity 999) is admitted too.
  const chainState = { admitted: true, agentWallet: keys.address as string, otherAdmitted: false };
  const chain: ChainReads = {
    chainId: async () => 296,
    isAdmitted: async (address, role) =>
      role === "inference" && ((chainState.admitted && address.toLowerCase() === keys.address) || (chainState.otherAdmitted && address.toLowerCase() === OTHER_ADDRESS)),
    admissionOf: async (address) => (address.toLowerCase() === keys.address ? { hpkeKey: keys.hpkePublicKey, admittedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 86_400 } : null),
    evmAddressOf: async (id) => (id === gateway.payTo ? keys.address : chainState.otherAdmitted && id === OTHER_ACCOUNT ? OTHER_ADDRESS : null),
    agentWalletOf: async (id) => (id === 212n ? chainState.agentWallet : chainState.otherAdmitted && id === 999n ? OTHER_ADDRESS : null),
    skillLatest: async () => null,
    skillGet: async () => null,
    receiptUsed: async () => false,
    averageRatingX100: async () => 0n,
  };

  // HTTP to the gateway goes to its app; `beforeSealed` runs before each sealed POST.
  const requests: string[] = [];
  const hooks = { beforeSealed: null as (() => void) | null };
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path === "/sealed/v1") hooks.beforeSealed?.();
    const response = await gateway.app.fetch(request);
    if (path !== "/attestation" || lie.agentId === null) return response;
    const doc = (await response.json()) as Record<string, unknown>;
    return Response.json({ ...doc, erc8004: { agentId: lie.agentId } });
  }) as typeof globalThis.fetch;

  const balance = { value: 0n };
  const sign = vi.fn();
  const decider = createGatewayAiDecider({
    gatewayUrl: GATEWAY_URL,
    chain,
    fetch: fetchFn,
    usdcBalanceOf: async () => balance.value,
    signerFor: (a) => {
      const real = createAgentX402Signer(a.key, a.account, { nodeAccountIds: ["0.0.3"] });
      return {
        accountId: real.accountId,
        createPartiallySignedTransferTransaction: async (r) => {
          sign(r);
          return real.createPartiallySignedTransferTransaction(r);
        },
      };
    },
  });
  const topUp = vi.fn(async (amount: bigint) => {
    balance.value += amount;
    return true;
  });
  const context: AiAgentContext = { key: agent, account: AGENT_ACCOUNT, topUp };
  return { agent, keys, gateway, lie, facilitator, facilitatorPayer, signedBy, provider, guard, chainState, chain, fetchFn, requests, hooks, balance, sign, decider, topUp, context, hedera };
}

const sealedPosts = (w: World) => w.requests.filter((r) => r === "POST /sealed/v1").length;

describe("the AI decision bought from the gateway", () => {
  it("tops up, pays one call in x402 from the agent's account, checks the receipt and reads the answer", async () => {
    const w = await world();
    const result = await w.decider.decide(REQUEST, w.context);
    expect(result).toMatchObject({ ok: true, answer: { buy: true, amount: 300_000n, reason: "Price is under its 7-day average." }, model: "deepseek/deepseek-v4.1-flash-1017" });
    if (!result.ok) throw new Error("expected a decision");
    expect(result.receiptHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(result.purchase).toEqual({ amount: 15_000n, txId: expect.stringMatching(/^0\.0\.7000-\d+-000000042$/), payee: w.gateway.payTo });
    // Under one decision's price: one top-up of 0.36, at least what was missing.
    expect(w.topUp).toHaveBeenCalledWith(DEFAULT_TOP_UP, 15_000n);
    // One 402, one paid retry of the same sealed bytes; the transfer is signed by the agent's key.
    expect(sealedPosts(w)).toBe(2);
    expect(w.sign).toHaveBeenCalledTimes(1);
    expect(w.signedBy).toEqual([true]);
    expect(w.provider.calls).toBe(1);
    // The I1 reads come first, and carry nothing of the request.
    expect(w.requests.slice(0, 2)).toEqual(["GET /attestation", "GET /model-attestation"]);
  });

  it("leaves the model room to reason: the request asks for AI_DECISION_MAX_TOKENS, and the gateway forwards it unchanged", async () => {
    // DeepSeek V4.1 Flash reasons first: at the old 200 tokens its whole output was reasoning and the answer was empty (testnet, 5/12)
    const w = await world();
    expect((await w.decider.decide(REQUEST, w.context)).ok).toBe(true);
    expect(w.provider.bodies).toHaveLength(1);
    expect(w.provider.bodies[0]).toMatchObject({ max_tokens: AI_DECISION_MAX_TOKENS, temperature: 0 });
    expect(AI_DECISION_MAX_TOKENS).toBeGreaterThanOrEqual(3000);
    expect(AI_DECISION_MAX_TOKENS).toBeLessThanOrEqual(8192);
  });

  it("an empty answer cut by the output bound (finish_reason length) is no decision, and what was paid is still reported", async () => {
    // what testnet showed at max_tokens 200 (5/12): the whole output went to reasoning, content ""
    const w = await world();
    w.provider.content = "";
    w.provider.finishReason = "length";
    const result = await w.decider.decide(REQUEST, w.context);
    expect(result).toMatchObject({ ok: false, reason: "the AI's answer could not be read" });
    if (result.ok) throw new Error("expected no decision");
    expect(result.purchase).toEqual({ amount: 15_000n, txId: expect.stringMatching(/^0\.0\.7000-\d+-000000042$/), payee: w.gateway.payTo });
  });

  it("does not top up when the agent already holds one decision's price", async () => {
    const w = await world();
    w.balance.value = 20_000n;
    expect((await w.decider.decide(REQUEST, w.context)).ok).toBe(true);
    expect(w.topUp).not.toHaveBeenCalled();
  });

  it("I16: refuses a payTo that is not the gateway identity's agent wallet before the agent signs anything", async () => {
    const w = await world();
    w.balance.value = 20_000n;
    w.chainState.agentWallet = OTHER_ADDRESS;
    const result = await w.decider.decide(REQUEST, w.context);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/nothing signed.*agent wallet/) });
    expect(w.sign).not.toHaveBeenCalled();
    expect(w.facilitator.verified).toHaveLength(0);
    expect(w.provider.calls).toBe(0);
  });

  it("I16 (H4): a gateway that names another admitted machine's identity and account does not get the agent to pay that machine", async () => {
    const w = await world();
    w.balance.value = 20_000n;
    w.chainState.otherAdmitted = true;
    w.lie.payTo = OTHER_ACCOUNT;
    w.lie.agentId = "999";
    const result = await w.decider.decide(REQUEST, w.context);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/nothing signed.*is not the machine that was verified/) });
    expect(w.sign).not.toHaveBeenCalled();
    expect(w.facilitator.verified).toHaveLength(0);
    expect(w.provider.calls).toBe(0);
  });

  it("I1: a gateway not admitted now gets no sealed request at all", async () => {
    const w = await world();
    w.chainState.admitted = false;
    const result = await w.decider.decide(REQUEST, w.context);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/not verified.*not admitted/) });
    expect(sealedPosts(w)).toBe(0);
    expect(w.sign).not.toHaveBeenCalled();
    expect(w.topUp).not.toHaveBeenCalled();
  });

  it("refuses a receipt that is not for the agent, and still reports what was paid", async () => {
    const w = await world();
    w.balance.value = 20_000n;
    // The gateway's receipt names another payer than the agent.
    w.facilitatorPayer.value = OTHER_ACCOUNT;
    const result = await w.decider.decide(REQUEST, w.context);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/receipt does not verify/) });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.purchase).toMatchObject({ amount: 15_000n, payee: w.gateway.payTo });
  });

  it("a 503 from the gateway (provider not verified now) means no decision and nothing paid", async () => {
    const w = await world();
    w.balance.value = 20_000n;
    w.hooks.beforeSealed = () => {
      w.provider.failing = "the provider's proof expired";
      w.guard.invalidate("test");
    };
    const result = await w.decider.decide(REQUEST, w.context);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/503/), purchase: null });
    expect(w.sign).not.toHaveBeenCalled();
    expect(w.facilitator.verified).toHaveLength(0);
    expect(w.provider.calls).toBe(0);
  });

  it("names a payment sent after signing whose request then failed: it may have settled", async () => {
    const w = await world();
    w.balance.value = 20_000n;
    let posts = 0;
    w.hooks.beforeSealed = () => {
      posts += 1;
      if (posts === 2) throw new TypeError("fetch failed: connection reset");
    };
    const result = await w.decider.decide(REQUEST, w.context);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/after signing/), purchase: null });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.unconfirmed).toEqual({ amount: 15_000n, payTo: w.gateway.payTo });
    expect(w.sign).toHaveBeenCalledTimes(1);
  });

  it("refuses a 402 asking more than one decision's price, before signing", async () => {
    const w = await world();
    w.balance.value = 1_000_000n;
    const cheap = createGatewayAiDecider({
      gatewayUrl: GATEWAY_URL,
      chain: {
        chainId: async () => 296,
        isAdmitted: async () => true,
        admissionOf: async () => ({ hpkeKey: w.keys.hpkePublicKey, admittedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 86_400 }),
        evmAddressOf: async () => w.keys.address,
        agentWalletOf: async () => w.keys.address,
        skillLatest: async () => null,
        skillGet: async () => null,
        receiptUsed: async () => false,
        averageRatingX100: async () => 0n,
      },
      fetch: ((input: string | URL | Request, init?: RequestInit) => w.gateway.app.fetch(new Request(input, init))) as typeof globalThis.fetch,
      usdcBalanceOf: async () => w.balance.value,
      maxPricePerDecision: 10_000n,
      signerFor: () => ({ accountId: AGENT_ACCOUNT, createPartiallySignedTransferTransaction: w.sign }),
    });
    const result = await cheap.decide(REQUEST, w.context);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/per-call cap/) });
    expect(w.sign).not.toHaveBeenCalled();
  });

  it("each agent's day cap is its own vault top-up cap: an agent every 10 minutes is not stopped at 0.40 USDC", async () => {
    const w = await world();
    w.balance.value = 10_000_000n;
    // aiDailyCap(600 s) of the MCP's plan: 144 turns × 0.015 × 1.1.
    const context = { ...w.context, dailyCap: 2_376_000n };
    for (let i = 0; i < 30; i++) {
      const result = await w.decider.decide(REQUEST, context);
      expect(result, `decision ${i + 1}`).toMatchObject({ ok: true });
    }
    expect(w.sign).toHaveBeenCalledTimes(30);
  }, 30_000);

  it("a host ceiling, when set, still bounds an agent's own cap, before signing", async () => {
    const w = await world();
    w.balance.value = 1_000_000n;
    const capped = createGatewayAiDecider({
      gatewayUrl: GATEWAY_URL,
      chain: w.chain,
      fetch: w.fetchFn,
      usdcBalanceOf: async () => w.balance.value,
      dailyCap: 30_000n,
      signerFor: (a) => {
        const real = createAgentX402Signer(a.key, a.account, { nodeAccountIds: ["0.0.3"] });
        return { accountId: real.accountId, createPartiallySignedTransferTransaction: async (r) => (w.sign(r), real.createPartiallySignedTransferTransaction(r)) };
      },
    });
    const context = { ...w.context, dailyCap: 2_376_000n };
    expect((await capped.decide(REQUEST, context)).ok).toBe(true);
    expect((await capped.decide(REQUEST, context)).ok).toBe(true);
    expect(await capped.decide(REQUEST, context)).toMatchObject({ ok: false, reason: expect.stringMatching(/daily cap/) });
    expect(w.sign).toHaveBeenCalledTimes(2);
  });

  it("gives up when the vault cannot top the agent up", async () => {
    const w = await world();
    const refused = vi.fn(async () => false);
    const result = await w.decider.decide(REQUEST, { ...w.context, topUp: refused });
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/no Circle USDC/) });
    expect(sealedPosts(w)).toBe(0);
  });
});

describe("the agent's x402 signer", () => {
  it("builds a token transfer from the agent to payTo for the facilitator's fee payer, signed by the agent key only", async () => {
    const agent = agentKeyFromAccount(privateKeyToAccount(keccak256(toBytes("gateway ai test: signer"))));
    const signer = createAgentX402Signer(agent, AGENT_ACCOUNT, { nodeAccountIds: ["0.0.3", "0.0.4"] });
    const encoded = await signer.createPartiallySignedTransferTransaction({
      scheme: "exact",
      network: "hedera:testnet",
      asset: "0.0.429274",
      amount: "15000",
      payTo: "0.0.7019029",
      maxTimeoutSeconds: 60,
      extra: { feePayer: "0.0.7000" },
    });
    const tx = Transaction.fromBytes(Buffer.from(encoded, "base64"));
    expect(tx).toBeInstanceOf(TransferTransaction);
    const transfers = (tx as TransferTransaction).tokenTransfers.get("0.0.429274");
    expect(transfers?.get(AGENT_ACCOUNT)?.toNumber()).toBe(-15_000);
    expect(transfers?.get("0.0.7019029")?.toNumber()).toBe(15_000);
    expect(tx.transactionId?.accountId?.toString()).toBe("0.0.7000");
    expect(PublicKey.fromBytesECDSA(hexToBytes(agent.publicKeyCompressed)).verifyTransaction(tx)).toBe(true);
    await expect(signer.createPartiallySignedTransferTransaction({ scheme: "exact", network: "hedera:mainnet", asset: "0.0.429274", amount: "1", payTo: "0.0.2", maxTimeoutSeconds: 60, extra: { feePayer: "0.0.7000" } })).rejects.toThrow(/testnet/);
    await expect(signer.createPartiallySignedTransferTransaction({ scheme: "exact", network: "hedera:testnet", asset: "0.0.0", amount: "1", payTo: "0.0.2", maxTimeoutSeconds: 60, extra: { feePayer: "0.0.7000" } })).rejects.toThrow(/token/);
  });
});

