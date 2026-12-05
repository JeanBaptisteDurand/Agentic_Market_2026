/**
 * The one-sentence summary of a snapshot (spec S6 § 2 ter, step 2): **factual**, bought from our
 * gateway in x402 at most once every `windowMs` and kept, so one AI cost spreads over several
 * sales.
 *
 * - The purchase is the skill base's `PlanBuyer` (imported, never copied): the gateway's key
 *   admitted now for `inference`, its HPKE key read on chain (I1), the 402 checked before anything
 *   is signed (Hedera testnet, `exact`, Circle USDC, exactly the AI price, **I16**: `payTo` is a key
 *   admitted now for `inference` and the `agentWallet` of the gateway's ERC-8004 identity, and the
 *   **daily cap**), then the gateway's receipt. Each purchase becomes one `usdc-cost` line on
 *   `ledger-<agent>`, also when its text is refused.
 * - "Data, not advice" (spec S6 § 7), checked in three ways, since a word list alone lets
 *   paraphrased advice through:
 *   1. no advice, evaluative or imperative wording (buy, sell, should, recommend, swap, route,
 *      capture, deal, steal, attractive, good time, load up, worth, favorable, upside, you…), no
 *      link, code or instruction words (`filterReason` of the sdk);
 *   2. **every number in the sentence is one of the facts sent to the model** (or a plain
 *      conversion of one: basis points as a percent, an age in minutes or hours, the snapshot's
 *      date and time), after rounding or cutting; any other number is refused;
 *   3. the direction of the two comparisons is the facts' own: the pools giving "N times more HBAR"
 *      than the oracle when they give N times less, or the wrong venue giving "more HBAR", is
 *      refused.
 *   A refused summary is replaced by one built from the numbers (`numbersSummary`), which says so
 *   (`source: "numbers"`, `fallbackReason`).
 * - At most one attempt per window: a refused or failed purchase is not retried before the window
 *   ends (the numbers are used meanwhile). A purchase slower than `waitMs` does not hold the sale:
 *   that sale gets the numbers, and the purchase, when it ends, fills the cache.
 */
import { filterReason, formatUsdc, type LedgerLine } from "@am/sdk";
import type { Logger } from "@am/enclave-kit";
import { PlanPurchaseError, type Purchase } from "@am/skill-base";
import type { OracleFact, QuoteFact, Snapshot } from "./snapshot.ts";

/** The default model (spec S2 § 2): DeepSeek V4.1 Flash, 0.015 USDC a call. */
export const DEFAULT_SUMMARY_MODEL = "deepseek/deepseek-v4.1-flash-1017";
export const MAX_SUMMARY_CHARS = 200;

