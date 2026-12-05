/**
 * `fleet_plan`: transcribes the person's sentence into numbered rules and a total budget (spec S6
 * § 4, spec S7 § 7). It signs nothing and recommends nothing: asked what to buy, it says that we
 * transcribe the person's rule and never recommend (CRITIQUE I8, spec S6 § 7).
 *
 * Pure: no I/O. The rules are built with the sdk (`buildVaultRules`), so the text published in
 * `set-rules` and given to the vault is their canonical JSON (`canonicalRulesJson`).
 *
 * Three drafts:
 * - Smart DCA+ ("buy HBAR every hour when it's cheap, max 2 USDC a day, for a week"), with its AI
 *   decisions, or without ("… without AI": `aiModel` null, no top-up);
 * - the threshold order ("Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday", spec S6
 *   § 2 quater): one swap, no AI; its amount is both caps of the rules, its end date `endsAt`, its
 *   threshold a param of the fleet host's recipe (relative to the price at its start, read by the host);
 * - the Sentinel ("watch my agents …").
 * The green light ("Above 1 USDC, ask me first", § 2 quinquies) is a soft limit added to the first
 * two (`softLimit` of the trading token); it must be under the per-operation maximum, or it would
 * never trigger, and the plan says so.
 */
import {
  aiModelLabel,
  buildVaultRules,
  DraftSchema,
  formatHbar,
  formatUsdc,
  HEDERA_TESTNET_EXTERNAL,
  parseUsdc,
  swapPathV1,
  swapPathV2,
  templateLabel,
  WHBAR_TOKEN_ID,
  type Draft,
  type VaultRules,
} from "@am/sdk";
import type { StoredDraft } from "./files.ts";

export const DEFAULT_AI_MODEL = "deepseek/deepseek-v4.1-flash-1017";
/** One AI decision bought from the gateway with the default model (x402, spec S2 § 2): 0.015 Circle USDC. */
export const AI_DECISION_PRICE = 15_000n;
/**
 * One decision's price per model, as the gateway sells it (spec S2 § 2, `GATEWAY_MODELS` of
 * `enclave/gateway`: a pack of 10 divided by 10). The AI cap of a draft is priced with its model.
 */
export const AI_DECISION_PRICES: Readonly<Record<string, bigint>> = {
  [DEFAULT_AI_MODEL]: AI_DECISION_PRICE,
  "z-ai/glm-5.3": 50_000n,
};

/**
 * The price of one decision for a draft: the model's own (a model we do not know: the dearest we
 * know, the cap is a ceiling), or the host's when it says more (its `AI_MAX_PRICE`, in `/health`).
 */
export function aiDecisionPrice(modelId: string, hostPrice: bigint | null = null): bigint {
  const dearest = Object.values(AI_DECISION_PRICES).reduce((a, b) => (b > a ? b : a), AI_DECISION_PRICE);
  const own = AI_DECISION_PRICES[modelId] ?? dearest;
  return hostPrice !== null && hostPrice > own ? hostPrice : own;
}
/** HBAR sent to the agent at its birth (spec S6 § 1: about 25). */
export const AGENT_HBAR_TINYBARS = 2_500_000_000n;
const DAY = 86_400;
const DRAFT_TTL_SECONDS = 24 * 3600;

export type PlanError = { code: "no-recommendation" | "invalid-input" | "not-supported"; message: string };

/** The threshold order looks every 5 minutes and writes a heartbeat every 30 (the panel's 2-turn rule). */
export const THRESHOLD_ORDER_TURN_SECONDS = 1800;

export type PlanContext = {
  nowMs: number;
  /** The names already used by the owner's agents: `agents.json`, and the indexer's names for this owner when it answers (B13). */
  takenNames: readonly string[];
  /** The owner's agents that have a vault (the Sentinel can watch them). */
  vaultAgents: readonly string[];
  /** Random hex for the draft id (6 characters). */
  randomHex: string;
  /**
   * The model the fleet host buys AI decisions from (its `/health`): drafts with AI name it, so the
   * host never refuses the launch after the vault exists. Absent or null: `DEFAULT_AI_MODEL`.
   */
  hostAiModel?: string | null;
  /** The host's price of one decision at most (its `/health`), base units; absent or null: the model's own. */
  hostAiPrice?: bigint | null;
  /** Our site's https origin (the MCP's API base), to point at a page; absent or null: the page's path only. */
  siteUrl?: string | null;
};

/** The data seller's page on our site (spec S6 § 2 ter): how to buy its snapshot. */
export const DATA_SELLER_PAGE = "/data-seller";

/**
 * The data seller's sentence ("Launch an agent that sells a Hedera price snapshot to other agents
 * for 0.02 USDC a call…", the template list): it is a machine of its own (role `data-seller`), not
 * an agent of the fleet host, so `fleet_plan` cannot launch it.
 */
