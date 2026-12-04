/**
 * The gate of a sealed skill machine (spec S5 § 3 and § 5; ARCHITECTURE F3, F4): a kit machine
 * of role `skill:<id>` with one sealed route, `/run`.
 *
 * For each call:
 * 1. the skill must be `verified` or `flagged` in `SkillRegistry` with the manifest hash and price
 *    this machine carries (checked at boot and every few minutes; otherwise outer 503, I5);
 * 2. the inputs are read against the manifest (`parseRunInputs`) and the driver's own checks,
 *    before any payment (a refusal costs nothing);
 * 3. x402 at **the price registered on chain**, `payTo` = the machine's account (the kit's
 *    PaymentGate, with its replay guard: a payment never serves two calls); one call in flight per
 *    payer (the kit), one call at a time on the worker (`WorkerSlot`);
 * 4. the driver writes the inputs in `/in`, runs the worker, reads `/out`; an answer of status
 *    400 or more is not charged;
 * 5. the kit settles, signs the receipt, writes the revenue line, then calls this route's
 *    `settled` hook, where this gate queues the split: ONE transfer from the machine's account to the creator, the operator and the
 *    platform (recipients and parts from the chain), and one ledger line.
 *
 * The plan's reserve (B15, split `net` only): before buying a plan, the gate reads its own Circle
 * USDC balance; under one plan price it buys nothing (nothing signed), the driver uses the fallback
 * plan, and **that call's split keeps the plan's price out** (the machine keeps it for its next
 * plan: the client's payment settles after the run, so without it the machine would never hold the
 * 0.015 of a plan). Bounded: the gate keeps at most one plan price in all (`planReserve`), less the
 * plans it lost on calls that were not charged (an answer of 400 or more, a caller gone, a failed
 * settlement: the kit's `unsettled` hook); beyond that, nothing is kept and the split is as before. The split is still on what the chain says (parts, recipients), on the net less the kept
 * amount; the split's ledger line carries that smaller amount, and `GET /skill` shows `kept`.
 *
 * Logs hold sizes, codes and durations only, never an input or an output.
 *
 * Every answer under 400 (the only ones charged, the only ones with a receipt) gets a fresh random
 * `salt` from the gate (`saltAnswer`), which the worker never sees: the receipt's `responseHash`
 * covers the whole body, and `skill_rate` publishes the receipt in full (`ReceiptVotes.vote`). A
 * body the worker could predict would let it grind its outputs until that public hash spells bits
 * of the person's files (red team R4-1, docs/security-review.md).
 */
import { randomBytes } from "node:crypto";
import { parseUsdc, formatUsdc, hashscanAccountUrl, hashscanTopicUrl, type SkillStatus } from "@am/sdk";
import { normalizeTransactionId, readBodyLimited, type InnerRequest, type InnerResult, type Logger, type Machine, type Price, type RouteContext, type SettledPayment } from "@am/enclave-kit";
import { PLAN_BUDGET_MS, workBudgetMs } from "./budget.ts";
import { CREDIT_PROOF_HEADER, CREDIT_TOKEN_HEADER, SKILL_CREDIT_BODY_MAX_BYTES, SKILL_CREDIT_PATH, SkillCreditBook } from "./credit.ts";
import type { GateChainReads, SkillRecord } from "./chain.ts";
import type { LoadedSkill } from "./config.ts";
import { singleDriver } from "./drivers/single.ts";
import type { Driver } from "./drivers/types.ts";
import { InputError, parseRunInputs, type RunInputs } from "./inputs.ts";
import { PlanPurchaseError, UnpaidPlans, untilAborted, type PlanBuyer, type Purchase } from "./plan.ts";
import type { Splitter } from "./split.ts";
import { SlotBusyError, WorkerSlot, type FileWorker } from "./worker.ts";

export const RUN_PATH = "/run";

/**
 * The drivers, loaded on demand: a gate imports only its own skill's driver, so the single
 * driver's image never needs `@am/skill-video-cut` (only video-cut's gate imports it).
 */
