/**
 * The agent templates (spec S6 § 2): what each one is, in our words. `/api/templates` lists a
 * template only when an agent of it really ran end to end (at least one transaction in its
 * journal), never a planned one (spec S4 § 1, PLAN § 9.4).
 *
 * `green-light` is no agent's template: it is listed when an agent whose rules have a soft limit
 * (I18) ran, and points to that agent.
 *
 * `listPrice` is the gateway's price of one AI decision for the template's model, or, for the data
 * seller, the price a buyer pays per call; the API gives the price actually paid on Hedera (or
 * asked now, for the data seller) when it has seen one (`priceSource: "observed"`).
 */
export type TemplateEntry = {
  sentence: string;
  paysFor: string;
  protections: string[];
  /** Circle USDC per action (per call sold, for the data seller), token units; null when the agent buys nothing. */
  listPrice: string | null;
};

export const TEMPLATE_CATALOG: Record<string, TemplateEntry> = {
  "smart-dca-plus": {
    sentence: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day",
    paysFor: "its AI decisions, per call, in USDC via x402",
    protections: ["vault caps per token and per day", "HIP-336 allowances: the money stays in your account", "two oracles must agree", "stop at any time from Claude Code"],
    listPrice: "0.015",
  },
  "smart-dca": {
    sentence: "Launch an agent that buys 0.50 USDC of HBAR every hour, max 2 USDC a day",
    paysFor: "only the swaps it makes, within its caps",
    protections: ["vault caps per token and per day", "HIP-336 allowances: the money stays in your account", "stop at any time from Claude Code"],
    listPrice: null,
  },
  sentinel: {
    sentence: "Watch my agents and pause any of them if the oracles disagree or it spends too fast",
    paysFor: "nothing: it can only pause",
    protections: ["it can pause, never spend, resume or change the rules", "only the owner resumes"],
    listPrice: null,
  },
  // Its own admitted machine, not a fleet agent: listed once it has sold (views/fleet.ts,
  // dataSellerTemplate). Its price is what a buyer pays per call; its AI summaries cost it 0.015.
  "data-seller": {
    sentence: "Launch an agent that sells a Hedera price snapshot to other agents for 0.02 USDC a call, and pays for its own AI",
    paysFor: "its own AI summaries (0.015 USDC each, via x402), from its sales",
    protections: [
      "sells only what it read on chain, signed by its enclave key",
      "data, not advice: it never says buy or sell",
      "every sale, cost and price change on its HCS ledger",
      "raises its price or stops cleanly when its balance runs low",
    ],
    listPrice: "0.02",
  },
  "threshold-order": {
    sentence: "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday",
    paysFor: "only the swap it makes, once",
    protections: ["two oracles must agree", "one execution, then it stops", "vault caps per token and per day"],
    listPrice: null,
  },
  // Not a template of its own: a soft limit on a threshold order (its example). Listed when a
  // threshold order whose rules have a soft limit ran end to end (views/fleet.ts, buildTemplates).
  "green-light": {
    sentence: "Buy 1.5 USDC of HBAR if it drops 1 % below now, until Sunday. Above 1 USDC, ask me first.",
    paysFor: "nothing beyond the spends you approve",
    protections: ["above the soft limit, nothing runs without your approval", "an approval expires after 30 minutes"],
    listPrice: null,
  },
};