export function asksForDataSeller(text: string): boolean {
  return /\bdata[- ]seller\b/i.test(text) || (/\bsells?\b|\bselling\b/i.test(text) && /\bsnapshots?\b|\bprice\s+feeds?\b|\bmarket\s+data\b/i.test(text));
}

function dataSellerRefusal(siteUrl: string | null | undefined): PlanError {
  const page = siteUrl && /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(siteUrl) && !/\.invalid(?::\d+)?$/i.test(siteUrl) ? `${siteUrl}${DATA_SELLER_PAGE}` : `our site's ${DATA_SELLER_PAGE} page`;
  return {
    code: "not-supported",
    message: `The data seller is a machine of its own, not an agent this tool launches. To buy its snapshot (x402, Circle USDC on Hedera testnet), see ${page}.`,
  };
}

const RECOMMENDATION =
  /\b(?:what|which)\b[^.?!]*\b(?:should|to|do you)\b[^.?!]*\b(?:buy|sell|invest|hold)(?:s|ing)?\b|\brecommend|\badvi[cs]e\b|\bbest\s+(?:coin|token|asset|investment|crypto|trade)s?\b|\bshould\s+(?:i|we)\b[^.?!]*\b(?:buy|sell|invest|hold)(?:s|ing)?\b|\bworth\s+(?:buying|holding)\b|\bgood\s+(?:time|moment|idea)\s+to\s+(?:\w+\s+)?buy(?:ing)?\b/i;

const NUMBER = "(\\d+(?:\\.\\d{1,6})?)";

function firstMatch(text: string, patterns: RegExp[]): string | null {
  for (const re of patterns) {
    const m = re.exec(text);
    if (m?.[1] !== undefined) return m[1];
  }
  return null;
}

/** The cadence of an agent whose sentence names none, with or without AI: one turn (one AI decision at most) an hour. */
export const DEFAULT_TURN_SECONDS = 3600;
/** Above this total AI budget (Circle USDC base units), the I15 dialog warns: 5 USDC. */
export const AI_BUDGET_WARN = 5_000_000n;
/**
 * Above this total AI budget, `fleet_plan` refuses (and `fleet_launch` refuses an older draft):
 * 20 USDC. An AI decision every minute for 3 days drafts 71.28 USDC (rehearsal 2), and the vault
 * gets an allowance of all of it.
 */
export const AI_BUDGET_MAX = 20_000_000n;

/** Seconds between turns: "every hour", "every 10 minutes", "every 2 hours"; default 1 hour. */
export function readPeriod(text: string): number {
  const minutes = /\bevery\s+(\d+)\s*(?:min|mins|minute|minutes)\b/i.exec(text);
  if (minutes) return Math.max(60, Number(minutes[1]) * 60);
  const hours = /\bevery\s+(\d+)\s*(?:h|hr|hrs|hour|hours)\b/i.exec(text);
  if (hours) return Math.min(7 * DAY, Number(hours[1]) * 3600);
  if (/\bevery\s+minute\b/i.test(text)) return 60;
  return DEFAULT_TURN_SECONDS;
}

/** "every 1 h", "every 10 min", "every 1 min": the cadence, as the draft and the dialog say it. */
export function cadenceText(turnSeconds: number): string {
  if (turnSeconds % 3600 === 0) return `every ${turnSeconds / 3600} h`;
  if (turnSeconds % 60 === 0) return `every ${turnSeconds / 60} min`;
  return `every ${turnSeconds} s`;
}

/** AI decisions a day at most: one per turn. */
export function aiTurnsPerDay(turnSeconds: number): number {
  return Math.ceil(DAY / turnSeconds);
}

/** Days: "for a week", "for 3 days", "for 2 weeks"; default 7; 30 at most. */
export function readDays(text: string): number {
  const weeks = /\bfor\s+(\d+)\s*weeks?\b/i.exec(text);
  if (weeks) return Math.min(30, Number(weeks[1]) * 7);
  const days = /\bfor\s+(\d+)\s*days?\b/i.exec(text);
  if (days) return Math.min(30, Math.max(1, Number(days[1])));
  if (/\bfor\s+a\s+day\b/i.test(text)) return 1;
  if (/\bfor\s+a\s+month\b/i.test(text)) return 30;
  return 7;
}

/** The green light: "above 1 USDC, ask me first", "ask me before any trade over 0.40 USDC"; null when not said. */
export function readSoftLimit(text: string): string | null {
  return firstMatch(text, [
    new RegExp(`\\b(?:above|over|more than|beyond)\\s*\\$?${NUMBER}\\s*(?:usdc|\\$|dollars?)?\\s*[,;:]?\\s*(?:please\\s+)?(?:ask|check with|ping)\\s+me\\b`, "i"),
    new RegExp(`\\b(?:ask|check with)\\s+me\\s+(?:first\\s+)?(?:before\\s+)?(?:\\w+\\s+){0,4}?(?:above|over|more than|beyond)\\s*\\$?${NUMBER}`, "i"),
  ]);
}