export const DRIVER_LOADERS: Record<LoadedSkill["config"]["driver"], () => Promise<Driver>> = {
  single: async () => singleDriver,
  "video-cut": async () => (await import("./drivers/videoCut.ts")).videoCutDriver,
};

export function loadDriver(name: LoadedSkill["config"]["driver"]): Promise<Driver> {
  if (!Object.hasOwn(DRIVER_LOADERS, name)) return Promise.reject(new Error(`unknown driver ${String(name)}`));
  return DRIVER_LOADERS[name]();
}

type RunContext = {
  inputs: RunInputs;
  record: SkillRecord;
  /** What this call cost on chain (the AI plan, confirmed or possibly paid), base units. */
  costs: bigint;
  purchases: Purchase[];
  /** The payer's EVM address (from the kit, once the payment is verified). */
  payer: string | null;
  /** Plans bought for this call and counted as unpaid for its payer until it settles. */
  unpaidPlans: number;
  /** The plan was not bought because the machine held less USDC than one plan (B15). */
  short: boolean;
  /** Paid by a prepaid credit (the skill's whole request limit), not by an x402 transfer and its window. */
  viaCredit: boolean;
};

export type ChainCheck = { ok: true; record: SkillRecord; checkedAt: number } | { ok: false; reason: string; checkedAt: number };

export type SkillGateOptions = {
  machine: Machine;
  /** The skill's driver (`loadDriver(skill.config.driver)`). */
  driver: Driver;
  skill: LoadedSkill;
  reads: GateChainReads;
  worker: FileWorker;
  splitter: Splitter;
  planBuyer: PlanBuyer | null;
  log: Logger;
  now?: () => number;
  /** How old a chain check may be before a call checks again (ms); default 5 minutes. */
  checkMaxAgeMs?: number;
  /** The most the gate waits for a plan purchase (ms); default `PLAN_BUDGET_MS` (tests use less). */
  planBudgetMs?: number;
};

const SERVABLE: ReadonlySet<SkillStatus> = new Set(["verified", "flagged"]);

/** Compares the chain's record with what this machine carries (I5, price, split). */
export function checkRecord(record: SkillRecord | null, skill: LoadedSkill): { ok: true } | { ok: false; reason: string } {
  if (record === null) return { ok: false, reason: `${skill.manifest.name} ${skill.manifest.version} is not in SkillRegistry` };
  if (!SERVABLE.has(record.status as SkillStatus)) return { ok: false, reason: `${skill.manifest.name} ${skill.manifest.version} is ${record.status} in SkillRegistry` };
  if (record.manifestHash.toLowerCase() !== skill.manifestHash.toLowerCase()) return { ok: false, reason: "the manifest on this machine is not the one registered on Hedera (I5)" };
  if (record.price !== parseUsdc(skill.manifest.price)) return { ok: false, reason: "the price registered on Hedera differs from the manifest's" };
  const s = skill.manifest.split;
  if (record.split.creator !== s.creator || record.split.operator !== s.operator || record.split.platform !== s.platform) {
    return { ok: false, reason: "the split registered on Hedera differs from the manifest's" };
  }
  return { ok: true };
}

export class SkillGate {
  readonly #o: SkillGateOptions;
  readonly #driver: Driver;
  readonly #slot: WorkerSlot;
  readonly #now: () => number;
  readonly #byRequest = new WeakMap<InnerRequest, RunContext>();
  readonly #unpaid: UnpaidPlans;
  /** The worst time of one call's work (`workBudgetMs`, with this gate's worker grace). */
  readonly #budgetMs: number;
  /** What the machine kept out of splits for its plans (B15), less the plans lost on uncharged calls; 0 ≤ it ≤ one plan price. */
  #planReserve = 0n;
  /** The prepaid credits this machine sold (one call each): a long call is paid before its work. */
  readonly credits: SkillCreditBook;
  #check: ChainCheck = { ok: false, reason: "not checked yet", checkedAt: 0 };
  #checking: Promise<ChainCheck> | null = null;

