/**
 * The AI decision bought from our private gateway (spec S6 § 2 step 5, ARCHITECTURE F9): the
 * `AiDecider` the fleet host runs once per Smart DCA+ turn that proposes a buy.
 *
 * One decision, in this order; any failure means no trade this turn ("nothing done in doubt"):
 * 1. **I1, the gateway machine:** its key admitted now for `inference` on `EnclaveRegistry`, its
 *    HPKE key read from the chain (never from the machine), and its signed `/model-attestation`
 *    (the GPU link) valid now. The workstation's checks, imported from `@am/cli/gateway-client`.
 * 2. **Funds:** the agent's own Circle USDC; under one decision's price, it asks its vault for a
 *    top-up (`topUp`, cut by the host to the vault's top-up cap: the owner's bound).
 * 3. **The sealed call:** `/v1/chat/completions` with the prompt of `buildAiMessages`, sealed to the
 *    admitted HPKE key (COMMON.md "Sealed HTTP"); the gateway answers 402, and the agent pays one
 *    call in x402 from its own account (`exact`, Circle USDC) with the workstation's payer. Before
 *    the agent key signs anything, the payer's hook checks **I16** (the `payTo` is a key admitted
 *    now for `inference` and the `agentWallet` of the gateway's ERC-8004 identity, sdk
 *    `checkPayTo`) and the per-agent caps (one call at most `maxPricePerDecision`, a day at most
 *    the agent's own vault top-up cap, under the host's optional `dailyCap` ceiling). A 503 (the gateway's provider is not verified, I2) is answered before any payment.
 * 4. **The answer:** opened with this request's key; its receipt must be signed by the admitted key,
 *    for `inference`, name the agent as payer, cover what was sent, and the amount paid; then
 *    `parseAiAnswer` (strict, clamped to the recipe's bounds).
 *
 * The purchase (amount, settlement transaction, the gateway's account) is returned for the agent's
 * `ledger-<agent>` line, also when the decision is refused after a settled payment. A payment the
 * agent signed and sent whose settlement is not known (the paid request failed on the way, or no
 * transaction came back) is returned as `unconfirmed`, never dropped.
 */
import { createMemoryDayCounter, createSpendGuard, formatUsdc, type SpendGuard } from "@am/sdk";
import {
  checkModelAttestation,
  checkReceipt,
  createX402Payer,
  openInner,
  PaymentRefusedError,
  sealInner,
  SEALED_PATH,
  verifyMachine,
  type ChainReads,
  type PaymentRecord,
  type VerifiedMachine,
  type X402Signer,
} from "@am/cli/gateway-client";
import { parseAbi } from "viem";
import { readContract, type Address, type EthCall } from "../chain/evm.ts";
import {
  buildAiMessages,
  parseAiAnswer,
  type AiAgentContext,
  type AiDecider,
  type AiDecisionResult,
  type AiPurchase,
  type AiUnconfirmedPayment,
} from "./ai.ts";
import { createAgentX402Signer } from "./agentX402.ts";

/** The default model (spec S2 § 2): DeepSeek V4.1 Flash, 0.015 USDC a call. */
export const DEFAULT_DECISION_MODEL = "deepseek/deepseek-v4.1-flash-1017";
/** One decision's price with the default model (base units of Circle USDC). */
export const DEFAULT_DECISION_PRICE = 15_000n;
/**
 * The agent's AI spending per UTC day at most when its context gives no cap of its own: the vault's
 * top-up cap of the demo rules (spec S6 § 2). Each agent's own cap is its vault's `topUpDailyCap`.
 */
export const DEFAULT_AI_DAILY_CAP = 400_000n;
/** What a top-up asks for when the agent runs short: 24 decisions (one a day's worth at one an hour). */
export const DEFAULT_TOP_UP = 360_000n;

export type GatewayAiOptions = {
  /** The gateway's public URL (`https://…`, no trailing slash needed). */
  gatewayUrl: string;
  /** The gateway's admitted key, when pinned (then not even `/attestation` is read before the chain says yes). */
  gatewayKey?: string | null;
  /** Default `DEFAULT_DECISION_MODEL`. */
  model?: string;
  /** `EnclaveRegistry` and the I16 reads (`chainReadsFrom` of `@am/cli/gateway-client`). */
  chain: ChainReads;
  /** The agent's Circle USDC balance (base units). */
  usdcBalanceOf(address: Address): Promise<bigint>;
  /** The agent's x402 signer; default `createAgentX402Signer` (the key stays in memory). */
  signerFor?: (agent: AiAgentContext) => X402Signer;
  /** One decision at most (the 402's amount above it is refused before signing). Default 0.015 USDC. */
  maxPricePerDecision?: bigint;
  /**
   * A host-wide ceiling on one agent's AI spending per UTC day, on top of the agent's own cap (its
   * vault's top-up cap, `AiAgentContext.dailyCap`). Absent or null: the agent's own cap alone.
   */
  dailyCap?: bigint | null;
  /** What a top-up asks for when the agent has less than one decision. Default 0.36 USDC. */
  topUpAmount?: bigint;
  /** The model's output bound, its reasoning included. Default `AI_DECISION_MAX_TOKENS`. */
  maxTokens?: number;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  log?: (event: string, fields?: Record<string, string | number | boolean | null>) => void;
};

