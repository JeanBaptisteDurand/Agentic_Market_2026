/**
 * The gate buys for its worker (spec S5 § 4 step 3, § 5): the worker has no network (I3), so the
 * gate makes the paid AI call itself, from the machine's own account, and gives the worker the
 * plan as a file. For video-cut: one sealed call to our gateway's `/v1/chat/completions`, paid in
 * x402 (0.015 USDC of Circle, DeepSeek V4.1 Flash).
 *
 * Before anything is sealed or signed:
 * 1. the gateway's `/attestation` (a GET, no content) gives the key it claims; its role must be
 *    `inference`; `EnclaveRegistry` must admit that key now, and **its HPKE key is read on chain**
 *    (I1), never taken from the gateway;
 * 2. on the 402: Hedera testnet, scheme `exact`, Circle USDC, **exactly the plan price** (any other
 *    amount is refused), **I16** (`payTo` is a key admitted now for `inference` and the
 *    `agentWallet` of the gateway's ERC-8004 identity), and the **daily cap**; the signer is called
 *    only after all of them pass.
 * After: the gateway's receipt is checked (signer, role, payer, amount, request hash) and the cost
 * becomes one `usdc-cost` line on `ledger-<agent>`, with the settlement transaction.
 */
import { checkPayTo, formatUsdc, hashBody, HEDERA_TESTNET_EXTERNAL, isTransactionId, ledgerLineFromReceipt, LedgerLineSchema, parseHpkePublicKey, toDashTransactionId, toLongZeroAddress, verifyReceipt, type LedgerLine, type SignedReceipt } from "@am/sdk";
import { DEFAULT_REQUEST_TIMEOUT_MS, sealInnerRequest, SEALED_PATH, type Logger } from "@am/enclave-kit";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { x402Client } from "@x402/core/client";
import type { PaymentRequired, PaymentRequirements, SchemeNetworkClient } from "@x402/core/types";
import { z } from "zod";
import type { GateChainReads } from "./chain.ts";

export const PLAN_ROLE = "inference";
const X402_NETWORK = "hedera:testnet";
const USDC_IDS = new Set<string>([HEDERA_TESTNET_EXTERNAL.usdc.tokenId, toLongZeroAddress(HEDERA_TESTNET_EXTERNAL.usdc.tokenId)]);
/** The attestation read (a GET with no content). */
const TIMEOUT_MS = 60_000;
/**
 * A sealed paid call: longer than the gateway's own time limit plus its settlement, so this
 * machine never hangs up on a slow but honest answer. A hang-up counts as work left unpaid at the
 * gateway (red team U1), and five of them a day would lock this machine, which buys for every user
 * of the skill, out of plans until 00:00 UTC (red team review).
 */
export const PAID_CALL_TIMEOUT_MS = DEFAULT_REQUEST_TIMEOUT_MS + 30_000;

export type PlanRefusalCode =
  | "gateway-unreachable"
  | "bad-attestation"
  | "not-admitted"
  | "wrong-network"
  | "wrong-asset"
  | "unexpected-amount"
  | "pay-to-refused"
  | "over-daily-cap"
  | "over-payer-cap"
  | "insufficient-funds"
  | "payment-failed"
  | "bad-answer"
  | "timed-out";

export class PlanPurchaseError extends Error {
  override name = "PlanPurchaseError";
  readonly code: PlanRefusalCode;
  /** True when the machine signed nothing. */
  readonly nothingSigned: boolean;
  /** A purchase that settled although the answer is not usable (it is a cost, with its line). */
  readonly purchase: Purchase | null;
  /**
   * Signed and sent, outcome unknown (no settlement id): the amount that may have been paid. The
   * gate counts it as a cost of the call (the split stays on the safe side) without a ledger line.
   */
  readonly unconfirmed: bigint;
  /**
   * The caller stopped waiting (its budget, `timed-out`) after the payment was signed and sent:
   * the paid call goes on in the background (bounded by `PAID_CALL_TIMEOUT_MS`) so the gateway
   * serves and settles it and never counts this machine as a payer that hung up. Resolves with its
   * purchase once settled (the caller writes its cost line then), null when it was not charged.
   */
  readonly settling: Promise<Purchase | null> | null;
  constructor(code: PlanRefusalCode, message: string, nothingSigned: boolean, after: { purchase?: Purchase; unconfirmed?: bigint; settling?: Promise<Purchase | null> } = {}) {
    super(message);
    this.code = code;
    this.nothingSigned = nothingSigned;
    this.purchase = after.purchase ?? null;
    this.unconfirmed = after.purchase ? 0n : (after.unconfirmed ?? 0n);
    this.settling = after.settling ?? null;
  }
}

