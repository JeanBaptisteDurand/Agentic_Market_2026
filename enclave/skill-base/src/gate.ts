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
 * Logs hold sizes, codes and durations only, never an input or an output.
 */
import { parseUsdc, formatUsdc, hashscanAccountUrl, hashscanTopicUrl, type SkillStatus } from "@am/sdk";
import { normalizeTransactionId, type InnerRequest, type InnerResult, type Logger, type Machine, type Price, type SettledPayment } from "@am/enclave-kit";
import type { GateChainReads, SkillRecord } from "./chain.ts";
import type { LoadedSkill } from "./config.ts";
import { singleDriver } from "./drivers/single.ts";
import type { Driver } from "./drivers/types.ts";
import { InputError, parseRunInputs, type RunInputs } from "./inputs.ts";
import { PlanPurchaseError, UnpaidPlans, type PlanBuyer, type Purchase } from "./plan.ts";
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
  #check: ChainCheck = { ok: false, reason: "not checked yet", checkedAt: 0 };
  #checking: Promise<ChainCheck> | null = null;

  constructor(options: SkillGateOptions) {
    this.#o = options;
    this.#driver = options.driver;
    this.#slot = new WorkerSlot({ maxWaiting: options.skill.config.maxWaiting });
    this.#now = options.now ?? Date.now;
    this.#unpaid = new UnpaidPlans(options.skill.config.plan?.unpaidPerPayerDaily ?? 0, this.#now);
    if (options.machine.maxSealedBytes < options.skill.maxSealedBytes) {
      throw new Error(`the machine reads ${options.machine.maxSealedBytes} sealed bytes at most; this skill needs ${options.skill.maxSealedBytes} (MachineConfig.maxSealedBytes)`);
    }
    options.machine.sealedRoute(RUN_PATH, {
      price: (request) => this.#price(request),
      available: () => this.#available(),
      handle: (request, context) => this.#handle(request, context.signal, context.payer?.evmAddress ?? null),
      settled: (request, event) => this.#settled(request, event),
    });
    options.machine.app.get("/skill", (c) => c.json(this.describe()));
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
    const context: RunContext = { inputs, record: check.record, costs: 0n, purchases: [], payer: null, unpaidPlans: 0 };
    this.#byRequest.set(request, context);
    return price;
  }

  async #handle(request: InnerRequest, signal: AbortSignal, payer: string | null): Promise<InnerResult> {
    const context = this.#byRequest.get(request);
    if (!context) return { status: 400, body: { error: { code: "invalid-input", message: "the run request was not read" } } };
    context.payer = payer;
    const { skill, worker, log } = this.#o;
    const started = this.#now();
    const work = this.#slot.use(async () => {
      if (signal.aborted) throw new Error("aborted while waiting");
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
      if (error instanceof SlotBusyError) return { status: 503, body: { error: { code: "busy", message: error.message } } };
      throw error;
    }
    log.info("skill.run", { status: result.status, bytesIn: context.inputs.totalBytes, ms: this.#now() - started, planCost: context.costs.toString() });
    return result;
  }

  async #buyPlan(context: RunContext, body: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const buyer = this.#o.planBuyer!;
    // no payer known (a free call): nothing is bought for it
    if (context.payer === null || !this.#unpaid.allowed(context.payer)) {
      this.#o.log.info("plan.not.bought", { code: "over-payer-cap", signed: false });
      throw new PlanPurchaseError("over-payer-cap", "this payer left too many plans unpaid today: fallback plan", true);
    }
    try {
      const { text, purchase } = await buyer.buy(body, signal);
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
    this.#o.splitter.enqueue({ paymentTx, gross: event.amount, costs: context.costs, creatorAddress: context.record.creator, bps: context.record.split });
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
      registry: check.ok ? { status: check.record.status, manifestHash: skill.manifestHash } : { status: null, reason: check.reason, manifestHash: skill.manifestHash },
      account: machine.state.account,
      accountLink: machine.state.account ? hashscanAccountUrl(machine.state.account) : null,
      ledgerTopic: machine.state.ledgerTopic,
      ledgerLink: machine.state.ledgerTopic ? hashscanTopicUrl(machine.state.ledgerTopic) : null,
      splits: splitter.history.slice(-10).map((s) => ({ paymentTx: s.paymentTx, tx: s.txId, link: s.link, total: formatUsdc(s.total), legs: s.legs.map((l) => ({ role: l.role, account: l.account, amount: formatUsdc(l.amount) })) })),
      // splits given up for now (Hedera refused them, or their outcome stayed unknown): never dropped silently
      failedSplits: splitter.failed.slice(-20).map((f) => ({ paymentTx: f.job.paymentTx, reason: f.reason, tx: f.txId, at: f.at })),
    };
  }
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
