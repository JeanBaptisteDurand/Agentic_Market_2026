/**
 * The AI decision of a turn (spec S6 § 2, step 5): the agent buys one decision from our gateway
 * (x402, 0.015 USDC of Circle, DeepSeek V4.1 Flash), from its own account, with the Circle USDC
 * its vault's `topUp` gives it. The AI chooses only the moment and the size, inside the bounds the
 * recipe computed from the owner's rules; it never chooses the venue, and it recommends nothing.
 *
 * Here: the request the gateway gets, the strict reading of its answer (clamped to the bounds),
 * and the interface of the decider. The transport (x402 payment with the `payTo` check of I16,
 * the sealed call to the gateway, the receipt check) is `createGatewayAiDecider` in
 * `gatewayAi.ts`, on the workstation's gateway client (`@am/cli/gateway-client`).
 */
import { formatUsdc, parseUnits } from "@am/sdk";
import type { Hex } from "viem";
import type { AgentKey } from "./agentKey.ts";

export type AiBounds = {
  /** The bounded size of the recipe: the AI may lower it, never raise it. */
  maxAmount: bigint;
  /** Under this, a buy becomes "wait". */
  minAmount: bigint;
};

export type AiDecisionRequest = {
  templateId: string;
  /** The rule's own reason for the proposal (our words). */
  proposal: string;
  /** Market facts as short tokens (prices, average, gaps, quotes). */
  facts: Record<string, string | boolean | null>;
  bounds: AiBounds;
};

export type AiAnswer = { buy: boolean; amount: bigint; reason: string };

/** What the decision cost, for `ledger-<agent>` (a `usdc-cost` line). */
export type AiPurchase = {
  /** Circle USDC base units paid. */
  amount: bigint;
  /** The x402 settlement (or the transaction that bought the credit pack). */
  txId: string;
  /** The gateway's account (`0.0.x`). */
  payee: string;
};

/**
 * A payment the agent signed and sent whose settlement is not known (no settlement transaction:
 * the paid request failed on the way, or the gateway named none). It may have left the agent's
 * account: the host writes it to the journal so the money can be traced (a ledger line needs a
 * transaction).
 */
export type AiUnconfirmedPayment = {
  /** Circle USDC base units signed. */
  amount: bigint;
  /** The `payTo` of the signed transfer. */
  payTo: string;
};

export type AiDecisionResult =
  | { ok: true; answer: AiAnswer; model: string; receiptHash: Hex | null; purchase: AiPurchase | null; unconfirmed?: AiUnconfirmedPayment | null }
  /** No decision this turn. `purchase`: what was paid anyway (a bad receipt or an unreadable answer after a settled payment), for the ledger. */
  | { ok: false; reason: string; purchase?: AiPurchase | null; unconfirmed?: AiUnconfirmedPayment | null };

export type AiAgentContext = {
  key: AgentKey;
  account: string;
  /**
   * Asks the vault for up to `amount` of Circle USDC (`topUp`), cut to what the vault allows now
   * (its top-up cap and the token's window); nothing is sent when that is under `minimum`.
   * True when a top-up of at least `minimum` arrived.
   */
  topUp(amount: bigint, minimum?: bigint): Promise<boolean>;
  /**
   * The agent's AI spending per UTC day at most: the vault's top-up cap of the owner's rules
   * (`topUpDailyCap`, what the owner confirmed at launch). Absent: the decider's default.
   */
  dailyCap?: bigint;
};

export type AiDecider = {
  /** The model id (`deepseek/deepseek-v4.1-flash-1017`). */
  model: string;
  /**
   * One decision's price at most (base units of Circle USDC): the 402's amount above it is refused.
   * Public in `GET /health`, so the MCP prices the agent's AI cap for this model.
   */
  pricePerDecision?: bigint;
  /**
   * Buys one decision. Before paying, it must check the 402's `payTo` (I16: a key admitted now for
   * `inference`, equal to the `agentWallet` of the gateway's ERC-8004 identity; sdk `checkPayTo`),
   * and verify the gateway's receipt.
   */
  decide(request: AiDecisionRequest, agent: AiAgentContext): Promise<AiDecisionResult>;
};

const USDC_DECIMALS = 6;

/** The messages sent to the gateway (`/v1/chat/completions`). */
export function buildAiMessages(request: AiDecisionRequest): Array<{ role: "system" | "user"; content: string }> {
  const max = formatUsdc(request.bounds.maxAmount, { minFractionDigits: 2 });
  const min = formatUsdc(request.bounds.minAmount, { minFractionDigits: 2 });
  const facts = Object.entries(request.facts)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join("\n");
  return [
    {
      role: "system",
      content:
        "You time and size one purchase that the owner's own rule already allows. You never recommend an asset and never give advice. " +
        `Answer with one JSON object only: {"buy": true or false, "amount": "<USDC between ${min} and ${max}>", "reason": "<one factual sentence, at most 160 characters>"}. ` +
        "The amount cannot be above the bound. Say why in market terms only.",
    },
    {
      role: "user",
      content: `Rule: ${request.templateId}. The rule proposes to buy up to ${max} USDC of HBAR now: ${request.proposal}\nFacts:\n${facts}`,
    },
  ];
}

/**
 * Reads the model's answer strictly: one JSON object with `buy` (boolean), `amount` (a decimal
 * string or number of USDC) and `reason` (string). The amount is clamped to the bound; under the
 * minimum, the answer becomes "wait". Anything else: null (the turn does nothing, in doubt).
 */
export function parseAiAnswer(text: string, bounds: AiBounds): AiAnswer | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const { buy, amount, reason } = json as Record<string, unknown>;
  if (typeof buy !== "boolean" || typeof reason !== "string") return null;
  if (!buy) return { buy: false, amount: 0n, reason };
  const raw = typeof amount === "number" && Number.isFinite(amount) ? amount.toFixed(USDC_DECIMALS) : typeof amount === "string" ? amount.trim() : "";
  const m = /^(\d+)(?:\.(\d*))?$/.exec(raw);
  if (!m) return null;
  // Extra decimals are cut (never rounded up).
  let value = parseUnits(`${m[1]}.${(m[2] ?? "").slice(0, USDC_DECIMALS) || "0"}`, USDC_DECIMALS);
  if (value > bounds.maxAmount) value = bounds.maxAmount;
  if (value < bounds.minAmount || value <= 0n) return { buy: false, amount: 0n, reason };
  return { buy: true, amount: value, reason };
}