/** What one purchase cost, for the ledger and the split. */
export type Purchase = {
  amount: bigint;
  /** The x402 settlement (dash form). */
  txId: string;
  /** The gateway's account (`0.0.x`). */
  payee: string;
  /** The gateway's receipt, when it checked. */
  receipt: SignedReceipt | null;
  line: LedgerLine;
};

/** The daily spend of the plan purchases (UTC days), in memory. */
export class DailySpend {
  readonly #cap: bigint;
  readonly #now: () => number;
  #day = "";
  #spent = 0n;

  constructor(cap: bigint, now: () => number = Date.now) {
    this.#cap = cap;
    this.#now = now;
  }

  #today(): string {
    const day = new Date(this.#now()).toISOString().slice(0, 10);
    if (day !== this.#day) {
      this.#day = day;
      this.#spent = 0n;
    }
    return day;
  }

  /** Reserves `amount`; false over the cap. */
  reserve(amount: bigint): boolean {
    this.#today();
    if (this.#spent + amount > this.#cap) return false;
    this.#spent += amount;
    return true;
  }

  release(amount: bigint): void {
    this.#today();
    this.#spent = this.#spent > amount ? this.#spent - amount : 0n;
  }

  get spent(): bigint {
    this.#today();
    return this.#spent;
  }
}

/**
 * Plans bought for calls that were not charged, per payer and UTC day, in memory: a payer over the
 * limit gets the fallback plan (nothing bought) until the day ends.
 */
export class UnpaidPlans {
  readonly #limit: number;
  readonly #now: () => number;
  #day = "";
  readonly #count = new Map<string, number>();

  constructor(limit: number, now: () => number = Date.now) {
    this.#limit = limit;
    this.#now = now;
  }

  #today(): void {
    const day = new Date(this.#now()).toISOString().slice(0, 10);
    if (day !== this.#day) {
      this.#day = day;
      this.#count.clear();
    }
  }

  /** True while `payer` may still trigger a plan purchase today. */
  allowed(payer: string): boolean {
    this.#today();
    return (this.#count.get(payer.toLowerCase()) ?? 0) < this.#limit;
  }

  /** A plan was bought for one of `payer`'s calls (unpaid until `paid`). */
  bought(payer: string): void {
    this.#today();
    const key = payer.toLowerCase();
    this.#count.set(key, (this.#count.get(key) ?? 0) + 1);
  }

  /** That call was charged: its plan no longer counts. */
  paid(payer: string): void {
    this.#today();
    const key = payer.toLowerCase();
    const left = (this.#count.get(key) ?? 0) - 1;
    if (left > 0) this.#count.set(key, left);
    else this.#count.delete(key);
  }

  unpaid(payer: string): number {
    this.#today();
    return this.#count.get(payer.toLowerCase()) ?? 0;
  }
}

const AttestationSchema = z.object({
  v: z.literal(1),
  role: z.string().max(64),
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  erc8004: z.object({ agentId: z.union([z.string().regex(/^\d{1,78}$/), z.number().int().min(0), z.null()]) }).optional(),
});

const ChatAnswerSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().max(64_000) }) })).min(1),
});

export type PlanBuyerOptions = {
  gatewayUrl: string;
  reads: GateChainReads;
  /** The x402 `exact` client of Hedera, signing for the machine's account (made on demand). */
  scheme: () => SchemeNetworkClient;
  /** The machine's EVM address: the payer the gateway's receipt must name. */
  machineAddress: string;
  /** The one accepted price (base units). */
  price: bigint;
  daily: DailySpend;
  log: Logger;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
};

/**
 * `promise`, or a rejection as soon as `signal` aborts (at once when it already has): a read that
 * takes no signal (a chain read with its own relay time-outs) still ends with the caller's budget.
 */