/** "without AI", "no AI", "rule only": the agent decides by its rule alone (`aiModel` null). */
export function saysNoAi(text: string): boolean {
  return /\b(?:without|no)\s+(?:an?\s+)?ai\b|\brules?\s+only\b/i.test(text);
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

/**
 * "until Sunday": the end of that day, 24:00 UTC (today's when today is that day); "until
 * tomorrow" likewise. Null when the sentence names no such day.
 */
export function readUntil(text: string, nowSeconds: number): number | null {
  const m = /\buntil\s+(?:the\s+end\s+of\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|tomorrow|today|tonight)\b/i.exec(text);
  if (!m) return null;
  const word = m[1]!.toLowerCase();
  const today = new Date(nowSeconds * 1000).getUTCDay();
  const ahead = word === "today" || word === "tonight" ? 0 : word === "tomorrow" ? 1 : (WEEKDAYS.indexOf(word as (typeof WEEKDAYS)[number]) - today + 7) % 7;
  const startOfToday = Math.floor(nowSeconds / DAY) * DAY;
  return startOfToday + (ahead + 1) * DAY;
}

/**
 * The Circle USDC top-up cap for the AI decisions, one per turn plus 10 %, rounded up to a cent:
 * 24 Flash decisions a day cost 0.36, cap 0.40 (spec S6 § 2); 24 GLM-5.3 decisions cost 1.20, cap 1.32.
 */
export function aiDailyCap(turnSeconds: number, pricePerDecision: bigint = AI_DECISION_PRICE): bigint {
  const turnsPerDay = BigInt(aiTurnsPerDay(turnSeconds));
  const withMargin = (turnsPerDay * pricePerDecision * 11n) / 10n;
  const step = 10_000n; // 0.01 USDC
  return ((withMargin + step - 1n) / step) * step;
}

const money = (value: bigint) => formatUsdc(value, { minFractionDigits: 2 });
const whole = (value: bigint) => formatUsdc(value);

function draftId(randomHex: string): string {
  return `draft-${randomHex.toLowerCase().replace(/[^0-9a-f]/g, "").padEnd(6, "0").slice(0, 6)}`;
}

function nextName(prefix: string, taken: readonly string[]): string {
  for (let i = 1; ; i++) if (!taken.includes(`${prefix}-${i}`)) return `${prefix}-${i}`;
}

/** Zero-spend rules for an agent without a vault (the Sentinel): nothing can be spent with them. */
function noSpendRules(endsAt: number, template: string): VaultRules {
  return buildVaultRules({
    template,
    tokens: [{ token: HEDERA_TESTNET_EXTERNAL.usdc.tokenId, dailyCap: 0, maxPerOp: 0 }],
    topUpToken: HEDERA_TESTNET_EXTERNAL.usdc.tokenId,
    topUpDailyCap: 0,
    recipients: [],
    endsAt,
  });
}

/** The SaucerSwap V2 pool fee of SaucerSwap USDC / WHBAR (pool n° 91, test S9): 0.3 % = `0x000bb8`. */
export const SMART_DCA_V2_FEE = 3000;

/**
 * The price floor `fleet_launch` sets on each route (red team goal 6): half the rate the pool gives
 * now for the per-operation maximum. The vault refuses any swap whose minimum output is under it,
 * whatever the fleet host sends, so a hacked host (or a bug in it) cannot sell the day's cap at any
 * price. Half, not tighter: the test pools are thin and anyone can trade them, and an owner can only
 * raise a floor while an agent runs (`setSwapRoute`), never lower it. Never from an oracle: the test
 * pools price HBAR about 47 times above the oracles (test S9).
 */
export const ROUTE_FLOOR_BPS = 5000;

/** Each route's floor (`minRate`), or null for a route that did not quote (it is then left out of the rules). */
export type RouteFloors = { V2: bigint | null; V1: bigint | null };

/** `minRate` (least output per unit of input × 1e18, base units) for a quote of `amountOut` for `amountIn`: `ROUTE_FLOOR_BPS` of its rate. */
export function routeFloor(amountIn: bigint, amountOut: bigint): bigint {
  if (amountIn <= 0n || amountOut <= 0n) return 0n;
  return (amountOut * 10n ** 18n * BigInt(ROUTE_FLOOR_BPS)) / (amountIn * 10_000n);
}

/** A `minRate` of SaucerSwap USDC (6 decimals) → WHBAR (8 decimals) as HBAR per USDC, 4 decimals, rounded down. */
export function hbarPerUsdc(minRate: bigint): string {
  const tinybars = minRate / 10n ** 12n;
  return `${tinybars / 10n ** 8n}.${(tinybars % 10n ** 8n).toString().padStart(8, "0").slice(0, 4)}`;
}

/** The floors of a rules' routes (0 = none). */
export function floorsOfRules(rules: VaultRules): RouteFloors {
  const of = (venue: "V2" | "V1") => {
    const route = rules.swapRoutes.find((r) => r.venue === venue);
    return route === undefined ? null : BigInt(route.minRate ?? 0);
  };
  return { V2: of("V2"), V1: of("V1") };
}

/**
 * The only swaps Smart DCA+ (and the threshold order) may make: SaucerSwap USDC `0.0.5449` → WHBAR
 * `0.0.15058`, on the V2 pool at 0.3 % and on the V1 pair. With `floors`, each route carries its
 * floor (`minRate`) and a route without one (it did not quote) is left out; without, `minRate` 0
 * (only a non-zero minimum output): a draft made while the pools could not be quoted, whose floor
 * `fleet_launch` sets.
 */
export function smartDcaSwapRoutes(floors: RouteFloors | null = null) {
  const { saucerUsdc } = HEDERA_TESTNET_EXTERNAL;
  const routes = [
    { venue: "V2" as const, path: swapPathV2([saucerUsdc.tokenId, WHBAR_TOKEN_ID], [SMART_DCA_V2_FEE]), minRate: 0n },
    { venue: "V1" as const, path: swapPathV1([saucerUsdc.tokenId, WHBAR_TOKEN_ID]), minRate: 0n },
  ];
  if (floors === null) return routes;
  return routes.flatMap((r) => {
    const floor = floors[r.venue];
    return floor === null || floor <= 0n ? [] : [{ ...r, minRate: floor }];
  });
}

export type SwapRoutes = ReturnType<typeof smartDcaSwapRoutes>;

/**
 * Smart DCA+ rules: SaucerSwap USDC (trading) first, Circle USDC (the agent's AI) second, both
 * routers and their exact USDC → WHBAR routes. No pay recipient: a router there would make
 * `createVault` revert, and the agent pays the gateway from its own account (`topUp`).
 */
export function smartDcaRules(input: { dailyCap: bigint; maxPerOp: bigint; topUpDailyCap: bigint; endsAt: number; softLimit?: bigint | null; swapRoutes?: SwapRoutes }): VaultRules {
  const { saucerUsdc, usdc, saucerswap } = HEDERA_TESTNET_EXTERNAL;
  const soft = input.softLimit ? { softLimit: input.softLimit } : {};
  // Without AI (top-up cap 0), Circle USDC is not in the rules at all: nothing to top up.
  const ai = input.topUpDailyCap > 0n;
  return buildVaultRules({
    template: "smart-dca-plus",
    tokens: [
      { token: saucerUsdc.tokenId, dailyCap: input.dailyCap, maxPerOp: input.maxPerOp, ...soft },
      ...(ai ? [{ token: usdc.tokenId, dailyCap: input.topUpDailyCap, maxPerOp: input.topUpDailyCap }] : []),
    ],
    topUpToken: ai ? usdc.tokenId : saucerUsdc.tokenId,
    topUpDailyCap: input.topUpDailyCap,
    recipients: [],
    routerV2: saucerswap.swapRouterV2.contractId,
    routerV1: saucerswap.routerV1.contractId,
    endsAt: input.endsAt,
    swapRoutes: input.swapRoutes ?? smartDcaSwapRoutes(),
  });
}

/**
 * The threshold order's rules: SaucerSwap USDC only, the order's amount as its daily cap and
 * per-operation maximum (one order a day at most, whatever happens; the fleet host makes it once),
 * no top-up and no pay recipient (no AI), the same two routes as Smart DCA+, and its end date.
 */
export function thresholdOrderRules(input: { amount: bigint; endsAt: number; softLimit?: bigint | null; swapRoutes?: SwapRoutes }): VaultRules {
  const { saucerUsdc, saucerswap } = HEDERA_TESTNET_EXTERNAL;
  return buildVaultRules({
    template: "threshold-order",
    tokens: [{ token: saucerUsdc.tokenId, dailyCap: input.amount, maxPerOp: input.amount, ...(input.softLimit ? { softLimit: input.softLimit } : {}) }],
    topUpToken: saucerUsdc.tokenId,
    topUpDailyCap: 0,
    recipients: [],
    routerV2: saucerswap.swapRouterV2.contractId,
    routerV1: saucerswap.routerV1.contractId,
    endsAt: input.endsAt,
    swapRoutes: input.swapRoutes ?? smartDcaSwapRoutes(),
  });
}

/** The soft limit read from the sentence, checked against the per-operation maximum (I18: under it, or it never triggers). */
function softLimitOf(text: string, maxPerOp: bigint, what: string): { ok: true; value: bigint | null } | { ok: false; error: PlanError } {
  const said = readSoftLimit(text);
  if (said === null) return { ok: true, value: null };
  let value: bigint;
  try {
    value = parseUsdc(said);
  } catch {
    return { ok: false, error: { code: "invalid-input", message: "The amount after \"ask me\" must be a plain number of USDC with at most 6 decimals." } };
  }
  if (value <= 0n) return { ok: false, error: { code: "invalid-input", message: "The amount above which to ask you must be above zero." } };
  if (value >= maxPerOp) {
    return {
      ok: false,
      error: {
        code: "invalid-input",
        message: `"Ask me above ${money(value)} USDC" would never trigger: ${what} is at most ${money(maxPerOp)} USDC. Name a lower amount, or allow more ${what === "the order" ? "in the order" : "per trade"}.`,
      },
    };
  }
  return { ok: true, value };
}

const percentText = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : bps % 10 === 0 ? 1 : 2)} %`;
const isoDate = (seconds: number) => new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The threshold order ("Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday"). */
function transcribeThresholdOrder(text: string, ctx: PlanContext, id: string, expiresAt: string): { ok: true; stored: StoredDraft } | { ok: false; error: PlanError } {
  const now = Math.floor(ctx.nowMs / 1000);
  if (!/\bhbar\b/i.test(text)) return { ok: false, error: { code: "not-supported", message: "The threshold order buys HBAR with SaucerSwap USDC only." } };
  const amountText = firstMatch(text, [
    new RegExp(`\\bbuy(?:s|ing)?\\s+\\$?${NUMBER}\\s*(?:usdc|\\$|dollars?)`, "i"),
    new RegExp(`\\$?${NUMBER}\\s*(?:usdc|\\$|dollars?)\\s+(?:of|worth of|in)\\s+hbar\\b`, "i"),
  ]);
  if (amountText === null) {
    return { ok: false, error: { code: "invalid-input", message: "Say how much to buy, in USDC, e.g. \"Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday\"." } };
  }
  const percentMatch = new RegExp(`${NUMBER}\\s*(?:%|percent\\b)`, "i").exec(text);
  if (percentMatch === null) {
    return { ok: false, error: { code: "not-supported", message: "Say the threshold as a share below the price now (\"if it drops 1 % below now\"); a fixed price is not supported." } };
  }
  let amount: bigint;
  try {
    amount = parseUsdc(amountText);
  } catch {
    return { ok: false, error: { code: "invalid-input", message: "The amount must be a plain number of USDC with at most 6 decimals." } };
  }
  if (amount <= 0n) return { ok: false, error: { code: "invalid-input", message: "The amount must be above zero." } };
  if (amount > parseUsdc("1000")) return { ok: false, error: { code: "invalid-input", message: "This testnet demo caps an order at 1000 USDC." } };
  const thresholdBps = Math.round(Number(percentMatch[1]) * 100);
  if (!Number.isFinite(thresholdBps) || thresholdBps < 10 || thresholdBps > 5000) {
    return { ok: false, error: { code: "invalid-input", message: "The threshold must be between 0.1 % and 50 % below the price now." } };
  }
  const until = readUntil(text, now);
  const endsAt = until ?? now + readDays(text) * DAY;
  if (endsAt - now < 3600) return { ok: false, error: { code: "invalid-input", message: "The order must last at least an hour: name a later end." } };
  if (endsAt - now > 30 * DAY) return { ok: false, error: { code: "invalid-input", message: "An order lasts 30 days at most." } };
  const soft = softLimitOf(text, amount, "the order");
  if (!soft.ok) return soft;
  const days = Math.max(1, Math.ceil((endsAt - now) / DAY));
  const hbar = AGENT_HBAR_TINYBARS;
  const rules = thresholdOrderRules({ amount, endsAt, softLimit: soft.value });
  const template = templateLabel("threshold-order");
  const ask = soft.value === null ? "" : ` · asks you above ${money(soft.value)}`;
  const draft: Draft = DraftSchema.parse({
    draftId: id,
    summary: `Draft: ${template} · buy ${money(amount)} USDC of HBAR once at −${percentText(thresholdBps)} · until ${isoDate(endsAt).slice(0, 10)}${ask} · total budget ${whole(amount)} USDC + ${formatHbar(hbar)} HBAR`.slice(0, 160),
    template,
    aiModel: null,
    maxPerOperation: money(amount),
    dailyCap: money(amount),
    days,
    budgetUsdc: whole(amount),
    budgetAiUsdc: "0",
    budgetHbar: formatHbar(hbar),
    rules,
    expiresAt,
  });
  return {
    ok: true,
    stored: {
      draft,
      templateId: "threshold-order",
      name: nextName("order", ctx.takenNames),
      aiModelId: null,
      turnSeconds: THRESHOLD_ORDER_TURN_SECONDS,
      days,
      // One execution: the most it can ever spend is the order's amount.
      budget: { saucerUsdc: amount.toString(), circleUsdc: "0", hbar: hbar.toString() },
      watch: [],
      params: { thresholdBps },
      endsAt: until,
      createdAt: new Date(ctx.nowMs).toISOString(),
    },
  };
}

export function transcribe(instruction: string, ctx: PlanContext): { ok: true; stored: StoredDraft } | { ok: false; error: PlanError } {
  const text = instruction.replace(/\s+/g, " ").trim();
  if (RECOMMENDATION.test(text)) {
    return { ok: false, error: { code: "no-recommendation", message: "We do not recommend anything; we transcribe your rule. Say what to buy, how much at most and for how long." } };
  }
  if (asksForDataSeller(text)) return { ok: false, error: dataSellerRefusal(ctx.siteUrl) };
  const now = Math.floor(ctx.nowMs / 1000);
  const days = readDays(text);
  const turnSeconds = readPeriod(text);
  const endsAt = now + days * DAY;
  const expiresAt = new Date((now + DRAFT_TTL_SECONDS) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const id = draftId(ctx.randomHex);

  if (/\b(?:watch|guard|sentinel|monitor)\b/i.test(text)) {
    const named = ctx.vaultAgents.filter((n) => new RegExp(`\\b${n.replace(/-/g, "\\-")}\\b`, "i").test(text));
    const watch = named.length > 0 ? named : [...ctx.vaultAgents];
    if (watch.length === 0) return { ok: false, error: { code: "invalid-input", message: "There is no agent with a vault to watch yet: launch one first." } };
    const hbar = AGENT_HBAR_TINYBARS;
    const draft: Draft = DraftSchema.parse({
      draftId: id,
      summary: `Draft: Sentinel · watches ${watch.join(", ")} · can only pause · ${days} days · total budget ${formatHbar(hbar)} HBAR`.slice(0, 160),
      template: templateLabel("sentinel"),
      aiModel: null,
      maxPerOperation: "0",
      dailyCap: "0",
      days,
      budgetUsdc: "0",
      budgetAiUsdc: "0",
      budgetHbar: formatHbar(hbar),
      rules: noSpendRules(endsAt, "sentinel"),
      expiresAt,
    });
    return {
      ok: true,
      stored: {
        draft,
        templateId: "sentinel",
        name: nextName("sentinel", ctx.takenNames),
        aiModelId: null,
        // It looks every 2 minutes and writes a heartbeat every 30 minutes (the panel's 2-turn rule).
        turnSeconds: 1800,
        days,
        budget: { saucerUsdc: "0", circleUsdc: "0", hbar: hbar.toString() },
        watch,
        params: {},
        endsAt: null,
        createdAt: new Date(ctx.nowMs).toISOString(),
      },
    };
  }

  if (/\bsell(?:s|ing)?\b|\bstop[- ]loss\b|\btake[- ]profit\b|\bif it (?:rises|goes up|climbs)\b/i.test(text)) {
    return { ok: false, error: { code: "not-supported", message: "Only buying HBAR is delivered (Smart DCA+, the threshold order) and the Sentinel; selling is not." } };
  }
  // "stop buying", "pause the agent that buys…": an order for an agent that exists, never a new draft
  if (/^(?:please\s+)?(?:pause|stop|kill|cancel|halt)\b|\b(?:stop|quit|cease|halt|pause|done|no(?:\s+more)?)\s+buying\b/i.test(text)) {
    return { ok: false, error: { code: "invalid-input", message: "This drafts a new agent. To pause or stop one, use fleet_pause or fleet_stop with its name." } };
  }
  if (/\bif\s+(?:it|hbar|the\s+price(?:\s+of\s+hbar)?|its\s+price)\s+(?:drops|falls|dips|goes\s+down)\b|\bwhen\s+(?:it|hbar|the\s+price)\s+(?:drops|falls|dips)\b|\bbelow\b|\blimit order\b|\bthreshold\b/i.test(text)) {
    if (!/\bbuy(?:s|ing)?\b/i.test(text)) return { ok: false, error: { code: "invalid-input", message: "Say what to buy and how much, e.g. \"Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday\"." } };
    return transcribeThresholdOrder(text, ctx, id, expiresAt);
  }
  // "buy", and "an agent that buys" / "buying": the sentence the product shows and the demo types (5/12)
  if (!/\bbuy(?:s|ing)?\b|\bdca\b|\baccumulate\b/i.test(text) || !/\bhbar\b/i.test(text)) {
    return { ok: false, error: { code: "invalid-input", message: "Say what to buy (HBAR), the most per day in USDC, and for how long, e.g. \"buy HBAR every hour when it's cheap, max 2 USDC a day, for a week\"." } };
  }

  const daily = firstMatch(text, [
    new RegExp(`\\b(?:max(?:imum)?|at most|up to)\\s*\\$?${NUMBER}\\s*(?:usdc|\\$|dollars?)?\\s*(?:a|per|each|/)\\s*day\\b`, "i"),
    new RegExp(`\\$?${NUMBER}\\s*(?:usdc|\\$|dollars?)\\s*(?:a|per|each|/)\\s*day\\b`, "i"),
  ]);
  const perOp = firstMatch(text, [
    new RegExp(`\\$?${NUMBER}\\s*(?:usdc|\\$|dollars?)?\\s*(?:a|per|each|/)\\s*(?:trade|buy|purchase|operation|order|time|hour)\\b`, "i"),
  ]);
  let dailyCap: bigint;
  let maxPerOp: bigint;
  try {
    dailyCap = daily === null ? parseUsdc("2") : parseUsdc(daily);
    maxPerOp = perOp === null ? (dailyCap / 4n < parseUsdc("0.5") ? dailyCap / 4n : parseUsdc("0.5")) : parseUsdc(perOp);
  } catch {
    return { ok: false, error: { code: "invalid-input", message: "The amounts must be plain numbers of USDC with at most 6 decimals." } };
  }
  if (dailyCap <= 0n || maxPerOp <= 0n) return { ok: false, error: { code: "invalid-input", message: "The amounts must be above zero." } };
  if (dailyCap > parseUsdc("1000")) return { ok: false, error: { code: "invalid-input", message: "This testnet demo caps a day at 1000 USDC." } };
  if (maxPerOp > dailyCap) maxPerOp = dailyCap;

  const soft = softLimitOf(text, maxPerOp, "a trade");
  if (!soft.ok) return soft;
  // Without AI the agent decides by its rule alone (`aiModel` null): no top-up, no AI budget.
  const aiModelId = saysNoAi(text) ? null : (ctx.hostAiModel ?? DEFAULT_AI_MODEL);
  // Priced with the drafted model: the vault's top-up cap is also the agent's daily AI limit on the host.
  const decisionPrice = aiModelId === null ? 0n : aiDecisionPrice(aiModelId, ctx.hostAiPrice ?? null);
  const topUpDailyCap = aiModelId === null ? 0n : aiDailyCap(turnSeconds, decisionPrice);
  const budgetUsdc = dailyCap * BigInt(days);
  const budgetAi = topUpDailyCap * BigInt(days);
  // A sane AI budget: the vault gets an allowance of all of it (rehearsal 2: "every minute" drafted 71.28 USDC for 3 days).
  if (budgetAi > AI_BUDGET_MAX) {
    // Only advice that passes: "every hour" if it fits; otherwise the most days it fits for, hourly
    const hourlyDaily = aiDailyCap(DEFAULT_TURN_SECONDS, decisionPrice);
    const hourly = hourlyDaily * BigInt(days);
    const fitDays = hourlyDaily > 0n ? AI_BUDGET_MAX / hourlyDaily : 0n;
    const advice =
      turnSeconds < DEFAULT_TURN_SECONDS && hourly <= AI_BUDGET_MAX
        ? `Say "every hour" (about ${money(hourly)} USDC) or "without AI".`
        : fitDays >= 1n
          ? `Say "every hour" for ${fitDays} ${fitDays === 1n ? "day" : "days"} at most (about ${money(hourlyDaily * fitDays)} USDC), or "without AI".`
          : `Say "without AI".`;
    return {
      ok: false,
      error: {
        code: "invalid-input",
        message: `An AI decision ${cadenceText(turnSeconds)} for ${days} days could cost ${money(budgetAi)} USDC (${aiTurnsPerDay(turnSeconds)} a day at ${formatUsdc(decisionPrice)} USDC, plus 10 %), over the ${whole(AI_BUDGET_MAX)} USDC an agent's AI may cost. ${advice}`,
      },
    };
  }
  const hbar = AGENT_HBAR_TINYBARS;
  const rules = smartDcaRules({ dailyCap, maxPerOp, topUpDailyCap, endsAt, softLimit: soft.value });
  const template = templateLabel("smart-dca-plus");
  const ask = soft.value === null ? "" : ` · asks you above ${money(soft.value)}`;
  // The AI's total cost, said with its count: "+ 2.80 USDC AI (24/day × 0.015)" (the short form if the line would be too long)
  const aiShort = ` + ${money(budgetAi)} USDC AI`;
  const aiLong = `${aiShort} (${aiTurnsPerDay(turnSeconds)}/day × ${formatUsdc(decisionPrice)})`;
  const line = (ai: string) => `Draft: ${template} · ${money(maxPerOp)}/trade · ${money(dailyCap)}/day · ${days} days${ask} · total budget ${whole(budgetUsdc)} USDC${ai} + ${formatHbar(hbar)} HBAR`;
  const summary = aiModelId === null ? line(" (no AI)") : line(aiLong).length <= 160 ? line(aiLong) : line(aiShort);
  const draft: Draft = DraftSchema.parse({
    draftId: id,
    summary: summary.slice(0, 160),
    template,
    aiModel: aiModelId === null ? null : aiModelLabel(aiModelId),
    maxPerOperation: money(maxPerOp),
    dailyCap: money(dailyCap),
    days,
    budgetUsdc: whole(budgetUsdc),
    budgetAiUsdc: money(budgetAi),
    budgetHbar: formatHbar(hbar),
    rules,
    expiresAt,
  });
  return {
    ok: true,
    stored: {
      draft,
      templateId: "smart-dca-plus",
      name: nextName("dca", ctx.takenNames),
      aiModelId,
      turnSeconds,
      days,
      budget: { saucerUsdc: budgetUsdc.toString(), circleUsdc: budgetAi.toString(), hbar: hbar.toString() },
      watch: [],
      params: { maxVenueGapBps: SMART_DCA_VENUE_GAP_BPS },
      endsAt: null,
      createdAt: new Date(ctx.nowMs).toISOString(),
    },
  };
}