  constructor(options: SkillGateOptions) {
    this.#o = options;
    this.#driver = options.driver;
    this.#slot = new WorkerSlot({ maxWaiting: options.skill.config.maxWaiting });
    this.#now = options.now ?? Date.now;
    this.#unpaid = new UnpaidPlans(options.skill.config.plan?.unpaidPerPayerDaily ?? 0, this.#now);
    this.#budgetMs = workBudgetMs(options.skill.config, options.worker.graceMs, options.planBudgetMs ?? PLAN_BUDGET_MS);
    if (options.machine.maxSealedBytes < options.skill.maxSealedBytes) {
      throw new Error(`the machine reads ${options.machine.maxSealedBytes} sealed bytes at most; this skill needs ${options.skill.maxSealedBytes} (MachineConfig.maxSealedBytes)`);
    }
    this.credits = new SkillCreditBook({ machine: options.machine.keys.address, signer: options.machine.keys.account, skill: options.skill.manifest.name, version: options.skill.manifest.version, ...(options.now ? { now: options.now } : {}) });
    options.machine.sealedRoute(RUN_PATH, {
      price: (request) => this.#price(request),
      available: () => this.#available(),
      prepaid: (request) => this.#prepaid(request),
      handle: (request, context) => this.#handle(request, context),
      settled: (request, event) => this.#settled(request, event),
      unsettled: (request) => this.#unsettled(request),
    });
    options.machine.app.get("/skill", (c) => c.json(this.describe()));
    // every gate sells its prepaid credit, so a call whose worst case passes one x402 transfer's
    // window (video-cut) is paid before its work
    options.machine.app.post(SKILL_CREDIT_PATH, (c) => this.#sellCredit(c));
  }

  /**
   * `POST /v1/credits`: one call of this skill, paid in x402 now at the price registered on chain
   * (src/credit.ts). The purchase does no work, so its payment settles at once, inside its window;
   * the sealed call that spends it then has the skill's whole request limit.
   */
  async #sellCredit(c: Parameters<Machine["paidClear"]>[0]): Promise<Response> {
    const raw = await readBodyLimited(c.req.raw, SKILL_CREDIT_BODY_MAX_BYTES);
    if (raw === null) return Response.json({ error: "request too large" }, { status: 413 });
    const { skill, machine, log } = this.#o;
    let asked: unknown = {};
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      asked = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      return Response.json({ error: 'the body is JSON: {} or { "skill": "…", "version": "…" }' }, { status: 400 });
    }
    const named = typeof asked === "object" && asked !== null && !Array.isArray(asked) ? (asked as { skill?: unknown; version?: unknown }) : null;
    if (named === null) return Response.json({ error: 'the body is JSON: {} or { "skill": "…", "version": "…" }' }, { status: 400 });
    if ((named.skill !== undefined && named.skill !== skill.manifest.name) || (named.version !== undefined && named.version !== skill.manifest.version)) {
      return Response.json({ error: `this machine sells ${skill.manifest.name} ${skill.manifest.version}` }, { status: 400 });
    }
    const available = await this.#available();
    const check = this.#check;
    if (!available.ok || !check.ok) return Response.json({ error: available.ok ? "the skill is not servable now" : available.reason }, { status: 503 });
    const amount = check.record.price;
    const price: Price = {
      amount,
      resource: machine.resourceUrl(SKILL_CREDIT_PATH),
      description: `${skill.manifest.name} ${skill.manifest.version}: one prepaid sealed run (${formatUsdc(amount)} USDC), spent by a /run call carrying its token`,
      discovery: {
        input: { skill: skill.manifest.name, version: skill.manifest.version },
        inputSchema: { type: "object", properties: { skill: { const: skill.manifest.name }, version: { const: skill.manifest.version } } },
        output: { token: "<base64url>.<signature>", requests: 1, skill: skill.manifest.name, version: skill.manifest.version, payer: "0x…", expiresAt: "2026-12-05T00:00:00Z" },
      },
    };
    return machine.paidClear(c, price, {
      available: () => this.#available(),
      // refused before the settlement (nothing charged) when the machine, or this payer, holds its most unspent credits
      run: async (payer) => {
        const refused = this.credits.refusal(payer.evmAddress);
        return refused === null ? { ok: true, value: amount } : { ok: false, response: Response.json({ error: refused }, { status: 503, headers: { "retry-after": "60" } }) };
      },
      finish: async (paid, { payer, txId }) => {
        const credit = await this.credits.issue({ payer, price: paid, purchaseTx: txId });
        log.info("skill.credit.sold", { amount: formatUsdc(paid) });
        return Response.json(credit, { status: 200 });
      },
    });
  }

  /** A `/run` call that carries a credit token: the credit's one call, held while it runs. */
  async #prepaid(request: InnerRequest) {
    const token = request.headers[CREDIT_TOKEN_HEADER];
    if (token === undefined) return null;
    const used = await this.credits.use(token, { body: request.body, proof: request.headers[CREDIT_PROOF_HEADER] });
    const context = this.#byRequest.get(request);
    if ("use" in used && context) context.viaCredit = true;
    return used;
  }

  /** Calls waiting for the worker behind the one it runs. */
  get waiting(): number {
    return this.#slot.waiting;
  }

  get chainCheck(): ChainCheck {
    return this.#check;
  }

  /** Reads `SkillRegistry` again; one read at a time. */
  async refresh(): Promise<ChainCheck> {
    this.#checking ??= (async (): Promise<ChainCheck> => {
      const { skill, reads, log } = this.#o;
      let record: SkillRecord | null;
      try {
        record = await reads.skill(skill.manifest.name, skill.manifest.version);
      } catch {
        log.warn("skill.chain.read.failed");
        return { ok: false, reason: "SkillRegistry could not be read", checkedAt: this.#now() };
      }
      const verdict = checkRecord(record, skill);
      if (!verdict.ok) log.warn("skill.chain.refused", { reason: verdict.reason });
      return verdict.ok && record !== null ? { ok: true, record, checkedAt: this.#now() } : { ok: false, reason: verdict.ok ? "?" : verdict.reason, checkedAt: this.#now() };
    })().finally(() => {
      this.#checking = null;
    });
    this.#check = await this.#checking;
    return this.#check;
  }

  async #available(): Promise<{ ok: true } | { ok: false; reason: string }> {
    const maxAge = this.#o.checkMaxAgeMs ?? 5 * 60_000;
    let check = this.#check;
    if (!check.ok || this.#now() - check.checkedAt > maxAge) check = await this.refresh();
    return check.ok ? { ok: true } : { ok: false, reason: check.reason };
  }

  #price(request: InnerRequest): Price | InnerResult {
    const check = this.#check;
    if (!check.ok) return { status: 503, body: { error: { code: "unavailable", message: check.reason } } };
    const { skill, machine } = this.#o;
    let inputs: RunInputs;
    try {
      if (request.method !== "POST") throw new InputError("POST only");
      inputs = parseRunInputs(request.body, skill.manifest);
      this.#driver.check(inputs);
    } catch (error) {
      if (error instanceof InputError) return { status: 400, body: { error: { code: "invalid-input", message: error.message } } };
      throw error;
    }
    const price: Price = {
      amount: check.record.price,
      resource: machine.resourceUrl("/sealed/v1"),
      description: `${skill.manifest.name} ${skill.manifest.version}: one sealed run (${formatUsdc(check.record.price)} USDC)`,
      discovery: {
        input: { v: 1, method: "POST", path: RUN_PATH, headers: {}, body: { skill: skill.manifest.name, version: skill.manifest.version, inputs: {} } },
        inputSchema: {
          type: "object",
          description: "The inner request, sealed with HPKE to the machine's key admitted on Hedera (GET /attestation); POST the sealed bytes as application/octet-stream.",
          properties: { v: { const: 1 }, method: { const: "POST" }, path: { const: RUN_PATH }, body: { type: "object" } },
          required: ["v", "method", "path", "body"],
        },
        output: { v: 1, status: 200, body: { outputs: {} }, receipt: { signer: "0x…" } },
      },
    };
    const context: RunContext = { inputs, record: check.record, costs: 0n, purchases: [], payer: null, unpaidPlans: 0, short: false, viaCredit: false };
    this.#byRequest.set(request, context);
    return price;
  }

  async #handle(request: InnerRequest, route: RouteContext): Promise<InnerResult> {
    const context = this.#byRequest.get(request);
    if (!context) return { status: 400, body: { error: { code: "invalid-input", message: "the run request was not read" } } };
    const { signal } = route;
    context.payer = route.payer?.evmAddress ?? null;
    const { skill, worker, log } = this.#o;
    const started = this.#now();
    // A call paid per call in x402 starts only while its payment's window covers the skill's worst
    // case (red team 2, goal 6, G1): the kit stops the call at the window, but not the worker, which
    // would run on for nothing (inner 504, nothing charged, nothing counted) and hold the machine's
    // worker; a payer picks its transfer's valid start, so it could do that call after call. Never
    // charged; a prepaid credit has the skill's whole request limit (video-cut's worst case passes
    // every window). A credit's call, and a free one, are checked only after a wait, below.
    if (context.payer !== null && !context.viaCredit && route.timeLeftMs() < this.#budgetMs) {
      log.info("skill.run.window", { leftMs: route.timeLeftMs(), budgetMs: this.#budgetMs });
      return {
        status: 402,
        body: {
          error: {
            code: "payment-window",
            message: `this payment leaves ${Math.floor(route.timeLeftMs() / 1000)} s of work and this skill may take ${Math.ceil(this.#budgetMs / 1000)} s: buy a prepaid credit (POST ${SKILL_CREDIT_PATH} on this machine) and send its token with the call, or sign a new payment; nothing was charged`,
          },
        },
      };
    }
    const queued = this.#slot.busy;
    const work = this.#slot.use(async () => {
      if (signal.aborted) throw new Error("aborted while waiting");
      // A call that waited for the worker starts only while the time the kit still gives it (the
      // request limit, or the payment's window when it ends sooner) covers its worst case
      // (src/budget.ts): otherwise the kit could stop the work and the payer would get the
      // machine's time-out instead of the worker's own report. Never charged. A call paid per call
      // was checked before any wait (above); a credit's call that did not wait starts with all it
      // was given (the skill's whole request limit, at least its worst case for a shipped skill).
      if (queued && route.timeLeftMs() < this.#budgetMs) {
        log.info("skill.run.late", { waitedMs: this.#now() - started, leftMs: route.timeLeftMs() });
        return { status: 503, body: { error: { code: "busy", message: "the skill's worker was busy for too long: nothing was charged, try again in a minute" } } };
      }
      await worker.clear();
      try {
        return await this.#driver.run({
          inputs: context.inputs,
          manifest: skill.manifest,
          config: skill.config,
          worker,
          signal,
          buyPlan: this.#o.planBuyer === null ? null : (body) => this.#buyPlan(context, body, signal),
        });
      } finally {
        await worker.clear();
      }
    });
    let result: InnerResult;
    try {
      result = await raceAbort(work, signal);
    } catch (error) {
      this.#lost(context);
      if (error instanceof SlotBusyError) return { status: 503, body: { error: { code: "busy", message: error.message } } };
      throw error;
    }
    // an answer of 400 or more is not charged: the plans bought for it are lost
    if (result.status >= 400) this.#lost(context);
    log.info("skill.run", { status: result.status, bytesIn: context.inputs.totalBytes, ms: this.#now() - started, planCost: context.costs.toString() });
    return result.status < 400 ? saltAnswer(result) : result;
  }

  /** The one plan price (the gate config's), 0 when this skill buys no plan. */
  get #planPrice(): bigint {
    return this.#o.skill.config.plan?.price ?? 0n;
  }

  /** What the machine holds for its plans thanks to kept prices (B15), for `GET /skill` and the tests. */
  get planReserve(): bigint {
    return this.#planReserve;
  }

  /** The plans confirmed for a call that is not charged: the reserve no longer holds them. */
  #lost(context: RunContext): void {
    const lost = context.purchases.reduce((sum, p) => sum + p.amount, 0n);
    if (lost === 0n) return;
    this.#planReserve = this.#planReserve > lost ? this.#planReserve - lost : 0n;
  }

  /** True when the machine's USDC balance is known to be under one plan price (B15); false when unknown. */
  async #shortOfFunds(signal: AbortSignal): Promise<boolean> {
    const read = this.#o.reads.usdcBalanceOf;
    const account = this.#o.machine.state.account;
    if (read === undefined || account === null || this.#planPrice === 0n) return false;
    try {
      return (await untilAborted(read.call(this.#o.reads, account), signal)) < this.#planPrice;
    } catch {
      // unknown: the purchase is tried as before (the facilitator checks the balance anyway)
      this.#o.log.warn("plan.balance.unread");
      return false;
    }
  }

  async #buyPlan(context: RunContext, body: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const buyer = this.#o.planBuyer!;
    // no payer known (a free call): nothing is bought for it
    if (context.payer === null || !this.#unpaid.allowed(context.payer)) {
      this.#o.log.info("plan.not.bought", { code: "over-payer-cap", signed: false });
      throw new PlanPurchaseError("over-payer-cap", "this payer left too many plans unpaid today: fallback plan", true);
    }
    // bounded as a whole, the balance read included: past PLAN_BUDGET_MS every read and call is
    // aborted, nothing more is signed, and the driver uses the fallback plan
    const budget = AbortSignal.any([signal, AbortSignal.timeout(this.#o.planBudgetMs ?? PLAN_BUDGET_MS)]);
    // under one plan price: nothing signed (it would be refused), the split keeps the price (B15)
    if (await this.#shortOfFunds(budget)) {
      context.short = true;
      this.#o.log.info("plan.not.bought", { code: "insufficient-funds", signed: false });
      throw new PlanPurchaseError("insufficient-funds", "the machine holds less USDC than one plan: fallback plan, the plan's price is kept from this call's split", true);
    }
    try {
      const { text, purchase } = await buyer.buy(body, budget);
      this.#recordPurchase(context, purchase);
      return text;
    } catch (error) {
      if (error instanceof PlanPurchaseError) {
        if (error.purchase) this.#recordPurchase(context, error.purchase);
        else if (error.unconfirmed > 0n) {
          // maybe paid, no settlement id: a cost of this call (the split stays on the safe side), no line
          context.costs += error.unconfirmed;
          this.#countUnpaid(context);
          this.#o.log.warn("plan.cost.unconfirmed", { amount: error.unconfirmed.toString() });
        }
        // the gate stopped waiting, the paid call goes on: its cost line once it settles (the
        // call's split already counted it as a cost, on the safe side)
        if (error.settling !== null) void error.settling.then((late) => (late === null ? undefined : this.#lateLine(late)), () => undefined);
        this.#o.log.info("plan.not.bought", { code: error.code, signed: !error.nothingSigned });
      }
      throw error;
    }
  }

  #countUnpaid(context: RunContext): void {
    if (context.payer === null) return;
    this.#unpaid.bought(context.payer);
    context.unpaidPlans++;
  }

  /** A plan that settled after the gate stopped waiting for it: its cost line, nothing else. */
  #lateLine(purchase: Purchase): void {
    this.#o.log.info("plan.settled.late", { tx: purchase.txId });
    try {
      this.#o.machine.ledger.append(purchase.line);
    } catch {
      this.#o.log.error("ledger.line.invalid", { kind: "plan" });
    }
  }

  #recordPurchase(context: RunContext, purchase: Purchase): void {
    context.costs += purchase.amount;
    context.purchases.push(purchase);
    this.#countUnpaid(context);
    try {
      this.#o.machine.ledger.append(purchase.line);
    } catch {
      this.#o.log.error("ledger.line.invalid", { kind: "plan" });
    }
  }

  /**
   * The kit's hook for a `/run` call that answered under 400 but was not charged (the caller had
   * gone, or the settlement failed): the plans bought for it are lost, as for a failed run (B15:
   * otherwise the reserve would count a plan the machine no longer holds and never keep again).
   */
  #unsettled(request: InnerRequest): void {
    const context = this.#byRequest.get(request);
    if (!context) return;
    this.#byRequest.delete(request);
    this.#lost(context);
  }

  /** The kit's post-settlement hook: once per settled payment of a `/run` call. */
  #settled(request: InnerRequest, event: SettledPayment): void {
    const context = this.#byRequest.get(request);
    if (!context) return;
    // a request is split once, whatever calls this again
    this.#byRequest.delete(request);
    // the call was charged: its plans are paid for
    if (context.payer !== null) for (; context.unpaidPlans > 0; context.unpaidPlans--) this.#unpaid.paid(context.payer);
    const paymentTx = normalizeTransactionId(event.transaction);
    if (paymentTx === null) {
      this.#o.log.error("split.unqueued", { reason: "settlement without a transaction id" });
      return;
    }
    const kept = this.#keep(context, event.amount);
    this.#o.splitter.enqueue({ paymentTx, gross: event.amount, costs: context.costs, kept, creatorAddress: context.record.creator, bps: context.record.split });
  }

  /**
   * B15: what this charged call keeps out of its split for the next plan. Only for a call whose
   * plan was not bought for lack of funds, on a `net` split, and never more than the reserve's
   * room (one plan price in all) nor the net amount.
   */
  #keep(context: RunContext, gross: bigint): bigint {
    if (!context.short || this.#o.skill.config.split.base !== "net") return 0n;
    const room = this.#planPrice - this.#planReserve;
    const net = gross > context.costs ? gross - context.costs : 0n;
    const kept = room < net ? room : net;
    if (kept <= 0n) {
      this.#o.log.info("plan.price.not.kept", { reason: "reserve full" });
      return 0n;
    }
    this.#planReserve += kept;
    this.#o.log.info("plan.price.kept", { amount: formatUsdc(kept), reserve: formatUsdc(this.#planReserve) });
    return kept;
  }

  /** `GET /skill`: what this machine sells, its parts, and its recent splits (public facts only). */
  describe() {
    const { skill, machine, splitter } = this.#o;
    const check = this.#check;
    return {
      v: 1,
      skill: skill.manifest.name,
      version: skill.manifest.version,
      role: machine.config.role,
      price: skill.manifest.price,
      split: skill.manifest.split,
      splitBase: skill.config.split.base,
      // B15: the plan price kept out of splits for the next plan (at most one plan price)
      planReserve: formatUsdc(this.#planReserve),
      registry: check.ok ? { status: check.record.status, manifestHash: skill.manifestHash } : { status: null, reason: check.reason, manifestHash: skill.manifestHash },
      account: machine.state.account,
      accountLink: machine.state.account ? hashscanAccountUrl(machine.state.account) : null,
      ledgerTopic: machine.state.ledgerTopic,
      ledgerLink: machine.state.ledgerTopic ? hashscanTopicUrl(machine.state.ledgerTopic) : null,
      splits: splitter.history.slice(-10).map((s) => ({ paymentTx: s.paymentTx, tx: s.txId, link: s.link, total: formatUsdc(s.total), kept: formatUsdc(s.kept), legs: s.legs.map((l) => ({ role: l.role, account: l.account, amount: formatUsdc(l.amount) })) })),
      // splits given up for now (Hedera refused them, or their outcome stayed unknown): never dropped silently
      failedSplits: splitter.failed.slice(-20).map((f) => ({ paymentTx: f.job.paymentTx, reason: f.reason, tx: f.txId, at: f.at })),
    };
  }
}

/** The name of the gate's random field in a `/run` answer (docs/contracts/skill-machine.md). */
export const SALT_FIELD = "salt";

/**
 * Adds the gate's fresh random salt (32 bytes, hex) to an answer's JSON object: the receipt's
 * `responseHash` then depends on a value the creator's worker cannot know, so it cannot choose its
 * outputs to make that public hash carry the person's data (R4-1). A body that is not a JSON
 * object is left as it is (the drivers only answer objects).
 */
export function saltAnswer(result: InnerResult): InnerResult {
  const body = result.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return result;
  return { ...result, body: { ...(body as Record<string, unknown>), [SALT_FIELD]: `0x${randomBytes(32).toString("hex")}` } };
}

/** Resolves with `work`, or rejects as soon as `signal` aborts (the work itself keeps its slot until it ends). */
function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(new Error("aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      work.catch(() => {});
      reject(new Error("aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
