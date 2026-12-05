/**
 * Our one-line texts for an agent's journal messages, written from their structured fields
 * only ("Bought 9.97 HBAR for 0.50 USDC on V2"): never an AI's words (fleet-api.md, `lastAction`).
 * An AI's reason is shown apart, filtered again (`filterReason`), for display only.
 */
import { aiModelLabel, filterReason, templateLabel, type JournalMessage } from "@am/sdk";
import { fitText, textAmount, type TokenInfo } from "./format.ts";

export type TokenLookup = (tokenId: string) => TokenInfo;

const VENUE: Record<string, string> = { "saucerswap-v1": "V1", "saucerswap-v2": "V2" };

function amountOf(amount: string | null, tokenId: string | null, tokens: TokenLookup): string | null {
  if (amount === null || tokenId === null) return null;
  const t = tokens(tokenId);
  return `${textAmount(BigInt(amount), t.decimals)} ${t.word}`;
}

function capitalize(word: string): string {
  return word.length === 0 ? word : `${word[0]!.toUpperCase()}${word.slice(1)}`;
}

/**
 * A refusal's cause in our words, recognized from the stored reason (never copied from it). The
 * host's own prefix ("refused by allowance: ", "refused by vault: ") names the barrier, not the
 * cause, so it is left out before matching.
 */
export function refusalCause(reason: string): string {
  const r = reason.toLowerCase().replace(/^refused by [a-z]+:\s*/, "");
  if (r.includes("top-up cap") || r.includes("topup cap")) return "> top-up cap";
  if (r.includes("daily cap")) return "> daily cap";
  if (r.includes("per-operation") || r.includes("per operation") || r.includes("max per")) return "> max per operation";
  if (r.includes("recipient")) return "recipient not allowed";
  if (r.includes("paused")) return "vault paused";
  if (r.includes("killed") || r.includes("stopped")) return "vault stopped";
  if (r.includes("end date") || r.includes("ended")) return "rules ended";
  // A token call that failed with no reason (the vault's `TokenCalls`) says nothing of the cause: an
  // allowance, a balance, or the gas of the agent's first association (testnet, 5/12) all read the same.
  if (isTokenCallFailure(r)) return TOKEN_TRANSFER_FAILED;
  if (r.includes("allowance")) return "allowance too low";
  if (r.includes("approval")) return "needs the owner's approval";
  return "spend refused";
}

const ALERT_CAUSES: Record<string, string> = {
  "oracle-gap": "oracle gap",
  "stale-price": "stale price",
  "fast-spend": "fast spending",
  "low-hbar": "low HBAR",
};

/** The line of a journal message, 60 characters at most (fleet-api.md, `decision`). */
export function journalLine(message: JournalMessage, tokens: TokenLookup): string {
  return fitText(rawLine(message, tokens), 60);
}

function rawLine(m: JournalMessage, tokens: TokenLookup): string {
  switch (m.type) {
    case "born":
      return `Born: ${templateLabel(m.template)}`;
    case "decision": {
      const amount = amountOf(m.amount, m.tokenId, tokens);
      const venue = m.venue ? ` on ${VENUE[m.venue] ?? m.venue}` : "";
      if (m.decision === "buy" && amount) return `Buy ${amount} of HBAR${venue}`;
      if (m.decision === "skip") return "Skip this turn";
      return `${capitalize(m.decision)}${amount ? ` ${amount}` : ""}${venue}`;
    }
    case "action": {
      const into = amountOf(m.amountIn, m.tokenIn, tokens);
      const out = amountOf(m.amountOut, m.tokenOut, tokens);
      const venue = m.venue ? ` on ${VENUE[m.venue] ?? m.venue}` : "";
      switch (m.op) {
        case "swap":
          if (out && into) return `Bought ${out} for ${into}${venue}`;
          return into ? `Swapped ${into}${venue}` : `Swapped${venue}`;
        case "pay":
          return into ? `Paid ${into}` : "Paid";
        case "top-up":
          return into ? `Topped up ${into} for AI decisions` : "Topped up for AI decisions";
        case "pause":
          return m.target ? `Paused the vault of ${m.target}` : "Paused";
        case "unpause":
          return "Resumed";
        case "kill":
          return "Stopped";
        case "request-large":
          return into ? `Asked approval for ${into}` : "Asked approval";
      }
      return "Action";
    }
    case "refusal":
      return refusalText(m, tokens);
    case "alert":
      return `Alert: ${ALERT_CAUSES[m.cause] ?? m.cause}${m.target ? ` on ${m.target}` : ""}${m.test ? " (test)" : ""}`;
    case "order-ack":
      return `Obeyed order: ${m.orderType}`;
    case "approval-request": {
      const amount = amountOf(m.amount, m.tokenId, tokens);
      return amount ? `Asks approval for ${amount}` : "Asks approval";
    }
    case "error":
      return m.turn !== null ? `Turn ${m.turn} failed` : "A turn failed";
  }
}