export function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new Error("aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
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

async function fetchWithTimeout(fetchFn: typeof globalThis.fetch, url: string, init: RequestInit, signal?: AbortSignal, timeoutMs = TIMEOUT_MS): Promise<Response> {
  // an already spent budget sends nothing
  if (signal?.aborted) throw new Error("aborted");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export class PlanBuyer {
  readonly #o: PlanBuyerOptions;
  readonly #fetch: typeof globalThis.fetch;
  readonly #now: () => number;
  /** Purchases signed by this machine (for the tests and `GET /skill`). */
  readonly signed: Array<{ amount: bigint; payTo: string }> = [];

  constructor(options: PlanBuyerOptions) {
    this.#o = options;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#now = options.now ?? Date.now;
  }

  /** The gateway's key, admitted now for `inference`, its HPKE key from the chain, its ERC-8004 identity (claimed, checked by I16). */
  async #gateway(signal?: AbortSignal): Promise<{ address: string; hpke: Uint8Array; agentId: string | null }> {
    const base = this.#o.gatewayUrl.replace(/\/+$/, "");
    let raw: unknown;
    try {
      const response = await fetchWithTimeout(this.#fetch, `${base}/attestation`, { method: "GET", headers: { accept: "application/json" } }, signal);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      raw = await response.json();
    } catch {
      throw new PlanPurchaseError("gateway-unreachable", "the gateway's attestation could not be read", true);
    }
    const attestation = AttestationSchema.safeParse(raw);
    if (!attestation.success || attestation.data.role !== PLAN_ROLE) throw new PlanPurchaseError("bad-attestation", "the gateway's attestation is malformed or not for inference", true);
    const address = attestation.data.address.toLowerCase();
    let admission: Awaited<ReturnType<GateChainReads["admissionOf"]>>;
    try {
      if (!(await untilAborted(this.#o.reads.isAdmitted(address, PLAN_ROLE), signal))) throw new PlanPurchaseError("not-admitted", "the gateway's key is not admitted now on Hedera", true);
      admission = await untilAborted(this.#o.reads.admissionOf(address, PLAN_ROLE), signal);
    } catch (error) {
      if (error instanceof PlanPurchaseError) throw error;
      if (signal?.aborted) throw new PlanPurchaseError("timed-out", "the plan's time was over before the gateway's admission was read", true);
      throw new PlanPurchaseError("not-admitted", "the gateway's admission could not be read", true);
    }
    if (admission === null || admission.expiresAt * 1000 <= this.#now()) throw new PlanPurchaseError("not-admitted", "the gateway has no admission in force", true);
    const agentId = attestation.data.erc8004?.agentId;
    return { address, hpke: parseHpkePublicKey(admission.hpkeKey), agentId: agentId === undefined || agentId === null ? null : String(agentId) };
  }

  /**
   * One paid chat completion; returns the first choice's text and what it cost. Throws
   * `PlanPurchaseError` (with `nothingSigned`) when a check refuses or the call fails.
   */
  async buy(body: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; purchase: Purchase }> {
    const gateway = await this.#gateway(signal);
    const sealed = await sealInnerRequest(gateway.hpke, { path: "/v1/chat/completions", body });
    const url = `${this.#o.gatewayUrl.replace(/\/+$/, "")}${SEALED_PATH}`;
    // `until`: the caller's budget for the unpaid request; the paid one is never cut by it (below)
    const post = (headers: Record<string, string>, until: AbortSignal | undefined) =>
      fetchWithTimeout(this.#fetch, url, { method: "POST", headers: { "content-type": "application/octet-stream", ...headers }, body: sealed.message as Uint8Array<ArrayBuffer> }, until, PAID_CALL_TIMEOUT_MS);

    let first: Response;
    try {
      first = await post({}, signal);
    } catch {
      throw new PlanPurchaseError("gateway-unreachable", "the gateway did not answer", true);
    }
    if (first.status !== 402) throw new PlanPurchaseError("payment-failed", `the gateway answered HTTP ${first.status} instead of asking for payment`, true);
    const header = first.headers.get("payment-required");
    let required: PaymentRequired;
    try {
      if (header === null) throw new Error("no header");
      required = decodePaymentRequiredHeader(header);
    } catch {
      throw new PlanPurchaseError("payment-failed", "the gateway's 402 has no readable requirements", true);
    }

    // every check, before the signer is ever called
    let reserved: { amount: bigint; payTo: string } | null = null;
    let refusal: PlanPurchaseError | null = null;
    const refuse = (code: PlanRefusalCode, message: string) => {
      refusal = new PlanPurchaseError(code, `plan purchase refused, nothing signed: ${message}`, true);
      return { abort: true as const, reason: message };
    };
    const client = new x402Client();
    client.setSpendControls(false);
    client.register(X402_NETWORK, this.#o.scheme());
    client.onBeforePaymentCreation(async ({ selectedRequirements }) => {
      const r: PaymentRequirements = selectedRequirements;
      if (r.network !== X402_NETWORK || r.scheme !== "exact") return refuse("wrong-network", `${r.scheme} on ${r.network} is not exact on Hedera testnet`);
      if (!USDC_IDS.has(String(r.asset).toLowerCase())) return refuse("wrong-asset", "the asset is not Circle USDC");
      if (typeof r.amount !== "string" || !/^[1-9]\d{0,30}$/.test(r.amount) || BigInt(r.amount) !== this.#o.price) {
        return refuse("unexpected-amount", `the gateway asks ${typeof r.amount === "string" && /^\d{1,30}$/.test(r.amount) ? formatUsdc(BigInt(r.amount)) : "?"} USDC, the plan price is ${formatUsdc(this.#o.price)} USDC`);
      }
      let payTo: Awaited<ReturnType<typeof checkPayTo>>;
      try {
        payTo = await untilAborted(checkPayTo({ payTo: String(r.payTo), role: PLAN_ROLE, agentId: gateway.agentId }, this.#o.reads), signal);
      } catch (error) {
        if (signal?.aborted) return refuse("timed-out", "the plan's time was over before payTo was checked");
        throw error;
      }
      if (!payTo.ok) return refuse("pay-to-refused", payTo.message.replace(/^payment refused, nothing signed: /, ""));
      if (payTo.address !== gateway.address) return refuse("pay-to-refused", "payTo is not the key the gateway sealed for");
      // the last point before the signer: a spent budget signs nothing (the paid call would be aborted anyway)
      if (signal?.aborted) return refuse("timed-out", "the plan's time was over");
      if (!this.#o.daily.reserve(this.#o.price)) return refuse("over-daily-cap", "the daily cap of plan purchases is reached");
      reserved = { amount: this.#o.price, payTo: String(r.payTo) };
      return undefined;
    });
    let payment: string;
    try {
      const payload = await client.createPaymentPayload(required);
      payment = encodePaymentSignatureHeader(payload);
    } catch {
      if (refusal !== null) {
        this.#o.log.info("plan.refused", { code: (refusal as PlanPurchaseError).code });
        throw refusal;
      }
      if (reserved !== null) this.#o.daily.release((reserved as { amount: bigint }).amount);
      throw new PlanPurchaseError("payment-failed", "the payment could not be signed", true);
    }
    const held = reserved as { amount: bigint; payTo: string } | null;
    if (held === null) throw new PlanPurchaseError("payment-failed", "the payment was not checked", true);
    this.signed.push({ amount: held.amount, payTo: held.payTo });

    // Once signed and sent, the paid call is not aborted by the caller's budget (the gate's plan
    // budget, the skill's own request limit): the gateway would see its payer gone and count it
    // as work left unpaid (red team U1), and five a day would lock this machine out of plans. It
    // goes on in the background, bounded by `PAID_CALL_TIMEOUT_MS` (longer than the gateway's
    // limit plus its settlement), and only the caller stops waiting.
    const settling = this.#paidCall(() => post({ "payment-signature": payment }, undefined), held, gateway.address, sealed);
    settling.catch(() => {});
    try {
      return await untilAborted(settling, signal);
    } catch (error) {
      if (error instanceof PlanPurchaseError || !signal?.aborted) throw error;
      this.#o.log.info("plan.waiting.stopped", { amount: formatUsdc(held.amount) });
      throw new PlanPurchaseError("timed-out", "the plan's time was over while the paid call was being answered: it finishes and settles in the background", false, {
        unconfirmed: held.amount,
        settling: settling.then(
          (bought) => bought.purchase,
          (late: unknown) => (late instanceof PlanPurchaseError ? late.purchase : null),
        ),
      });
    }
  }

  /** The paid request, sent once, then its answer checked: its text and purchase, or a `PlanPurchaseError` that names what was paid. */
  async #paidCall(
    send: () => Promise<Response>,
    held: { amount: bigint; payTo: string },
    gatewayAddress: string,
    sealed: Awaited<ReturnType<typeof sealInnerRequest>>,
  ): Promise<{ text: string; purchase: Purchase }> {
    // from here on the machine signed: a failure either names its settlement (a purchase with its
    // line) or leaves the amount unconfirmed (a cost of the call, no line)
    const unconfirmed = (code: PlanRefusalCode, message: string) => new PlanPurchaseError(code, message, false, { unconfirmed: held.amount });
    let paid: Response;
    try {
      paid = await send();
    } catch {
      throw unconfirmed("payment-failed", "the paid call failed after signing");
    }
    if (paid.status === 402) {
      this.#o.daily.release(held.amount);
      throw new PlanPurchaseError("payment-failed", "the gateway refused the payment", false);
    }
    const txId = settlementOf(paid);
    const payee = held.payTo;
    const lineWithout = (tx: string) => LedgerLineSchema.parse({ kind: "usdc-cost", amount: held.amount.toString(), asset: "USDC", counterparty: payee, txId: tx, receiptHash: null, at: Math.floor(this.#now() / 1000) });
    const failed = (code: PlanRefusalCode, message: string) =>
      txId === null ? unconfirmed(code, message) : new PlanPurchaseError(code, message, false, { purchase: { amount: held.amount, txId, payee, receipt: null, line: lineWithout(txId) } });
    if (paid.status !== 200) throw failed("payment-failed", `the gateway answered HTTP ${paid.status}`);
    let inner;
    try {
      inner = await sealed.openResponse(new Uint8Array(await paid.arrayBuffer()));
    } catch {
      throw failed("bad-answer", "the gateway's answer cannot be opened");
    }
    const receipt = await this.#checkReceipt(inner.receipt, gatewayAddress, sealed.plaintext, inner.body);
    if (txId === null) {
      // an inner error is never charged (enclave-api.md): nothing was paid
      if (inner.status >= 400) {
        this.#o.daily.release(held.amount);
        throw new PlanPurchaseError("bad-answer", `the gateway's inner status is ${inner.status} (not charged)`, false);
      }
      throw unconfirmed("bad-answer", "the gateway's answer names no settlement");
    }
    const line = receipt !== null ? ledgerLineFromReceipt(receipt, { kind: "usdc-cost", counterparty: payee }) : lineWithout(txId);
    const purchase: Purchase = { amount: held.amount, txId, payee, receipt, line };
    if (inner.status !== 200) throw new PlanPurchaseError("bad-answer", `the gateway's inner status is ${inner.status}`, false, { purchase });
    const answer = ChatAnswerSchema.safeParse(inner.body);
    if (!answer.success) throw new PlanPurchaseError("bad-answer", "the gateway's answer has no text", false, { purchase });
    this.#o.log.info("plan.bought", { tx: txId, amount: formatUsdc(held.amount), receipt: receipt !== null });
    return { text: answer.data.choices[0]!.message.content, purchase };
  }

  async #checkReceipt(raw: SignedReceipt | null, gateway: string, plaintext: Uint8Array, body: unknown): Promise<SignedReceipt | null> {
    if (raw === null) return null;
    try {
      const verified = await verifyReceipt(raw);
      const r = raw.receipt;
      const ok =
        verified.ok &&
        raw.signer.toLowerCase() === gateway &&
        r.role === PLAN_ROLE &&
        r.payer.toLowerCase() === this.#o.machineAddress.toLowerCase() &&
        BigInt(r.amount) === this.#o.price &&
        r.requestHash.toLowerCase() === hashBody(plaintext).toLowerCase() &&
        r.responseHash.toLowerCase() === hashBody(JSON.stringify(body ?? null)).toLowerCase();
      if (!ok) this.#o.log.warn("plan.receipt.refused");
      return ok ? raw : null;
    } catch {
      return null;
    }
  }
}

function settlementOf(response: Response): string | null {
  const header = response.headers.get("payment-response");
  if (header === null) return null;
  try {
    const settle = decodePaymentResponseHeader(header);
    return typeof settle.transaction === "string" && isTransactionId(settle.transaction) ? toDashTransactionId(settle.transaction) : null;
  } catch {
    return null;
  }
}
