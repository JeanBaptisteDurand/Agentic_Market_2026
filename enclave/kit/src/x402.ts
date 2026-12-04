/**
 * The x402 server side of a machine (spec S2 § 1, "Le serveur x402"):
 * - `@x402/hedera` 2.33.0, scheme `exact`, network `hedera:testnet`, asset Circle USDC `0.0.429274`;
 * - `payTo` = the machine's own Hedera account (x402 on Hedera has one recipient, a fixed price,
 *   and the facilitator pays the fees);
 * - facilitators in order: Blocky402 testnet, then x402.org, then Launa (all without a key), from
 *   the environment; a facilitator that fails is moved to the end and the next one is used;
 * - every 402 answer declares `extensions.bazaar` (`info` and `schema`), so the facilitator can
 *   list the resource in the Bazaar.
 *
 * Wire (x402 v2): the 402 carries the requirements in the `PAYMENT-REQUIRED` header (base64 JSON)
 * and, for readability, in the JSON body; the client pays with `PAYMENT-SIGNATURE` (the name
 * `X-PAYMENT` of COMMON.md is accepted too) and retries the same request; success carries
 * `PAYMENT-RESPONSE`.
 *
 * Flow: verify (facilitator `/verify`) → serve → settle (`/settle`). A failed settlement returns
 * a 402 and never the result.
 *
 * Replays: the machine never trusts the facilitator alone to refuse a payment used twice (its
 * `/verify` is only a preflight). A payment (the Hedera transaction id of the signed transfer, see
 * `paymentReplayKey`) is reserved before `/verify`, so two requests carrying it at once cannot
 * both pass; it is burnt as soon as a settlement is attempted, whatever the answer, and kept 15 minutes (longer than a Hedera
 * transaction stays valid, 180 s); it is given back only when nothing was settled (the work
 * failed). A settled transaction id seen before is refused too, before any pack or receipt. Both memories key a
 * Hedera payment on its canonical transaction id (`normalizeTransactionId`): every written form of one id
 * (`@` or dashes, padded or not, with a `/nonce` or `?scheduled` suffix) is one payment. A payment whose id
 * carries a nonce other than 0 or the scheduled flag is refused before `/verify`: a user's transfer never
 * carries either, and Hedera refuses such a twin of a payment at precheck, which the facilitator reports as an
 * unclear `transaction_failed` (review of the settlement look-up, 4/12, finding 1).
 */
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { HTTPFacilitatorClient, x402ResourceServer, type FacilitatorClient } from "@x402/core/server";
import type { Network, PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { inspectHederaTransaction } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { canonicalJson, HEDERA_TESTNET_EXTERNAL } from "@am/sdk";
import { Transaction } from "@hiero-ledger/sdk";
import { createHash } from "node:crypto";
import { normalizeTransactionId } from "./ids.ts";
import type { Logger } from "./log.ts";
import { silentLogger } from "./log.ts";
import type { SettlementLookup, SettlementLookupResult, SettlementLookupVerdict } from "./settlementLookup.ts";

export const X402_NETWORK: Network = "hedera:testnet";
export const X402_ASSET = HEDERA_TESTNET_EXTERNAL.usdc.tokenId;
/** Blocky402 testnet (default), then the two keyless backups (listed in spec S2; settlement through them untested until test S5). */
export const DEFAULT_FACILITATOR_URLS = [
  "https://api.testnet.blocky402.com",
  "https://x402.org/facilitator",
  "https://testnet.facilitator.launa.dev",
] as const;

/** What one paid resource costs and how it is described in the 402 and the Bazaar. */
export type Price = {
  /** Circle USDC base units (6 decimals). */
  amount: bigint;
  /** Absolute URL or path of the resource, as the 402 names it. */
  resource: string;
  description: string;
  mimeType?: string;
  /** The Bazaar declaration: an example JSON input, its JSON schema, an example output. */
  discovery: { input: Record<string, unknown>; inputSchema: Record<string, unknown>; output?: unknown };
};

export type PaymentDecision =
  | { kind: "required"; response: Response }
  | { kind: "verified"; payment: VerifiedPayment };

export type VerifiedPayment = {
  payload: PaymentPayload;
  requirements: PaymentRequirements;
  extensions: Record<string, unknown>;
  /** The payer as the facilitator names it (a `0.0.x` account on Hedera). */
  payer: string;
  /** The payment's replay key (reserved until settled or released). */
  replayKey: string;
  /**
   * When the payer's signed transfer stops being valid on Hedera (ms since the epoch): its
   * transaction id's valid start plus its valid duration. A settlement after it fails
   * (`TRANSACTION_EXPIRED`), so the work of the call must end before it. Null when the payload is
   * not a readable Hedera transaction (the `transferExecutor` method, the tests' mock payments).
   */
  validUntil: number | null;
};

/**
 * The end of a payment's validity window (ms since the epoch), read from the partially signed
 * Hedera transfer of an `exact` `cryptoTransfer` payload, or null. The `@x402/hedera` 2.33.0
 * client signs with the SDK's defaults: a valid start 3 to 8 s in the past
 * (`TransactionId.generate`) and a valid duration of 120 s, so the window is ≈ 112 to 117 s from
 * the signature, which happens after the 402 and before the body is sent again.
 */
export function paymentValidUntil(payload: PaymentPayload): number | null {
  const transaction = (payload.payload as { transaction?: unknown } | undefined)?.transaction;
  if (typeof transaction !== "string" || transaction.length < 16 || transaction.length > 64 * 1024) return null;
  try {
    const tx = Transaction.fromBytes(Buffer.from(transaction, "base64"));
    const start = tx.transactionId?.validStart;
    const duration = tx.transactionValidDuration;
    if (!start || typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) return null;
    const until = start.toDate().getTime() + duration * 1000;
    return Number.isFinite(until) ? until : null;
  } catch {
    return null;
  }
}

export type Settlement =
  | { ok: true; transaction: string; payer: string; headers: Record<string, string> }
  | {
      ok: false;
      reason: string;
      response: Response;
      /**
       * True when the facilitator answered and refused the settlement (the payer's transfer did not
       * go through, or named a transaction already settled): the payer's doing. False for a network
       * error with the facilitator.
       */
      refused: boolean;
    };

export type PaymentGateOptions = {
  facilitators: FacilitatorClient[];
  /** The machine's Hedera account (`0.0.x`), or null while it is not funded yet. */
  payTo: () => string | null;
  network?: Network;
  asset?: string;
  /** How long the payer's signed transfer stays valid (seconds); default 180. */
  maxTimeoutSeconds?: number;
  log?: Logger;
  /** How long a used payment and a settled transaction id are remembered (ms); default 15 minutes. */
  replayMemoryMs?: number;
  now?: () => number;
  /**
   * When the facilitator's answer about a settlement is lost or unclear (a network error, a time-out,
   * "submitted but no receipt"), the payer's own transaction is looked up on the mirror node
   * (`mirrorSettlementLookup`): if it paid the price to this machine, the call is answered and charged
   * as settled (docs/chaos.md § 3, C1). Without it, such a payment is reported as not charged.
   */
  settlementLookup?: SettlementLookup;
};

/**
 * Facilitator answers that do not say the transfer was not submitted: the payer's transaction is looked up
 * (`settlementLookup`). A refusal from verification (an invalid payload, the payer's balance) is final.
 */
export const AMBIGUOUS_SETTLE_REASONS: ReadonlySet<string> = new Set(["transaction_failed", "unexpected_settle_error", "settlement_pending", "settlement_failed"]);

/** How long after a lost facilitator answer the mirror node is asked for the payer's transaction (it lags consensus by seconds). */
export const SETTLEMENT_LOOKUP_MS = 12_000;

/**
 * How far the machine's clock may be ahead of Hedera's consensus time: a transfer the look-up finds must have
 * reached consensus no earlier than this before the settle attempt started, or it is an earlier settlement of the
 * same payment (a replay Hedera refused as a duplicate), never this one.
 */
export const CONSENSUS_CLOCK_ALLOWANCE_MS = 5_000;

/**
 * The transaction id of a Hedera `exact` payment (`0.0.x@seconds.nanos`, maybe with `?scheduled` and `/nonce`, as the
 * SDK writes it), its canonical dash form, and whether it is a plain user transaction (no nonce other than 0, not
 * scheduled); null when the payload is not a readable Hedera transaction.
 */
export function hederaPaymentId(payload: PaymentPayload): { raw: string; canonical: string | null; plain: boolean } | null {
  const transaction = (payload.payload as { transaction?: unknown } | undefined)?.transaction;
  if (typeof transaction !== "string") return null;
  let raw: string;
  try {
    raw = inspectHederaTransaction(transaction).transactionId;
  } catch {
    return null;
  }
  const m = /^\d+\.\d+\.\d+@\d{1,12}\.\d{1,9}(\?scheduled)?(?:\/(\d+))?$/.exec(raw);
  const plain = m !== null && m[1] === undefined && (m[2] === undefined || BigInt(m[2]) === 0n);
  return { raw, canonical: normalizeTransactionId(raw), plain };
}

/** The key under which the gate remembers a settled transaction: its canonical id when it is a Hedera transaction id. */
function settledKey(transaction: string): string {
  return normalizeTransactionId(transaction) ?? transaction;
}

/**
 * One payment's identity. A Hedera `exact` payment is a signed transfer: its identity is the
 * canonical transaction id inside it (Hedera itself refuses an id it has seen), whatever wraps it: another
 * field next to `transaction`, or its base64 written otherwise (a newline, no padding), would
 * otherwise be a "new" payment, verified and served again, then fail to settle (red team R1,
 * docs/security-review.md). Anything that does not decode keeps the canonical JSON of its scheme
 * payload (the facilitator refuses it anyway).
 */
export function paymentReplayKey(payload: PaymentPayload, header: string): string {
  const id = hederaPaymentId(payload);
  // every written form of one id is one payment (a `/0` nonce, a `?scheduled` or `/1` twin: the same transfer's id)
  if (id !== null) return createHash("sha256").update(`hedera-tx:${id.canonical ?? id.raw}`).digest("hex");
  let text: string;
  try {
    text = canonicalJson(payload.payload);
  } catch {
    text = header;
  }
  return createHash("sha256").update(text).digest("hex");
}

/** How long the kit waits for one facilitator call (`/verify`, `/settle`), by default. */
export const FACILITATOR_TIMEOUT_MS = 30_000;

/** The facilitators of the environment, in order (`FACILITATOR_URLS`, comma separated). */
export function facilitatorsFromUrls(urls: readonly string[], timeoutMs = FACILITATOR_TIMEOUT_MS): FacilitatorClient[] {
  return urls.map((url) => new HTTPFacilitatorClient({ url, timeoutMs }));
}

const PAYMENT_HEADERS = ["payment-signature", "x-payment"] as const;

export class PaymentGate {
  readonly #facilitators: FacilitatorClient[];
  readonly #payTo: () => string | null;
  readonly #network: Network;
  readonly #asset: string;
  readonly #maxTimeoutSeconds: number;
  readonly #log: Logger;
  #server: x402ResourceServer | null = null;
  /** Payments reserved (in flight: expiry Infinity) or used (expiry set), by replay key. */
  readonly #payments = new Map<string, number>();
  /** Settled transaction ids, with their expiry. */
  readonly #settledTx = new Map<string, number>();
  readonly #replayMemoryMs: number;
  readonly #now: () => number;
  readonly #lookup: SettlementLookup | null;
  #initializing: Promise<x402ResourceServer> | null = null;

  constructor(options: PaymentGateOptions) {
    if (options.facilitators.length === 0) throw new Error("at least one x402 facilitator is needed");
    this.#facilitators = [...options.facilitators];
    this.#payTo = options.payTo;
    this.#network = options.network ?? X402_NETWORK;
    this.#asset = options.asset ?? X402_ASSET;
    this.#maxTimeoutSeconds = options.maxTimeoutSeconds ?? 180;
    this.#log = options.log ?? silentLogger;
    this.#replayMemoryMs = options.replayMemoryMs ?? 15 * 60_000;
    this.#now = options.now ?? Date.now;
    this.#lookup = options.settlementLookup ?? null;
  }

  #prune(): void {
    const now = this.#now();
    for (const map of [this.#payments, this.#settledTx]) {
      for (const [key, expiry] of map) if (expiry <= now) map.delete(key);
    }
  }

  /** Gives a reserved payment back: nothing was settled (the work failed or was refused). */
  release(payment: VerifiedPayment): void {
    if (this.#payments.get(payment.replayKey) === Number.POSITIVE_INFINITY) this.#payments.delete(payment.replayKey);
  }

  #burn(key: string): void {
    this.#payments.set(key, this.#now() + this.#replayMemoryMs);
  }

  /** Builds the resource server on the first facilitator that answers `/supported` for Hedera exact. */
  async #ready(): Promise<x402ResourceServer> {
    if (this.#server) return this.#server;
    this.#initializing ??= (async () => {
      let lastError: unknown;
      for (let i = 0; i < this.#facilitators.length; i++) {
        const facilitator = this.#facilitators[0]!;
        const server = new x402ResourceServer(facilitator);
        server.register(this.#network, new ExactHederaScheme());
        server.registerExtension(bazaarResourceServerExtension);
        try {
          await server.initialize();
          if (!server.getSupportedKind(2, this.#network, "exact")) throw new Error("no exact scheme for this network");
          this.#server = server;
          this.#log.info("x402.facilitator", { index: i });
          return server;
        } catch (error) {
          lastError = error;
          this.#log.warn("x402.facilitator.down", { index: i });
          this.#facilitators.push(this.#facilitators.shift()!);
        }
      }
      throw new Error("no x402 facilitator answers for Hedera exact", { cause: lastError });
    })().finally(() => {
      this.#initializing = null;
    });
    return this.#initializing;
  }

  /** A facilitator call failed for network reasons: use the next one from now on. */
  #rotate(): void {
    this.#facilitators.push(this.#facilitators.shift()!);
    this.#server = null;
  }

  #transport(resource: string) {
    // What the bazaar extension reads to fill in the HTTP method (an HTTPRequestContext shape).
    return { method: "POST", path: resource, adapter: { getPath: () => resource } };
  }

  async #requirements(price: Price): Promise<{ server: x402ResourceServer; requirements: PaymentRequirements; extensions: Record<string, unknown> }> {
    const payTo = this.#payTo();
    if (payTo === null) throw new PaymentUnavailableError("the machine's account is not funded yet");
    const server = await this.#ready();
    const [requirements] = await server.buildPaymentRequirements({
      scheme: "exact",
      network: this.#network,
      payTo,
      price: { asset: this.#asset, amount: price.amount.toString() },
      maxTimeoutSeconds: this.#maxTimeoutSeconds,
    });
    if (!requirements) throw new PaymentUnavailableError("no payment requirements");
    const declared = declareDiscoveryExtension({
      bodyType: "json",
      input: price.discovery.input,
      inputSchema: price.discovery.inputSchema,
      ...(price.discovery.output === undefined ? {} : { output: { example: price.discovery.output } }),
    });
    const extensions = server.enrichExtensions(declared, this.#transport(price.resource));
    return { server, requirements, extensions };
  }

  /** The 402 answer for this price (requirements in the clear, bazaar extension included). */
  async paymentRequired(price: Price, error?: string): Promise<Response> {
    const { server, requirements, extensions } = await this.#requirements(price);
    const body: PaymentRequired = await server.createPaymentRequiredResponse(
      [requirements],
      { url: price.resource, description: price.description, mimeType: price.mimeType ?? "application/json" },
      error,
      extensions,
      this.#transport(price.resource),
    );
    return new Response(JSON.stringify(body), {
      status: 402,
      headers: { "content-type": "application/json", "cache-control": "no-store", "payment-required": encodePaymentRequiredHeader(body) },
    });
  }

  /**
   * Reads and verifies the payment of a request: a 402 when there is none or it does not verify;
   * otherwise the verified payment, to settle after serving.
   */
  async check(headers: Headers, price: Price): Promise<PaymentDecision> {
    const header = PAYMENT_HEADERS.map((h) => headers.get(h)).find((v) => v !== null && v !== "");
    if (header === undefined || header === null) return { kind: "required", response: await this.paymentRequired(price) };
    let payload: PaymentPayload;
    try {
      payload = decodePaymentSignatureHeader(header);
    } catch {
      return { kind: "required", response: await this.paymentRequired(price, "invalid payment header") };
    }
    // a nonce or the scheduled flag: never a user's payment, refused before /verify (a twin of a settled payment)
    const hederaId = hederaPaymentId(payload);
    if (hederaId !== null && !hederaId.plain) {
      this.#log.info("x402.verify.refused", { reason: "transaction id with a nonce or scheduled" });
      return { kind: "required", response: await this.paymentRequired(price, "the payment's transaction id carries a nonce or the scheduled flag: sign a plain transfer") };
    }
    const replayKey = paymentReplayKey(payload, header);
    this.#prune();
    if (this.#payments.has(replayKey)) {
      this.#log.info("x402.replay.refused");
      return { kind: "required", response: await this.paymentRequired(price, "this payment was already used: sign a new one") };
    }
    // reserved before any await: the same payment sent twice at once passes once
    this.#payments.set(replayKey, Number.POSITIVE_INFINITY);
    let reserved = true;
    try {
      const { server, requirements, extensions } = await this.#requirements(price);
      const matched = server.findMatchingRequirements([requirements], payload);
      if (!matched) return { kind: "required", response: await this.paymentRequired(price, "the payment does not match these requirements") };
      let verified: Awaited<ReturnType<x402ResourceServer["verifyPayment"]>>;
      try {
        verified = await server.verifyPayment(payload, matched, extensions, this.#transport(price.resource));
      } catch {
        this.#log.warn("x402.verify.failed", { reason: "facilitator error" });
        this.#rotate();
        return { kind: "required", response: await this.paymentRequired(price, "the facilitator could not verify the payment, retry") };
      }
      if (!verified.isValid) {
        this.#log.info("x402.verify.refused", { reason: verified.invalidReason ?? "invalid" });
        return { kind: "required", response: await this.paymentRequired(price, verified.invalidReason ?? "invalid payment") };
      }
      const payer = verified.payer ?? "";
      reserved = false; // kept: the caller settles or releases it
      return { kind: "verified", payment: { payload, requirements: matched, extensions, payer, replayKey, validUntil: paymentValidUntil(payload) } };
    } finally {
      if (reserved) this.#payments.delete(replayKey);
    }
  }

  /**
   * Settles a verified payment, after the work is done. `payerAccount`: the payer's `0.0.x` account when the
   * facilitator named it by its EVM address (the machine resolved it), so a look-up credits only its transfer.
   */
  async settle(payment: VerifiedPayment, price: Price, options: { payerAccount?: string | null } = {}): Promise<Settlement> {
    // burnt from the first attempt on, whatever the answer: a payment never serves twice
    this.#burn(payment.replayKey);
    const started = this.#now();
    const server = await this.#ready();
    let settled: Awaited<ReturnType<x402ResourceServer["settlePayment"]>>;
    try {
      settled = await server.settlePayment(payment.payload, payment.requirements, payment.extensions, this.#transport(price.resource));
    } catch {
      this.#log.warn("x402.settle.failed", { reason: "facilitator error" });
      this.#rotate();
      // the facilitator may have submitted the payer's transfer before its answer was lost
      const landed = await this.#lookUp(payment, started, price, options.payerAccount ?? null);
      if ("response" in landed || landed.ok) return landed;
      return { ok: false, reason: "settlement failed", refused: landed.verdict === "earlier" && landed.seenHere, response: await this.paymentRequired(price, landed.text) };
    }
    if (!settled.success || !settled.transaction) {
      const reason = settled.errorReason ?? "settlement failed";
      if (AMBIGUOUS_SETTLE_REASONS.has(reason) || settled.transaction) {
        const landed = await this.#lookUp(payment, started, price, options.payerAccount ?? null);
        if ("response" in landed || landed.ok) return landed;
        if (landed.verdict === "unknown") {
          // the payer may have paid: told which transaction to check, and not counted as having left a call unpaid
          this.#log.warn("x402.settle.unconfirmed", { reason });
          return { ok: false, reason, refused: false, response: await this.paymentRequired(price, landed.text) };
        }
        if (landed.verdict === "earlier") {
          // the payer's doing only when this gate saw that transaction settle: otherwise the record may predate
          // this attempt because the machine's clock runs ahead of Hedera's (review of the look-up, 4/12, finding 4)
          return { ok: false, reason, refused: landed.seenHere, response: await this.paymentRequired(price, landed.text) };
        }
      }
      this.#log.warn("x402.settle.refused", { reason });
      return { ok: false, reason, refused: true, response: await this.paymentRequired(price, reason) };
    }
    return this.#accept(settled.transaction, settled.payer || payment.payer, encodePaymentResponseHeader(settled), price);
  }

  async #accept(transaction: string, payer: string, header: string, price: Price): Promise<Settlement> {
    this.#prune();
    const key = settledKey(transaction);
    if (this.#settledTx.has(key)) {
      this.#log.error("x402.settle.duplicate");
      return { ok: false, reason: "this transaction was already settled", refused: true, response: await this.paymentRequired(price, "this payment was already used: sign a new one") };
    }
    this.#settledTx.set(key, this.#now() + this.#replayMemoryMs);
    return { ok: true, transaction, payer, headers: { "payment-response": header } };
  }

  /**
   * The payer's own transaction on the mirror node, after a lost or unclear facilitator answer: a settlement
   * when it paid the price to this machine; otherwise the text the payer is told.
   */
  async #lookUp(
    payment: VerifiedPayment,
    started: number,
    price: Price,
    payerAccount: string | null,
  ): Promise<Settlement | { ok: false; text: string; verdict: SettlementLookupVerdict | "skipped"; seenHere: boolean }> {
    const notCharged = { ok: false as const, text: "settlement failed, nothing was charged", verdict: "skipped" as const, seenHere: false };
    const transaction = (payment.payload.payload as { transaction?: unknown } | undefined)?.transaction;
    if (this.#lookup === null || typeof transaction !== "string") return notCharged;
    // expired before this attempt started: Hedera refused it (TRANSACTION_EXPIRED), whatever an earlier attempt did
    if (payment.validUntil !== null && payment.validUntil < started) return notCharged;
    let transactionId: string;
    try {
      transactionId = inspectHederaTransaction(transaction).transactionId;
    } catch {
      return notCharged;
    }
    const payTo = payment.requirements.payTo;
    // within the settlement's own allowance (FACILITATOR_TIMEOUT_MS), and at least one look-up
    const deadline = Math.min(this.#now() + SETTLEMENT_LOOKUP_MS, started + FACILITATOR_TIMEOUT_MS);
    const answer: SettlementLookupVerdict | SettlementLookupResult = await this.#lookup({
      transactionId,
      payTo,
      payer: payment.payer,
      payerAccount,
      asset: payment.requirements.asset,
      amount: BigInt(payment.requirements.amount),
      notBefore: started - CONSENSUS_CLOCK_ALLOWANCE_MS,
      deadline,
    }).catch(() => "unknown" as const);
    const { verdict, consensusAt } = typeof answer === "string" ? { verdict: answer, consensusAt: null } : answer;
    this.#log.warn("x402.settle.lookup", { verdict });
    if (verdict === "landed") {
      const header = encodePaymentResponseHeader({ success: true, transaction: transactionId, network: payment.requirements.network, payer: payment.payer });
      return this.#accept(transactionId, payment.payer, header, price);
    }
    if (verdict === "unknown") return { ok: false, verdict, seenHere: false, text: `settlement not confirmed: if transaction ${transactionId} shows on Hedera, it paid for a call that was not answered` };
    if (verdict === "earlier") {
      this.#prune();
      const seenHere = this.#settledTx.has(settledKey(transactionId));
      // both clocks: a record "earlier" than an attempt this gate never settled may be the machine's clock running ahead
      this.#log.warn("x402.settle.replay", {
        consensusAt: consensusAt === null ? null : new Date(consensusAt).toISOString(),
        attemptStartedAt: new Date(started).toISOString(),
        seenHere,
      });
      // not seen here: the transfer may be this attempt's, on a machine whose clock runs ahead of Hedera's,
      // so the answer names it and says what it may have paid for (the payer is not counted as unpaid)
      const text = seenHere
        ? "this payment was already settled earlier: sign a new one"
        : `this payment was already settled earlier (transaction ${transactionId}); if no call was answered for it, it paid for a call that was not answered: sign a new one`;
      return { ok: false, verdict, seenHere, text };
    }
    return { ...notCharged, verdict };
  }
}

export class PaymentUnavailableError extends Error {
  override name = "PaymentUnavailableError";
}