const THRESHOLD_ORDER = "threshold-order";

/**
 * The threshold order's own words (recipes2 journal; panel2 journal, request 2). The order uses no
 * AI, so its host's code writes every word of its decisions: the `text` of its watch line
 * ("Watching: buys 1.00 USDC of HBAR at 0.04986186 USD or under") and why its final stop closed it
 * (the `reason` of that `stop`: "Order filled once: closed."). Those words are shown as the line,
 * filtered again (no link, code or instruction word) and cut to 60 characters. Null for any other
 * template, for a decision that names an AI model, and for anything else: the caller then writes
 * our own line from the structured fields (`journalLine`).
 */
export function orderHostLine(message: JournalMessage, templateId: string): string | null {
  if (templateId !== THRESHOLD_ORDER || message.type !== "decision" || message.aiModel !== null) return null;
  const words = message.decision === "stop" && message.reason.trim() !== "" ? message.reason : message.text;
  if (words === undefined) return null;
  const filtered = filterReason(words);
  if (filtered.withheld || filtered.text === "") return null;
  return fitText(filtered.text, 60);
}

/** The line of an agent's journal message: the threshold order's own words when it wrote them, else ours. */
export function agentLine(message: JournalMessage, templateId: string, tokens: TokenLookup): string {
  return orderHostLine(message, templateId) ?? journalLine(message, tokens);
}

/** "Refused by vault: 200 > daily cap" (80 characters at most). */
export function refusalText(m: Extract<JournalMessage, { type: "refusal" }>, tokens: TokenLookup): string {
  const cause = refusalCause(m.reason);
  const amount = m.amount !== null && m.tokenId !== null ? textAmount(BigInt(m.amount), tokens(m.tokenId).decimals) : null;
  const what = amount && cause.startsWith(">") ? `${amount} ${cause}` : cause;
  // the host files a failed token call under "allowance": the barrier is not known, so none is named
  if (cause === TOKEN_TRANSFER_FAILED) return fitText(`Refused: ${what}`, 80);
  return fitText(`Refused by ${m.refusedBy}: ${what}`, 80);
}

const TOKEN_TRANSFER_FAILED = "token transfer failed";

/** `TokenCalls: token call reverted` and `TokenCalls: token call did not return true`, as the host stores them. */
function isTokenCallFailure(cause: string): boolean {
  return cause.includes("token call reverted") || cause.includes("token call did not return true");
}

/** The reason to show (filtered again, 200 characters at most), or null. Display only. */
export function shownReason(m: JournalMessage): string | null {
  if (m.type !== "decision" && m.type !== "refusal" && m.type !== "alert" && m.type !== "error") return null;
  return fitText(filterReason(m.reason).text, 200);
}

/** The display name of the model behind an AI decision, or null. */
export function decisionModel(m: JournalMessage): string | null {
  if (m.type !== "decision" || !m.aiModel) return null;
  return fitText(aiModelLabel(m.aiModel), 40);
}