const ERC20_BALANCE_ABI = parseAbi(["function balanceOf(address account) view returns (uint256)"]);

/** `balanceOf` of an HTS token through its ERC-20 facade (`eth_call` on its long-zero address). */
export function tokenBalanceReader(ethCall: EthCall, token: Address): (address: Address) => Promise<bigint> {
  return (address) => readContract(ethCall, { address: token, abi: ERC20_BALANCE_ABI, functionName: "balanceOf", args: [address] });
}

/** What a turn without a decision paid: a settled purchase for the ledger, or a payment of unknown settlement. */
type Paid = { purchase: AiPurchase | null; unconfirmed: AiUnconfirmedPayment | null };
/**
 * The output bound of one AI decision, its reasoning included. DeepSeek V4.1 Flash reasons before it
 * answers: on testnet (5/12) it used 440 to more than 1,500 reasoning tokens for this prompt. At the
 * old 200 it spent them all on reasoning and returned an empty answer (`finish_reason: length`), so
 * the agent paid for a decision it could not read. The gateway caps any request at 8,192.
 */
export const AI_DECISION_MAX_TOKENS = 6000;

const NOTHING_PAID: Paid = { purchase: null, unconfirmed: null };

const fail = (reason: string, paid: Paid = NOTHING_PAID): AiDecisionResult => ({ ok: false, reason: reason.slice(0, 200), purchase: paid.purchase, unconfirmed: paid.unconfirmed });

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The text of an OpenAI chat completion; null when the shape is not one. */
function completionText(body: unknown): string | null {
  const choices = (body as { choices?: unknown } | null)?.choices;
  if (!Array.isArray(choices)) return null;
  const content = (choices[0] as { message?: { content?: unknown } } | undefined)?.message?.content;
  return typeof content === "string" ? content : null;
}

function purchaseOf(payment: PaymentRecord | null, receiptPayment: string | null): AiPurchase | null {
  if (payment === null) return null;
  const txId = payment.transactionId ?? receiptPayment;
  if (txId === null || !/^\d+\.\d+\.\d+-\d+-\d{9}$/.test(txId) || !/^\d+\.\d+\.\d+$/.test(payment.payTo)) return null;
  return { amount: payment.amount, txId, payee: payment.payTo };
}

/** A signed payment: the ledger's purchase when its settlement is known, else an unconfirmed payment. */
function paidOf(payment: PaymentRecord | null, receiptPayment: string | null = null): Paid {
  if (payment === null) return NOTHING_PAID;
  const purchase = purchaseOf(payment, receiptPayment);
  return purchase !== null ? { purchase, unconfirmed: null } : { purchase: null, unconfirmed: { amount: payment.amount, payTo: payment.payTo } };
}

