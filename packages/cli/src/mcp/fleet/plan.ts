/**
 * `fleet_plan`: transcribes the person's sentence into numbered rules and a total budget (spec S6
 * § 4, spec S7 § 7). It signs nothing and recommends nothing: asked what to buy, it says that we
 * transcribe the person's rule and never recommend (CRITIQUE I8, spec S6 § 7).
 *
 * Pure: no I/O. The rules are built with the sdk (`buildVaultRules`), so the text published in
 * `set-rules` and given to the vault is their canonical JSON (`canonicalRulesJson`).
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
/** One AI decision bought from the gateway (x402, spec S2 § 2): 0.015 Circle USDC. */
export const AI_DECISION_PRICE = 15_000n;
/** HBAR sent to the agent at its birth (spec S6 § 1: about 25). */
export const AGENT_HBAR_TINYBARS = 2_500_000_000n;
const DAY = 86_400;
const DRAFT_TTL_SECONDS = 24 * 3600;

export type PlanError = { code: "no-recommendation" | "invalid-input" | "not-supported"; message: string };

export type PlanContext = {
  nowMs: number;
  /** The names already used by the owner's agents (`agents.json`). */
  takenNames: readonly string[];
  /** The owner's agents that have a vault (the Sentinel can watch them). */
  vaultAgents: readonly string[];
  /** Random hex for the draft id (6 characters). */
  randomHex: string;
};

const RECOMMENDATION =
  /\b(?:what|which)\b[^.?!]*\b(?:should|to|do you)\b[^.?!]*\b(?:buy|sell|invest|hold)\b|\brecommend|\badvi[cs]e\b|\bbest\s+(?:coin|token|asset|investment|crypto|trade)s?\b|\bshould\s+i\s+(?:buy|sell|invest|hold)\b/i;

const NUMBER = "(\\d+(?:\\.\\d{1,6})?)";

function firstMatch(text: string, patterns: RegExp[]): string | null {
  for (const re of patterns) {
    const m = re.exec(text);
    if (m?.[1] !== undefined) return m[1];
  }
  return null;
}