/**
 * How far SaucerSwap's V1 and V2 quotes may differ before Smart DCA+ does nothing "in doubt": 50 %,
 * where the recipe's default is 25 %. Testnet's two test-USDC pools are thin and nobody arbitrages
 * them: V2 gives 26.7 % more HBAR than V1, the same at every turn since 4 Dec (measured 5/12), so
 * at 25 % the agent would never buy. Each swap still has its floor in the vault (50 % of the pool's
 * quote at launch) and its own minimum output; the agent always takes the venue that gives more.
 */
export const SMART_DCA_VENUE_GAP_BPS = 5000;

/**
 * The rules again, with the end date counted from the launch, and the routes' floors measured at
 * launch (`floors`; absent: the draft's routes as they are). The dialog shows these final values.
 */
export function rulesAtLaunch(stored: StoredDraft, nowMs: number, floors?: RouteFloors): VaultRules {
  // A fixed end ("until Sunday") stays; otherwise the days count from the launch.
  const endsAt = stored.endsAt ?? Math.floor(nowMs / 1000) + stored.days * DAY;
  if (stored.templateId === "sentinel") return noSpendRules(endsAt, "sentinel");
  const swapRoutes =
    floors !== undefined
      ? smartDcaSwapRoutes(floors)
      : stored.draft.rules.swapRoutes.map((r) => ({ venue: r.venue, path: r.path as `0x${string}`, minRate: BigInt(r.minRate ?? 0) }));
  return rulesWith(stored, endsAt, swapRoutes);
}

