/**
 * Writing an agent's two topics (spec S1 § 5, docs/contracts/hcs-messages.md):
 * - `journal-<agent>`: `born` first, then one `decision` per turn, `action`, `refusal`,
 *   `alert`, `order-ack`, `error`;
 * - `ledger-<agent>`: the money lines (its HBAR fees, its AI purchases).
 * Only the agent key writes them (it is their submit key and pays for them).
 *
 * Every reason is filtered by the host before it is written: 200 characters at most, no link, no
 * code, no instruction words (sdk `filterReason`); a reason that fails is withheld whole.
 */
import {
  codePointLength,
  detectUnsafeText,
  encodeHcsMessage,
  filterReason,
  JournalMessageSchema,
  LedgerLineMessageSchema,
  truncateCodePoints,
  type LedgerLine,
} from "@am/sdk";
import type { z } from "zod";
import type { AgentHcs } from "../kit.ts";
import type { AgentKey } from "./agentKey.ts";

/** What a withheld reason becomes on HCS (the sdk's own placeholder would fail the filter). */
export const HOST_WITHHELD_REASON = "Reason withheld: it failed the host's text filter.";

/** A reason ready for HCS: filtered, 200 characters at most. */
export function storedReason(raw: string | null | undefined): string {
  const text = (raw ?? "").trim();
  if (text === "") return "No reason given.";
  const filtered = filterReason(text);
  if (filtered.withheld || filtered.text === "") return HOST_WITHHELD_REASON;
  return filtered.text;
}

/** A one-line summary for the journal's `text` (80 characters), or undefined if it would not pass the filter. */
export function storedText(raw: string): string | undefined {
  const text = truncateCodePoints(raw.replace(/\s+/g, " ").trim(), 80);
  if (text === "" || codePointLength(text) > 80 || detectUnsafeText(text).length > 0) return undefined;
  return text;
}

export type JournalInput = z.input<typeof JournalMessageSchema>;

export type AgentWriters = {
  journal(message: JournalInput): Promise<{ txId: string }>;
  ledger(line: LedgerLine): Promise<{ txId: string }>;
};

export function createAgentWriters(options: {
  hcs: AgentHcs;
  key: AgentKey;
  account: string;
  journalTopic: string;
  ledgerTopic: string | null;
}): AgentWriters {
  return {
    async journal(message) {
      const bytes = encodeHcsMessage(JournalMessageSchema, message);
      return options.hcs.submit(options.key, options.account, options.journalTopic, bytes);
    },
    async ledger(line) {
      if (options.ledgerTopic === null) throw new Error("this agent has no ledger topic");
      const bytes = encodeHcsMessage(LedgerLineMessageSchema, { v: 1, type: "ledger-line", line }, { singleChunk: true });
      return options.hcs.submit(options.key, options.account, options.ledgerTopic, bytes);
    },
  };
}