export function createGatewayAiDecider(options: GatewayAiOptions): AiDecider {
  const baseUrl = options.gatewayUrl.replace(/\/+$/, "");
  const model = options.model ?? DEFAULT_DECISION_MODEL;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const price = options.maxPricePerDecision ?? DEFAULT_DECISION_PRICE;
  const ceiling = options.dailyCap ?? null;
  const topUpAmount = options.topUpAmount ?? DEFAULT_TOP_UP;
  const log = options.log ?? (() => undefined);
  const signerFor = options.signerFor ?? ((agent: AiAgentContext) => createAgentX402Signer(agent.key, agent.account));
  // One day counter per agent, in memory (a restarted host has new agents anyway). The agent's
  // cap is its own (its vault's top-up cap, which the owner confirmed), under the host's ceiling.
  const guards = new Map<string, { daily: bigint; guard: SpendGuard; counter: ReturnType<typeof createMemoryDayCounter> }>();
  const dailyCapOf = (agent: AiAgentContext): bigint => {
    const own = agent.dailyCap ?? DEFAULT_AI_DAILY_CAP;
    return ceiling !== null && ceiling < own ? ceiling : own;
  };
  const guardOf = (agent: AiAgentContext): SpendGuard => {
    const daily = dailyCapOf(agent);
    const known = guards.get(agent.key.address);
    if (known && known.daily === daily) return known.guard;
    // A new cap (new rules) keeps the day's count.
    const counter = known?.counter ?? createMemoryDayCounter();
    const guard = createSpendGuard({ counter, caps: { perCall: price, daily }, now });
    guards.set(agent.key.address, { daily, guard, counter });
    return guard;
  };

  async function verifiedGateway(): Promise<VerifiedMachine | string> {
    let machine: VerifiedMachine;
    try {
      machine = await verifyMachine({ baseUrl, role: "inference", knownKey: options.gatewayKey ?? null, reads: options.chain, fetch: fetchFn, now });
    } catch (error) {
      return `the gateway is not verified: ${messageOf(error)}`;
    }
    const gpu = await checkModelAttestation(fetchFn, baseUrl, machine, now());
    if (!gpu.ok) return `the gateway's GPU link is not verified: ${gpu.reason}`;
    return machine;
  }

  return {
    model,
    pricePerDecision: price,
    async decide(request, agent) {
      // 1. I1: the admitted gateway, its HPKE key from the chain, the GPU link.
      const machine = await verifiedGateway();
      if (typeof machine === "string") return fail(machine);

      // 2. Funds: one decision's price in the agent's account, else a top-up from its vault.
      const balance = await options.usdcBalanceOf(agent.key.address).catch(() => null);
      if (balance === null) return fail("the agent's USDC balance could not be read");
      if (balance < price) {
        const want = topUpAmount > price ? topUpAmount : price;
        const arrived = await agent.topUp(want, price - balance).catch(() => false);
        if (!arrived) return fail(`no Circle USDC for the AI decision (${formatUsdc(balance)} USDC, and the vault's top-up was not possible)`);
      }

      // 3. The sealed call, paid in x402 by the agent after the I16 check.
      const body = { model, messages: buildAiMessages(request), max_tokens: options.maxTokens ?? AI_DECISION_MAX_TOKENS, temperature: 0 };
      const message = await sealInner(machine.hpkePublicKey, { v: 1, method: "POST", path: "/v1/chat/completions", headers: {}, body });
      const payer = createX402Payer({ signer: signerFor(agent), guard: guardOf(agent), payToReads: options.chain, fetch: fetchFn });
      let paid: Awaited<ReturnType<typeof payer.fetchPaying>>;
      try {
        paid = await payer.fetchPaying(
          `${baseUrl}${SEALED_PATH}`,
          { method: "POST", headers: { "content-type": "application/octet-stream" }, body: message.sealed.message },
          { role: "inference", agentId: machine.agentId, payee: machine.address },
        );
      } catch (error) {
        // Sent after signing and then failed on the way: it may have settled; it is named, not lost.
        if (error instanceof PaymentRefusedError) return fail(error.message, error.unconfirmed === null ? NOTHING_PAID : paidOf(error.unconfirmed));
        return fail("the gateway did not answer");
      }
      const { response, payment } = paid;
      try {
        return await readAnswer(request, agent, machine, message, body, response, payment, payer);
      } catch (error) {
        // Whatever fails after the payment, what was paid is reported.
        return fail(`the gateway's answer could not be handled: ${messageOf(error)}`, paidOf(payment));
      }
    },
  };

  async function readAnswer(
    request: Parameters<AiDecider["decide"]>[0],
    agent: AiAgentContext,
    machine: VerifiedMachine,
    message: Awaited<ReturnType<typeof sealInner>>,
    body: unknown,
    response: Response,
    payment: PaymentRecord | null,
    payer: ReturnType<typeof createX402Payer>,
  ): Promise<AiDecisionResult> {
    if (response.status !== 200) {
      // Released only when no settlement header came back (the kit settles only a served call).
      if (payment !== null && payment.transactionId === null) await payer.releaseUnsettled(payment);
      log("ai.refused", { status: response.status });
      const reason = response.status === 503 ? "the gateway refuses to serve now (503: its model provider is not verified)" : `the gateway answered HTTP ${response.status}`;
      return fail(reason, payment !== null && payment.transactionId !== null ? paidOf(payment) : NOTHING_PAID);
    }

    // 4. The answer and its receipt.
    let inner: Awaited<ReturnType<typeof openInner>>;
    try {
      inner = await openInner(message, new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
      return fail(`the gateway's answer cannot be read: ${messageOf(error)}`, paidOf(payment));
    }
    if (inner.status !== 200) {
      // An error answer is not settled (the kit settles only a served call).
      if (payment !== null && payment.transactionId === null) {
        await payer.releaseUnsettled(payment);
        return fail(`the gateway answered ${inner.status} inside the seal`);
      }
      return fail(`the gateway answered ${inner.status} inside the seal`, paidOf(payment));
    }
    const receipt = await checkReceipt(inner.receipt, { signer: machine.address, role: "inference", payer: agent.key.address, sent: message, sentBody: body });
    if (!receipt.ok) return fail(`the gateway's receipt does not verify: ${receipt.reason}`, paidOf(payment));
    const r = receipt.signed.receipt;
    const spent = paidOf(payment, r.payment);
    if (payment !== null && BigInt(r.amount) !== payment.amount) return fail("the gateway's receipt is for another amount than the one paid", spent);
    const text = completionText(inner.body);
    const answer = text === null ? null : parseAiAnswer(text, request.bounds);
    if (answer === null) return fail("the AI's answer could not be read", spent);
    return { ok: true, answer, model, receiptHash: receipt.receiptHash, purchase: spent.purchase, unconfirmed: spent.unconfirmed };
  }
}