/** A trading draft's rules with this end date and these routes. */
function rulesWith(stored: StoredDraft, endsAt: number, swapRoutes: SwapRoutes): VaultRules {
  const tokens = stored.draft.rules.tokens;
  const softLimit = tokens[0]!.softLimit ? BigInt(tokens[0]!.softLimit) : null;
  if (stored.templateId === "threshold-order") return thresholdOrderRules({ amount: BigInt(tokens[0]!.maxPerOp), endsAt, softLimit, swapRoutes });
  return smartDcaRules({
    dailyCap: BigInt(tokens[0]!.dailyCap),
    maxPerOp: BigInt(tokens[0]!.maxPerOp),
    topUpDailyCap: BigInt(stored.draft.rules.topUpDailyCap),
    endsAt,
    softLimit,
    swapRoutes,
  });
}

/** " · floor ≥ 0.2119 HBAR/USDC" (the lowest of the routes' floors), or " · price floor set at launch". */
export function floorSummary(floors: RouteFloors | null): string {
  const set = floors === null ? [] : [floors.V2, floors.V1].filter((f): f is bigint => f !== null && f > 0n);
  if (set.length === 0) return " · price floor set at launch";
  return ` · floor ≥ ${hbarPerUsdc(set.reduce((a, b) => (b < a ? b : a)))} HBAR/USDC`;
}

/**
 * The draft with its routes' floors (`fleet_plan`, after quoting the pools for the per-operation
 * maximum; null: they could not be quoted, `fleet_launch` sets them), said at the end of its summary
 * (the AI's count is dropped first if the line would pass 160 characters).
 */
export function withRouteFloors(stored: StoredDraft, floors: RouteFloors | null): StoredDraft {
  if (stored.templateId === "sentinel") return stored;
  const rules = rulesWith(stored, stored.draft.rules.endsAt, smartDcaSwapRoutes(floors));
  const part = floorSummary(floors);
  const base = stored.draft.summary;
  const short = base.replace(/ \(\d+\/day × [0-9.]+\)/, "");
  const summary = (base + part).length <= 160 ? base + part : (short + part).slice(0, 160);
  return { ...stored, draft: DraftSchema.parse({ ...stored.draft, rules, summary }) };
}