/** Words that turn a description into advice ("data, not advice", spec S6 § 7). */
const ADVICE_RE =
  /\b(?:buy|buys|buying|bought|sell|sells|selling|sold|hold|holding|should|shouldn't|must|recommend\w*|advice|advise\w*|advisable|invest\w*|accumulate|opportunit\w*|arbitrage\w*|profit\w*|consider|suggest\w*|bullish|bearish|undervalued|overvalued|cheap|expensive|bargain|entry|exit|go long|go short|take profit|stop loss|guarantee\w*|yield|returns?)\b/i;

/** Evaluative or imperative wording: a sentence that judges or tells to act is not a measurement. */
const EVALUATIVE_RE =
  /\b(?:swap\w*|rout(?:e|es|ed|ing)|capture\w*|act|acting|deals?|steal\w*|attractive\w*|good|great|best|better|worse|worst|bad|ideal|smart|wise|favou?rable|unfavou?rable|upside|downside|worth\w*|load(?:s|ed|ing)? up|you|your\w*|traders?|trade[sd]?|trading|could|might|may|gains?|win\w*|lose|losing|loss\w*|cheaper|cheapest|pricier|overpriced|underpriced|mispric\w*|discount\w*|premium|grab\w*|exploit\w*|lucrative|tempting|missing out|don't miss|hurry|before it|while it lasts)\b/i;

export type SummaryCheck = { ok: true; text: string } | { ok: false; reason: string };

/** Every number the model may write: the facts sent to it, and their plain conversions. */
export function factNumbers(snapshot: Snapshot): number[] {
  const f = snapshot.facts;
  const values: number[] = [];
  const add = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return;
    const n = Math.abs(Number(v));
    if (Number.isFinite(n)) values.push(n);
  };
  const addSeconds = (s: number | null) => {
    if (s === null) return;
    add(s);
    add(s / 60);
    add(s / 3600);
  };
  const addTime = (iso: string | null) => {
    if (iso === null) return;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return;
    for (const v of [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]) add(v);
  };
  addTime(new Date(snapshot.takenAt * 1000).toISOString());
  for (const o of [f.chainlinkHbarUsd, f.supraHbarUsd]) {
    add(o.usd);
    addSeconds(o.ageSeconds);
    addSeconds(o.maxAgeSeconds);
    addTime(o.updatedAt);
  }
  for (const q of [f.saucerswapV2, f.saucerswapV1]) {
    add(q.amountIn);
    add(q.hbarOut);
    add(q.impliedHbarUsd);
  }
  for (const bps of [f.oracleGap.bps, f.v1VsV2.gapBps]) {
    add(bps);
    if (bps !== null) add(bps / 100);
  }
  add(f.poolVsMarket.ratio);
  return values;
}

/** True when `written` (with its own decimals) is `value` rounded or cut to those decimals. */
function sameNumber(written: string, value: number): boolean {
  const decimals = written.includes(".") ? written.split(".")[1]!.length : 0;
  if (decimals > 12) return false;
  const scale = 10 ** decimals;
  const w = Math.round(Number(written) * scale);
  const v = value * scale;
  return w === Math.round(v) || w === Math.floor(v + 1e-9);
}

/** The Hedera entity ids the facts name (the two tokens): the only `0.0.x` a summary may write. */
function knownEntities(snapshot: Snapshot): Set<string> {
  const f = snapshot.facts;
  return new Set([f.saucerswapV2.tokenIn, f.saucerswapV2.tokenOut, f.saucerswapV1.tokenIn, f.saucerswapV1.tokenOut]);
}

/** A number in the text, not part of a name (V1, V2, HBAR/USD) nor the decimals of another. */
const NUMBER_RE = /(?<![A-Za-z0-9_.])\d+(?:\.\d+)?/g;

/** The numbers and directions of the sentence against the facts; null when they agree. */
function factsMismatch(text: string, snapshot: Snapshot): string | null {
  const entities = knownEntities(snapshot);
  let unknownEntity = false;
  const rest = text.replace(/\b\d+\.\d+\.\d+\b/g, (id) => {
    if (!entities.has(id)) unknownEntity = true;
    return " ";
  });
  if (unknownEntity) return "it names a Hedera entity that is not in the facts";
  const allowed = factNumbers(snapshot);
  for (const written of rest.match(NUMBER_RE) ?? []) {
    if (!allowed.some((v) => sameNumber(written, v))) return `it writes a number that is not in the facts (${written})`;
  }
  const f = snapshot.facts;
  // the pools against the oracle: a ratio above 1 means the pools give fewer HBAR, never more
  const ratio = f.poolVsMarket.ratio === null ? null : Number(f.poolVsMarket.ratio);
  if (/(?:\d\s*x|\btimes)\s+more\s+W?HBAR\b/i.test(rest) && (ratio === null || ratio > 1)) return "it turns the pool-versus-oracle gap around";
  if (/(?:\d\s*x|\btimes)\s+(?:less|fewer)\s+W?HBAR\b/i.test(rest) && (ratio === null || ratio < 1)) return "it turns the pool-versus-oracle gap around";
  // V1 against V2: the venue said to give more HBAR is the facts' own
  const said = /\b(V1|V2)\b(?:(?!;|\.(?:\s|$)).)*?\bmore\s+W?HBAR\b(?:(?!;|\.(?:\s|$)).)*?\bthan\b(?:(?!;|\.(?:\s|$)).)*?\b(V1|V2)\b/i.exec(rest);
  if (said !== null) {
    const more = said[1]!.toLowerCase();
    if (f.v1VsV2.moreHbar === null || f.v1VsV2.moreHbar !== more) return "it says the wrong venue gives more HBAR";
  }
  return null;
}

/**
 * Accepts a factual sentence only: one line, 200 characters at most, no advice nor evaluative or
 * imperative wording, no link, code or instruction, every number from the facts of `snapshot` and
 * each comparison in the facts' direction.
 */
export function checkFactualSummary(raw: string, snapshot: Snapshot): SummaryCheck {
  const firstLine = raw.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  const text = firstLine.replace(/^["'“”]+|["'“”]+$/g, "").trim();
  if (text === "") return { ok: false, reason: "the AI summary is empty" };
  const filtered = filterReason(text, MAX_SUMMARY_CHARS);
  if (filtered.withheld) return { ok: false, reason: `the AI summary was refused (${filtered.issues.join(", ")})` };
  if (ADVICE_RE.test(filtered.text) || EVALUATIVE_RE.test(filtered.text)) return { ok: false, reason: "the AI summary was refused (it reads as advice)" };
  const mismatch = factsMismatch(filtered.text, snapshot);
  if (mismatch !== null) return { ok: false, reason: `the AI summary was refused (${mismatch})` };
  return { ok: true, text: filtered.text };
}

function ageText(seconds: number | null): string {
  if (seconds === null) return "";
  if (seconds < 120) return `${seconds} s old`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} min old`;
  return `${Math.round(seconds / 3600)} h old`;
}

function oracleText(name: string, fact: OracleFact): string {
  if (fact.status === "missing") return `${name} price missing`;
  const usd = Number(fact.usd).toFixed(4);
  return fact.status === "stale" ? `${name} ${usd} stale (${ageText(fact.ageSeconds)})` : `${name} ${usd} (${ageText(fact.ageSeconds)})`;
}

function quoteText(fact: QuoteFact): string {
  return fact.status === "ok" ? `${Number(fact.hbarOut).toFixed(4)} HBAR per test USDC` : "no quote";
}

/** The summary built from the numbers alone (the fallback): factual by construction, 200 characters at most. */
export function numbersSummary(snapshot: Snapshot): string {
  const f = snapshot.facts;
  const parts = [
    `Testnet HBAR/USD: ${oracleText("Chainlink", f.chainlinkHbarUsd)}, ${oracleText("Supra", f.supraHbarUsd)}`,
    `SaucerSwap V2 ${quoteText(f.saucerswapV2)}, V1 ${quoteText(f.saucerswapV1)}`,
  ];
  if (f.poolVsMarket.ratio !== null) parts.push(`pool price ${f.poolVsMarket.ratio}x the oracle`);
  if (f.v1VsV2.gapBps !== null) parts.push(`V1-V2 gap ${(f.v1VsV2.gapBps / 100).toFixed(2)}%`);
  const text = `${parts.join("; ")}.`;
  const filtered = filterReason(text, MAX_SUMMARY_CHARS);
  return filtered.withheld ? "Testnet HBAR prices and SaucerSwap quotes: see the facts." : filtered.text;
}

/** The chat request the gateway receives: the facts, and the rule. */
export function summaryRequest(snapshot: Snapshot, model: string): Record<string, unknown> {
  const f = snapshot.facts;
  const facts = {
    takenAt: new Date(snapshot.takenAt * 1000).toISOString(),
    chainlinkHbarUsd: { status: f.chainlinkHbarUsd.status, usd: f.chainlinkHbarUsd.usd, ageSeconds: f.chainlinkHbarUsd.ageSeconds },
    supraHbarUsd: { status: f.supraHbarUsd.status, usd: f.supraHbarUsd.usd, ageSeconds: f.supraHbarUsd.ageSeconds },
    oracleGapBps: f.oracleGap.bps,
    saucerswapV2HbarPerTestUsdc: f.saucerswapV2.hbarOut,
    saucerswapV1HbarPerTestUsdc: f.saucerswapV1.hbarOut,
    poolPriceOverOraclePrice: f.poolVsMarket.ratio,
    v1VsV2GapBps: f.v1VsV2.gapBps,
  };
  return {
    model,
    temperature: 0,
    max_tokens: SUMMARY_MAX_TOKENS,
    messages: [
      {
        role: "system",
        content:
          "You describe Hedera testnet measurements in ONE factual sentence of at most 200 characters. Report only the numbers given, unchanged or rounded; a missing or stale value is said to be missing or stale. poolPriceOverOraclePrice above 1 means the pools give fewer HBAR than the oracle price implies. Never give advice, an opinion or a judgement, and never address the reader: no buy, sell, swap, route, hold, should, recommend, opportunity, arbitrage, profit, deal, attractive, good, worth, you. No links, no code, no lists.",
      },
      { role: "user", content: JSON.stringify(facts) },
    ],
  };
}

/**
 * The output bound of one summary, the model's reasoning included. DeepSeek V4.1 Flash reasons
 * before it answers (440 to more than 1,500 tokens for a short task, measured on testnet 5/12): at
 * the old 80 every paid summary came back empty and the snapshot fell back to the plain numbers.
 * The gateway caps any request at 8,192; the one-sentence rule is in the prompt and in the filter.
 */
export const SUMMARY_MAX_TOKENS = 6000;

/** What buys a chat completion (the skill base's `PlanBuyer`). */
export type SummaryBuyer = {
  buy(body: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; purchase: Purchase }>;
};

export type Summary = {
  text: string;
  source: "ai" | "numbers";
  /** The model of an AI summary; null for the numbers. */
  model: string | null;
  /** When the summary was written (ISO). */
  writtenAt: string;
  /** The snapshot time the summary was written from (ISO): an AI summary is reused for `windowMs`. */
  factsAt: string;
  /** The gateway's receipt hash for an AI summary (the `usdc-cost` line names it too); null otherwise. */
  receiptHash: string | null;
  /** Why the numbers were used instead of an AI summary; null for an AI summary. */
  fallbackReason: string | null;
};

export type SummaryServiceOptions = {
  /** Null: no gateway configured, the numbers always. */
  buyer: SummaryBuyer | null;
  model?: string;
  /** One AI summary per window at most (ms); default 15 minutes. */
  windowMs?: number;
  /** The longest a sale waits for a purchase in progress (ms); default 25 s. */
  waitMs?: number;
  /** False when the machine's USDC cannot pay one summary (the adaptive price's last balance): nothing is tried. */
  canAfford?: () => boolean;
  /** Where the purchase's `usdc-cost` line goes (`machine.ledger`). */
  ledger: { append(line: LedgerLine): void };
  log: Logger;
  now?: () => number;
};

type Cached = { text: string; model: string; writtenAt: number; factsAt: number; receiptHash: string | null };

export class SummaryService {
  readonly #o: SummaryServiceOptions;
  readonly #now: () => number;
  readonly #windowMs: number;
  readonly #waitMs: number;
  readonly #model: string;
  #cached: Cached | null = null;
  /** The last attempt (ms) and why it gave no summary (null when it gave one). */
  #lastAttempt: { at: number; failure: string | null } | null = null;
  #inFlight: Promise<Cached | string> | null = null;
  /** Purchases made (each one a `usdc-cost` line). */
  purchases = 0;

  constructor(options: SummaryServiceOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#windowMs = options.windowMs ?? 15 * 60_000;
    this.#waitMs = options.waitMs ?? 25_000;
    this.#model = options.model ?? DEFAULT_SUMMARY_MODEL;
  }

  #numbers(snapshot: Snapshot, reason: string): Summary {
    return {
      text: numbersSummary(snapshot),
      source: "numbers",
      model: null,
      writtenAt: new Date(this.#now()).toISOString(),
      factsAt: new Date(snapshot.takenAt * 1000).toISOString(),
      receiptHash: null,
      fallbackReason: reason,
    };
  }

  #fromCache(c: Cached): Summary {
    return { text: c.text, source: "ai", model: c.model, writtenAt: new Date(c.writtenAt).toISOString(), factsAt: new Date(c.factsAt * 1000).toISOString(), receiptHash: c.receiptHash, fallbackReason: null };
  }

  /** The summary of this snapshot: the cached AI one, a new AI one (once per window), or the numbers. */
  async summaryFor(snapshot: Snapshot): Promise<Summary> {
    const now = this.#now();
    if (this.#cached !== null && now - this.#cached.writtenAt < this.#windowMs) return this.#fromCache(this.#cached);
    if (this.#inFlight === null) {
      if (this.#o.buyer === null) return this.#numbers(snapshot, "no AI gateway is configured");
      const last = this.#lastAttempt;
      if (last !== null && last.failure !== null && now - last.at < this.#windowMs) return this.#numbers(snapshot, last.failure);
      if (this.#o.canAfford && !this.#o.canAfford()) return this.#numbers(snapshot, "not enough USDC yet to pay for an AI summary");
      this.#lastAttempt = { at: now, failure: null };
      this.#inFlight = this.#buy(snapshot).finally(() => {
        this.#inFlight = null;
      });
    }
    const pending = this.#inFlight;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = await Promise.race([
      pending,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), this.#waitMs);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
    if (waited === null) return this.#numbers(snapshot, "the AI summary is still being bought");
    return typeof waited === "string" ? this.#numbers(snapshot, waited) : this.#fromCache(waited);
  }

  /** One purchase: its cost line whatever happens to its text; the summary, or why there is none. */
  async #buy(snapshot: Snapshot): Promise<Cached | string> {
    const { buyer, ledger, log } = this.#o;
    const fail = (reason: string): string => {
      this.#lastAttempt = { at: this.#lastAttempt?.at ?? this.#now(), failure: reason };
      return reason;
    };
    let bought: { text: string; purchase: Purchase };
    try {
      bought = await buyer!.buy(summaryRequest(snapshot, this.#model));
    } catch (error) {
      if (error instanceof PlanPurchaseError) {
        if (error.purchase !== null) this.#cost(error.purchase);
        else if (error.unconfirmed > 0n) log.warn("summary.unconfirmed", { amount: formatUsdc(error.unconfirmed) });
        log.info("summary.refused", { code: error.code, signed: !error.nothingSigned });
        return fail(error.code === "over-daily-cap" ? "the AI budget of the day is spent" : `no AI summary: ${error.code}`);
      }
      log.warn("summary.failed");
      return fail("no AI summary: the purchase failed");
    }
    this.#cost(bought.purchase);
    const checked = checkFactualSummary(bought.text, snapshot);
    if (!checked.ok) {
      log.info("summary.withheld", { reason: checked.reason });
      return fail(checked.reason);
    }
    const cached: Cached = {
      text: checked.text,
      model: this.#model,
      writtenAt: this.#now(),
      factsAt: snapshot.takenAt,
      receiptHash: bought.purchase.receipt === null ? null : bought.purchase.line.receiptHash,
    };
    this.#cached = cached;
    return cached;
  }

  #cost(purchase: Purchase): void {
    this.purchases++;
    try {
      this.#o.ledger.append(purchase.line);
    } catch {
      this.#o.log.error("ledger.line.invalid");
    }
  }
}