/** Seconds between turns: "every hour", "every 10 minutes", "every 2 hours"; default 1 hour. */
export function readPeriod(text: string): number {
  const minutes = /\bevery\s+(\d+)\s*(?:min|mins|minute|minutes)\b/i.exec(text);
  if (minutes) return Math.max(60, Number(minutes[1]) * 60);
  const hours = /\bevery\s+(\d+)\s*(?:h|hr|hrs|hour|hours)\b/i.exec(text);
  if (hours) return Math.min(7 * DAY, Number(hours[1]) * 3600);
  if (/\bevery\s+minute\b/i.test(text)) return 60;
  return 3600;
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

/** The Circle USDC top-up cap for the AI decisions: 24 decisions a day cost 0.36, rounded up to 0.40 (spec S6 § 2). */
export function aiDailyCap(turnSeconds: number): bigint {
  const turnsPerDay = BigInt(Math.ceil(DAY / turnSeconds));
  const withMargin = (turnsPerDay * AI_DECISION_PRICE * 11n) / 10n;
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
 * The only swaps Smart DCA+ may make: SaucerSwap USDC `0.0.5449` → WHBAR `0.0.15058`, on the V2
 * pool at 0.3 % and on the V1 pair. `minRate` 0 (only a non-zero minimum output): the test pools
 * price HBAR about 47 times above the oracles (test S9), so a floor must come from the pools
 * themselves, after test S9/S7 (contracts review, decision 2).
 */
export function smartDcaSwapRoutes() {
  const { saucerUsdc } = HEDERA_TESTNET_EXTERNAL;
  return [
    { venue: "V2" as const, path: swapPathV2([saucerUsdc.tokenId, WHBAR_TOKEN_ID], [SMART_DCA_V2_FEE]), minRate: 0 },
    { venue: "V1" as const, path: swapPathV1([saucerUsdc.tokenId, WHBAR_TOKEN_ID]), minRate: 0 },
  ];
}

/**
 * Smart DCA+ rules: SaucerSwap USDC (trading) first, Circle USDC (the agent's AI) second, both
 * routers and their exact USDC → WHBAR routes. No pay recipient: a router there would make
 * `createVault` revert, and the agent pays the gateway from its own account (`topUp`).
 */
export function smartDcaRules(input: { dailyCap: bigint; maxPerOp: bigint; topUpDailyCap: bigint; endsAt: number }): VaultRules {
  const { saucerUsdc, usdc, saucerswap } = HEDERA_TESTNET_EXTERNAL;
  return buildVaultRules({
    template: "smart-dca-plus",
    tokens: [
      { token: saucerUsdc.tokenId, dailyCap: input.dailyCap, maxPerOp: input.maxPerOp },
      { token: usdc.tokenId, dailyCap: input.topUpDailyCap, maxPerOp: input.topUpDailyCap },
    ],
    topUpToken: usdc.tokenId,
    topUpDailyCap: input.topUpDailyCap,
    recipients: [],
    routerV2: saucerswap.swapRouterV2.contractId,
    routerV1: saucerswap.routerV1.contractId,
    endsAt: input.endsAt,
    swapRoutes: smartDcaSwapRoutes(),
  });
}

export function transcribe(instruction: string, ctx: PlanContext): { ok: true; stored: StoredDraft } | { ok: false; error: PlanError } {
  const text = instruction.replace(/\s+/g, " ").trim();
  if (RECOMMENDATION.test(text)) {
    return { ok: false, error: { code: "no-recommendation", message: "We do not recommend anything; we transcribe your rule. Say what to buy, how much at most and for how long." } };
  }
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
        createdAt: new Date(ctx.nowMs).toISOString(),
      },
    };
  }

  if (/\bsell\b|\bif it (?:drops|falls|goes)\b|\bbelow\b|\blimit order\b|\bstop[- ]loss\b/i.test(text)) {
    return { ok: false, error: { code: "not-supported", message: "Only Smart DCA+ (buying HBAR with USDC on SaucerSwap) and the Sentinel are delivered; this rule is not." } };
  }
  if (!/\bbuy\b|\bdca\b|\baccumulate\b/i.test(text) || !/\bhbar\b/i.test(text)) {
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

  const topUpDailyCap = aiDailyCap(turnSeconds);
  const budgetUsdc = dailyCap * BigInt(days);
  const budgetAi = topUpDailyCap * BigInt(days);
  const hbar = AGENT_HBAR_TINYBARS;
  const rules = smartDcaRules({ dailyCap, maxPerOp, topUpDailyCap, endsAt });
  const template = templateLabel("smart-dca-plus");
  const draft: Draft = DraftSchema.parse({
    draftId: id,
    summary: `Draft: ${template} · ${money(maxPerOp)}/trade · ${money(dailyCap)}/day · ${days} days · total budget ${whole(budgetUsdc)} USDC + ${money(budgetAi)} USDC AI + ${formatHbar(hbar)} HBAR`.slice(0, 160),
    template,
    aiModel: aiModelLabel(DEFAULT_AI_MODEL),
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
      aiModelId: DEFAULT_AI_MODEL,
      turnSeconds,
      days,
      budget: { saucerUsdc: budgetUsdc.toString(), circleUsdc: budgetAi.toString(), hbar: hbar.toString() },
      watch: [],
      createdAt: new Date(ctx.nowMs).toISOString(),
    },
  };
}

/** The rules again, with the end date counted from the launch (the dialog shows these final values). */
export function rulesAtLaunch(stored: StoredDraft, nowMs: number): VaultRules {
  const endsAt = Math.floor(nowMs / 1000) + stored.days * DAY;
  if (stored.templateId === "sentinel") return noSpendRules(endsAt, "sentinel");
  const tokens = stored.draft.rules.tokens;
  return smartDcaRules({
    dailyCap: BigInt(tokens[0]!.dailyCap),
    maxPerOp: BigInt(tokens[0]!.maxPerOp),
    topUpDailyCap: BigInt(stored.draft.rules.topUpDailyCap),
    endsAt,
  });
}
