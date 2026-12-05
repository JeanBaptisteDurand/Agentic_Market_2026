/**
 * A sealed machine (spec S2 § 1; ARCHITECTURE F1): what every role builds on.
 *
 * Boot, in order (each step retried until it succeeds; the process never crashes on a network
 * error):
 * 1. keys born in memory, REPORTDATA bound to them, Intel proof asked to dstack (`Machine.create`);
 * 2. `/attestation` served at once (in the clear), so the operator can read and admit it;
 * 3. wait for the operator's 25 HBAR (the hollow account appears on the mirror node);
 * 4. first transaction: create `ledger-<agent>` with the machine key as submit key (completes
 *    the account), then write the 25 HBAR as the machine's HBAR cost; then (B14) associate Circle
 *    USDC with its own account, paid by itself from the 25 HBAR, once (skipped when the mirror node
 *    says it is associated already), so the first x402 payment to it does not make the
 *    facilitator pay the automatic association;
 * 5. wait for `EnclaveRegistry.isAdmitted(address, role)`: no paid call before (503);
 * 6. name its operator on `EnclaveRegistry` (`setOperator`, signed by the machine key) when
 *    `operator` is set: sending an admission gives no right, the key or the platform names who
 *    may revoke it;
 * 7. register the ERC-8004 identity (P0), then ask for the "tee-attestation" verdict (P1); after a
 *    lapse (a verdict withdrawn by `withdrawValidation`), a new admission answers it again.
 *
 * A quote admits once (either route): a renewal needs a new one. `POST /attestation/renew` asks
 * dstack for a new quote over the same REPORTDATA (same keys, same role), at most once a minute.
 *
 * Routes of the kit: `GET /health`, `GET /attestation`, `POST /attestation/renew`,
 * `GET /.well-known/agent-registration.json`, `POST /sealed/v1`. A role adds its sealed routes (`sealedRoute`) and its clear routes (`app`).
 * Every paid call: payment (credit or x402) → work → settlement → signed receipt → one ledger
 * line (I9). Logs hold sizes, durations and codes, never content.
 */
import { BRAND, HEDERA_TESTNET_EXTERNAL, ledgerLineFromReceipt, type SignedReceipt } from "@am/sdk";
import { Hono, type Context } from "hono";
import { keccak256, type Hex } from "viem";
import { AdmissionWatch, type AdmissionReader, type RegistryOperatorOps } from "./admission.ts";
import { AnswerCache, type CachedAnswer, sealedMessageKey } from "./answerCache.ts";
import { attestationDocument, ProofError, proveMachine, type MachineProof } from "./attestation/document.ts";
import type { TeeAttester } from "./attestation/evidence.ts";
import { BodyTooSlowError, readBodyLimited, type BodyPace } from "./body.ts";
import { registrationFile, validationRequestHash, type Erc8004Ops } from "./erc8004.ts";
import type { HederaOps } from "./hedera.ts";
import { normalizeTransactionId } from "./ids.ts";
import type { MachineKeys } from "./keys.ts";
import { Ledger } from "./ledger.ts";
import type { Logger } from "./log.ts";
import { resolvePayer, type PayerDirectory, type PayerIdentity } from "./payers.ts";
import { signMachineReceipt } from "./receipts.ts";
import { BilledErrors, DEFAULT_BILLED_ERROR_COOL_DOWN_MS, DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY, DEFAULT_X402_IN_FLIGHT_PER_PAYER, secondsUntilUtcMidnight, UnpaidWork } from "./unpaid.ts";
import { checkSealedLimit, MAX_SEALED_BYTES, openSealedRequest, ReplayGuard, responseHashOf, SealedEnvelopeError, SEALED_PATH, type InnerRequest, type InnerResponse } from "./sealed.ts";
import { PaymentUnavailableError, type PaymentGate, type Price, type VerifiedPayment } from "./x402.ts";

/** What a route answers inside the seal. */
export type InnerResult = {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
  /** The gateway's GPU check hash for the receipt (32 zero bytes otherwise). */
  gpuCheckHash?: Hex;
  /**
   * An answer of 400 or more whose work still cost the machine (the gateway's model provider may
   * have billed it: a time-out after the request was sent, a provider 5xx, an unreadable answer).
   * Not charged, as every error; but it counts against the payer's daily allowance of billed
   * errors (`MachineConfig.billedErrorsPerPayerDaily`), so a request shaped to fail after the
   * provider's work is not free work, call after call (red team goal 5, remains 2).
   */
  billed?: boolean;
};

/** What the kit's run of a route gives back: the route's result, marked when the kit dropped a late answer. */
type RunResult = InnerResult & { droppedLate?: true };

/** A prepaid way to pay one call (the gateway's credit token). */
export type PrepaidUse = {
  payer: PayerIdentity;
  /** Base units this call counts for (the pack price divided by its size). */
  amount: bigint;
  /** The receipt's `payment`: `credit:<id>`. */
  payment: string;
  /** The transaction that bought the pack: the ledger line's `txId`. */
  txId: string;
  /** Consumes the call (after a successful answer). */
  commit(): void;
  /** Gives the call back (the answer failed). */
  release(): void;
  /**
   * True: a caller who hangs up after the work answered under 400 is charged from this prepaid
   * payment as if it had stayed (the unit is committed, the receipt signed, the revenue line and
   * the `settled` hook run; the answer is kept for a retry of the same bytes), and nothing counts
   * as unpaid: the work was paid for in advance. The gateway's credit packs (5/12, gwvc: hang-ups
   * on a shared demo payer's pack stopped that payer for the UTC day). Absent: the unit is given
   * back and the call counts as unpaid work, as for an x402 payment (`MachineConfig.unpaidPerPayerDaily`).
   */
  chargedWhenCallerGone?: boolean;
};

/** The sealed message a request came in, as the kit opened it (given to `SealedRoute.prepaid`). */
export type SealedEnvelope = {
  /** Its HPKE `enc` (`0x` + 64 lowercase hex): the first 32 bytes of the message, unique per sealed request. */
  enc: `0x${string}`;
};

/** What the kit gives a sealed route's work. */
export type RouteContext = {
  payer: PayerIdentity | null;
  signal: AbortSignal;
  /** The time left (ms, ≥ 0) before the kit stops this call's work (`signal` then aborts). */
  timeLeftMs(): number;
};

export type SealedRoute = {
  /** The price of this call (a paid route), or an answer that refuses it before any payment. Absent: a free route. */
  price?(request: InnerRequest): Price | InnerResult;
  /** Checked before taking any payment (the gateway's provider check, I2): not ok → outer 503. */
  available?(): Promise<{ ok: true } | { ok: false; reason: string }>;
  /**
   * A prepaid payment carried by the request (`x-credit-token`): used instead of x402. `envelope`
   * is the sealed message the request came in (its `enc`, the replay guard's key), for a proof
   * bound to that one message (the gateway's credit proof v2).
   */
  prepaid?(request: InnerRequest, price: Price, envelope: SealedEnvelope): Promise<{ use: PrepaidUse } | { refused: string } | null>;
  /**
   * The work. A status of 400 or more is not charged and gets no receipt. `signal` aborts when the
   * call's time is over; `timeLeftMs()` says how long until then (the request limit, counted from
   * the body's receipt, or the payment's window when it ends sooner).
   */
  handle(request: InnerRequest, context: RouteContext): Promise<InnerResult>;
  /**
   * Called once per charged call of this route (a settled x402 payment, or a prepaid credit
   * consumed: `SettledPayment.via`), after the charge, the receipt and the revenue line (a skill's
   * split). Never changes the answer: a throw or a rejection is logged.
   */
  settled?(request: InnerRequest, event: SettledPayment): void | Promise<void>;
  /**
   * Called once for a paid call whose work answered under 400 but that was **not charged**: the
   * caller had gone, the settlement failed, or the answer came after the call's deadline and was
   * dropped (`too-late`) (a skill gives back what it counted on that payment, e.g. its plan
   * reserve). Not called for an answer of 400 or more (the route saw it). Never changes the answer:
   * a throw is logged.
   */
  unsettled?(request: InnerRequest, reason: UnsettledReason): void;
};

/** Why a paid call whose work answered under 400 was not charged (the `unsettled` hook of a route). */
export type UnsettledReason = "caller-gone" | "settlement-failed" | "too-late";

/** A payment the facilitator settled for one sealed call (the `settled` hook of a route). */
export type SettledPayment = {
  payer: PayerIdentity;
  /** Base units settled (the route's price). */
  amount: bigint;
  /** The settlement's Hedera transaction id (`0.0.x-sss-nnn`). */
  transaction: string;
  /** The receipt signed for this call. */
  receipt: SignedReceipt;
  /**
   * How the call was paid: `x402` (settled after the work, `transaction` is that settlement) or
   * `credit` (a prepaid credit consumed after the work; `transaction` is the x402 settlement that
   * bought it, the receipt's `payment` names the credit).
   */
  via: "x402" | "credit";
};

export type MachineConfig = {
  role: string;
  /** For `skill:<id>`: the skill version in receipts. */
  skillVersion?: string;
  /** The image version shown in `/attestation`. */
  imageVersion: string;
  /** This machine's public base URL (the agentURI and the 402 resources are built from it). */
  publicUrl: string | null;
  /** `EnclaveRegistry`'s address (the ERC-8004 validator), when deployed. */
  enclaveRegistry: string | null;
  /** The ERC-8004 registration file's name, description, image and services. */
  identity: { name: string; description: string; image?: string; services: Array<{ name: string; endpoint: string; version?: string }> };
  /** Paid calls in flight per payer (20 for the gateway, 1 for a skill). */
  maxInFlightPerPayer?: number;
  /**
   * Verified x402 payments of one payer being served at once, before they settle (default 1). The
   * facilitator's `/verify` checks a payer's balance against one payment and holds nothing, so 20
   * payments signed at once over the balance of one would all be served, and one paid (red team
   * U2). A payer who wants calls in parallel buys a credit pack (its units are held per call).
   */
  maxX402InFlightPerPayer?: number;
  /**
   * Served calls one payer may leave unpaid per UTC day (it hung up before the answer, or its
   * payment failed to settle after the work) before its calls are refused until 00:00 UTC
   * (`UnpaidWork`; default 5). Red team U1 and U3: otherwise a payer gets the work for free, call
   * after call.
   */
  unpaidPerPayerDaily?: number;
  /**
   * Billed errors of one payer (`InnerResult.billed`: a provider time-out or 5xx), less its charged
   * calls, before its calls are refused for `billedErrorCoolDownMs` (default 10; `BilledErrors`).
   * Not charged, so otherwise a request shaped to fail after the provider's work would be free
   * work, call after call.
   */
  billedErrorsPerPayerDaily?: number;
  /** How long a payer at its billed errors' allowance is refused before one more try (default 5 minutes). */
  billedErrorCoolDownMs?: number;
  /**
   * Charged sealed answers kept for a retry with the same sealed bytes (`AnswerCache`: default 5
   * minutes, 64 MiB in all, each served again twice at most); `false`: none kept (a retry of the
   * same bytes gets 400, as before).
   */
  answerCache?: { ttlMs?: number; maxBytes?: number; maxReplays?: number } | false;
  /** Time limit of a sealed call (ms); default 120 s. */
  requestTimeoutMs?: number;
  /**
   * The largest sealed body this machine reads (bytes, envelope included), read as a stream:
   * `MAX_SEALED_BYTES` (1 MB) by default; a skill whose manifest takes large files declares more
   * (`MAX_SEALED_BYTES_CEILING` at most).
   */
  maxSealedBytes?: number;
  /**
   * Sealed requests held at once (read, opened, served), beyond which the next gets an outer 503
   * before its body is read: bounds the memory a machine with a large `maxSealedBytes` spends on
   * calls nobody paid yet. Default: no bound (1 MB bodies).
   */
  maxConcurrentSealed?: number;
  /**
   * The least pace of a sealed body being read (`DEFAULT_SEALED_BODY_PACE`: 10 s of grace, then
   * 256 KiB/s): a slower sender gets 408 and frees its `maxConcurrentSealed` slot, so a few
   * connections that trickle bytes cannot hold every slot of the machine.
   */
  sealedBodyPace?: BodyPace;
  /** Poll periods (ms). */
  pollMs?: { funding?: number; admission?: number; retry?: number };
  /** Run the ERC-8004 steps (P0 identity, P1 verdict); default true when `publicUrl` is set. */
  registerIdentity?: boolean;
  /** The operator to name on `EnclaveRegistry` (`setOperator`) once admitted; none: nobody but the platform and the key may revoke it. */
  operator?: string | null;
  /** Least time between two new quotes asked by `POST /attestation/renew` (ms); default 60 s. */
  renewProofMinIntervalMs?: number;
  /**
   * The token the machine associates with its own account at boot (B14): Circle USDC
   * (`HEDERA_TESTNET_EXTERNAL.usdc.tokenId`, read at boot) by default, none by default for the
   * role `fleet-host` (it receives no x402 payment); `null`: none.
   */
  associateToken?: string | null;
};

export type MachineDeps = {
  keys: MachineKeys;
  attester: TeeAttester;
  hedera: HederaOps;
  admission: AdmissionReader;
  erc8004: Erc8004Ops | null;
  /** `operatorOf` / `setOperator` on `EnclaveRegistry`, signed by the machine key (null: not named). */
  registry?: RegistryOperatorOps | null;
  payments: PaymentGate;
  payers: PayerDirectory;
  log: Logger;
  now?: () => number;
};

export type MachineState = {
  account: string | null;
  ledgerTopic: string | null;
  erc8004AgentId: bigint | null;
  validationRequestHash: Hex | null;
  fundingRecorded: boolean;
  /** The operator named on `EnclaveRegistry` by this machine (null until done). */
  operatorNamed: string | null;
  /** B14: the token associated with the machine's account at boot, once done (or found done); null otherwise. */
  tokenAssociated: string | null;
};

/** Attempts of the boot's token association before the machine gives up (the facilitator's automatic association still works). */
export const ASSOCIATE_ATTEMPTS = 5;
/**
 * The default time limit of a sealed call's work (`MachineConfig.requestTimeoutMs`, ms). Our own machines that buy from another machine (the
 * skill gate's plan, the data seller's summary) wait longer than this, so an honest buyer never
 * hangs up first and is never counted as leaving work unpaid (red team review of U1).
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

/** The default least pace of a sealed body: 10 s of grace, then 256 KiB/s (a 45 MB body in ≈ 3 min at most). */
export const DEFAULT_SEALED_BODY_PACE: BodyPace = { graceMs: 10_000, minBytesPerSecond: 256 * 1024 };

/**
 * Kept between the end of a call's work and the end of its payment's validity window: the
 * facilitator's `/settle` must submit the payer's transfer and see it reach consensus before
 * Hedera refuses it as expired. A call whose work would end later is stopped at that point and
 * answered `504` without any charge: once the window is over, nothing could be settled anyway.
 */
export const SETTLEMENT_MARGIN_MS = 15_000;

/**
 * How long a route still has, once its call's deadline has passed and its signal aborted, to answer
 * for itself (an error it was billed for: the gateway's `billed` flag). After it the kit answers
 * `504` and drops whatever the route answers later; an answer under 400 after the deadline is never
 * charged in any case.
 */
export const ROUTE_ABORT_GRACE_MS = 2_000;

/**
 * The shortest validity window of a payer's x402 transfer, counted from its signature:
 * `@x402/hedera` 2.33.0 signs with the Hedera SDK's defaults, valid 120 s from a valid start the
 * SDK backdates by 3 to 8 s (checked against the SDK in `test/hardpay.test.ts`).
 */
export const X402_MIN_PAYMENT_WINDOW_MS = 112_000;

/**
 * The longest a Hedera transaction stays valid (its valid duration, 180 s at most), plus 5 s of
 * clock difference. A payment still valid further from now than this starts in the future: no
 * Hedera node accepts it now, and its window is not one the work may use (red team 2, goal 6, G3).
 */
export const X402_MAX_PAYMENT_WINDOW_MS = 185_000;

/**
 * What a machine paid per call in x402 leaves, inside that window, for the paid request itself to
 * reach it (the client signs, then sends its body again) before the request limit starts counting.
 * A small AI call or a plan purchase sends far less than a second's worth.
 */
export const X402_PAID_UPLOAD_MS = 7_000;

/**
 * The longest request limit of a machine paid per call in x402 such that an honest payer's call,
 * answered just at that limit, still settles inside its payment's window (no honest buyer is ever
 * counted as leaving work unpaid because its own payment expired): the window, less the settlement
 * margin and the paid request's upload. 90 s.
 */
export const X402_PAID_CALL_LIMIT_MS = X402_MIN_PAYMENT_WINDOW_MS - SETTLEMENT_MARGIN_MS - X402_PAID_UPLOAD_MS;

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** A sealed answer and its outer headers, handed to a retry of the same bytes. */
type SealedAnswer = CachedAnswer;

/** One of the machine's sealed slots, held by a call: a waiting retry gives it back, then takes one again. */
type SealedSlot = { release(): void; retake(): boolean };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

export class Machine {
  readonly config: MachineConfig;
  readonly keys: MachineKeys;
  #proof: MachineProof;
  #lastRenewAt = 0;
  readonly ledger: Ledger;
  readonly admission: AdmissionWatch;
  readonly app: Hono;
  readonly state: MachineState = { account: null, ledgerTopic: null, erc8004AgentId: null, validationRequestHash: null, fundingRecorded: false, operatorNamed: null, tokenAssociated: null };
  #associating = false;
  readonly #deps: MachineDeps;
  readonly #routes = new Map<string, SealedRoute>();
  readonly #inFlight = new Map<string, number>();
  /** Verified x402 payments being served, per payer (until settled or released). */
  readonly #x402InFlight = new Map<string, number>();
  readonly #unpaid: UnpaidWork;
  readonly #billedErrors: BilledErrors;
  readonly #replays: ReplayGuard;
  /** Charged sealed answers, for a retry of the same bytes (null: none kept). */
  readonly #answers: AnswerCache | null;
  /**
   * Sealed messages being served now, by `sealedMessageKey`: one retry of the same bytes waits for
   * the call's charged sealed answer (null: the call ended without one: uncharged, or no answer).
   */
  readonly #answering = new Map<string, Promise<SealedAnswer | null>>();
  /** Keys with a retry waiting now (one at most per key: later copies are refused at once). */
  readonly #waiting = new Set<string>();
  readonly #now: () => number;
  readonly #maxSealedBytes: number;
  #sealedHeld = 0;
  #stopped = false;

  private constructor(config: MachineConfig, deps: MachineDeps, proof: MachineProof) {
    this.config = config;
    this.#maxSealedBytes = config.maxSealedBytes === undefined ? MAX_SEALED_BYTES : checkSealedLimit(config.maxSealedBytes);
    this.keys = deps.keys;
    this.#proof = proof;
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#replays = new ReplayGuard({ now: this.#now });
    this.#unpaid = new UnpaidWork(config.unpaidPerPayerDaily, this.#now);
    this.#billedErrors = new BilledErrors(config.billedErrorsPerPayerDaily ?? DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY, config.billedErrorCoolDownMs ?? DEFAULT_BILLED_ERROR_COOL_DOWN_MS, this.#now);
    this.#answers = config.answerCache === false ? null : new AnswerCache({ ...(config.answerCache ?? {}), now: this.#now });
    deps.log.addSecret(Buffer.from(deps.keys.privateKeyBytesForHederaSdk()).toString("hex"));
    this.ledger = new Ledger({
      hedera: deps.hedera,
      target: () => (this.state.account && this.state.ledgerTopic ? { accountId: this.state.account, topicId: this.state.ledgerTopic } : null),
      log: deps.log,
      retryMs: config.pollMs?.retry ?? 5_000,
    });
    this.admission = new AdmissionWatch({
      reader: deps.admission,
      address: deps.keys.address,
      role: config.role,
      pollMs: config.pollMs?.admission ?? 60_000,
      now: this.#now,
      log: deps.log,
    });
    this.admission.onAdmitted(() => void this.#answerAgain());
    this.app = this.#buildApp();
  }

  /** The proof served now (REPORTDATA bound to the keys and role, the quote). */
  get proof(): MachineProof {
    return this.#proof;
  }

  /**
   * Asks the TEE for a new quote over the same REPORTDATA (a quote admits once: a renewal needs a
   * new one). Same keys, same role; the new quote is checked like the first before it is served.
   */
  async renewProof(): Promise<MachineProof> {
    const proof = await proveMachine(this.keys, this.config.role, this.#deps.attester);
    if (keccak256(proof.evidence.quote) === keccak256(this.#proof.evidence.quote)) throw new ProofError("the TEE gave the same quote again");
    this.#proof = proof;
    this.#deps.log.info("machine.proof.renewed", { role: this.config.role });
    return proof;
  }

  /** Steps 1 and 2: the proof is asked and checked before anything is served. */
  static async create(config: MachineConfig, deps: MachineDeps): Promise<Machine> {
    if (config.maxSealedBytes !== undefined) checkSealedLimit(config.maxSealedBytes);
    const pace = config.sealedBodyPace;
    const x402InFlight = config.maxX402InFlightPerPayer;
    if (x402InFlight !== undefined && !(Number.isSafeInteger(x402InFlight) && x402InFlight >= 1)) throw new RangeError("maxX402InFlightPerPayer must be an integer of at least 1");
    new UnpaidWork(config.unpaidPerPayerDaily); // checks the settings before any proof is asked
    new BilledErrors(config.billedErrorsPerPayerDaily ?? DEFAULT_BILLED_ERRORS_PER_PAYER_DAILY, config.billedErrorCoolDownMs ?? DEFAULT_BILLED_ERROR_COOL_DOWN_MS);
    if (config.answerCache !== undefined && config.answerCache !== false) new AnswerCache(config.answerCache);
    if (pace !== undefined && !(Number.isFinite(pace.graceMs) && pace.graceMs >= 0 && Number.isFinite(pace.minBytesPerSecond) && pace.minBytesPerSecond > 0)) throw new RangeError("sealedBodyPace needs graceMs >= 0 and minBytesPerSecond > 0");
    const proof = await proveMachine(deps.keys, config.role, deps.attester);
    deps.log.info("machine.proved", { role: config.role, address: deps.keys.address, composeHash: proof.info.composeHash, dstack: proof.info.dstackVersion });
    return new Machine(config, deps, proof);
  }

  /** Adds a sealed route (`/v1/chat/completions`, `/run`…). */
  sealedRoute(path: string, route: SealedRoute): this {
    this.#routes.set(path, route);
    return this;
  }

  get admitted(): boolean {
    return this.admission.admitted;
  }

  /** The `payTo` of this machine: its own account, once funded. */
  get payTo(): string | null {
    return this.state.account;
  }

  /** Steps 3 to 6, in the background; resolves when they are all done (or the machine stops). */
  async start(): Promise<void> {
    const { hedera, log } = this.#deps;
    const retry = this.config.pollMs?.retry ?? 5_000;
    const fundingPoll = this.config.pollMs?.funding ?? 10_000;
    // 3. the operator's 25 HBAR create the hollow account
    while (!this.#stopped && this.state.account === null) {
      try {
        const account = await hedera.findAccount(this.keys.address);
        if (account) {
          this.state.account = account.accountId;
          log.info("machine.funded", { account: account.accountId, tinybars: Number(account.balanceTinybars) });
          break;
        }
      } catch {
        log.warn("machine.funding.read.failed");
      }
      await sleep(fundingPoll);
    }
    // 4. first transaction: our ledger topic, which completes the account
    while (!this.#stopped && this.state.ledgerTopic === null && this.state.account !== null) {
      try {
        const topic = await hedera.createTopic(this.state.account, `${BRAND.name}:ledger:${this.config.role}:${this.keys.address}`);
        this.state.ledgerTopic = topic.topicId;
        log.info("machine.ledger.created", { topic: topic.topicId, tx: topic.txId });
      } catch {
        log.warn("machine.ledger.create.failed");
        await sleep(retry);
      }
    }
    for (let attempt = 0; !this.#stopped && !this.state.fundingRecorded && this.state.account !== null && attempt < 10; attempt++) {
      try {
        const funding = await hedera.findFunding(this.state.account);
        if (funding) {
          this.ledger.recordFunding(funding);
          this.state.fundingRecorded = true;
          break;
        }
      } catch {
        log.warn("machine.funding.tx.read.failed");
      }
      await sleep(retry);
    }
    this.ledger.kick();
    // 4 bis. Circle USDC on its own account, paid by itself (B14)
    await this.#associateToken(retry);
    // 5. the admission
    this.admission.start();
    await this.admission.untilAdmitted();
    if (this.#stopped) return;
    // 6. the operator, named by the key itself
    await this.#nameOperator(retry);
    // 7. the ERC-8004 identity (P0), then the verdict (P1)
    await this.#registerIdentity(retry);
  }

  /**
   * B14: associates the configured token (Circle USDC) with the machine's own account, once: the
   * mirror node is read first (already associated: nothing sent), then one `TokenAssociateTransaction`
   * signed and paid by the machine (≈ 0.42 HBAR at testnet prices, ESTIMATED: the USD 0.05 fee of an
   * association) from its 25 HBAR. A few attempts at most; giving up leaves the facilitator's
   * automatic association (it works, the facilitator pays it). Never runs twice at once.
   */
  async #associateToken(retry: number): Promise<void> {
    const { hedera, log } = this.#deps;
    const configured = this.config.associateToken;
    // by default only a machine paid in x402 associates: the fleet host sells nothing (its agents pay from their own accounts)
    const tokenId = configured === undefined ? (this.config.role === "fleet-host" ? null : HEDERA_TESTNET_EXTERNAL.usdc.tokenId) : configured;
    const account = this.state.account;
    if (tokenId === null || account === null || this.state.tokenAssociated !== null || this.#associating) return;
    if (!hedera.associateToken) return;
    this.#associating = true;
    try {
      for (let attempt = 0; !this.#stopped && attempt < ASSOCIATE_ATTEMPTS; attempt++) {
        try {
          if (hedera.isAssociated && (await hedera.isAssociated(account, tokenId))) {
            this.state.tokenAssociated = tokenId;
            log.info("machine.token.associated", { token: tokenId, already: true });
            return;
          }
          const done = await hedera.associateToken(account, tokenId);
          this.state.tokenAssociated = tokenId;
          log.info("machine.token.associated", { token: tokenId, tx: done.txId, already: done.already });
          return;
        } catch {
          log.warn("machine.token.associate.failed", { attempt: attempt + 1 });
          await sleep(retry);
        }
      }
    } finally {
      this.#associating = false;
    }
  }

  async #nameOperator(retry: number): Promise<void> {
    const { registry, log } = this.#deps;
    const operator = this.config.operator?.toLowerCase() ?? null;
    if (!registry || operator === null) return;
    for (let attempt = 0; !this.#stopped && attempt < 10; attempt++) {
      try {
        if ((await registry.operatorOf(this.keys.address)) !== operator) await registry.setOperator(operator);
        this.state.operatorNamed = operator;
        log.info("machine.operator.named", { operator });
        return;
      } catch {
        log.warn("machine.operator.failed");
        await sleep(retry);
      }
    }
  }

  /** A new admission after a lapse: the ERC-8004 verdict (withdrawn meanwhile, maybe) is answered again. */
  async #answerAgain(): Promise<void> {
    const { erc8004, log } = this.#deps;
    const requestHash = this.state.validationRequestHash;
    const registry = this.config.enclaveRegistry;
    if (!erc8004 || !registry || requestHash === null || this.#stopped) return;
    try {
      await erc8004.answerValidation({ enclaveRegistry: registry, requestHash, role: this.config.role });
      log.info("machine.erc8004.verdict", { requestHash, again: true });
    } catch {
      log.warn("machine.erc8004.verdict.failed");
    }
  }

  async #registerIdentity(retry: number): Promise<void> {
    const { erc8004, log } = this.#deps;
    const publicUrl = this.config.publicUrl;
    if (!erc8004 || !publicUrl || this.config.registerIdentity === false) return;
    while (!this.#stopped && this.state.erc8004AgentId === null) {
      try {
        const { agentId } = await erc8004.register(`${publicUrl.replace(/\/+$/, "")}/.well-known/agent-registration.json`);
        this.state.erc8004AgentId = agentId;
        const wallet = await erc8004.agentWalletOf(agentId).catch(() => null);
        log.info("machine.erc8004.registered", { agentId: agentId.toString(), walletIsMachine: wallet === this.keys.address });
      } catch {
        log.warn("machine.erc8004.register.failed");
        await sleep(retry);
      }
    }
    const registry = this.config.enclaveRegistry;
    if (!registry || this.state.erc8004AgentId === null || this.#stopped) return;
    try {
      const requestHash = validationRequestHash({
        address: this.keys.address,
        role: this.config.role,
        quoteHash: keccak256(this.proof.evidence.quote),
        requestedAt: Math.floor(this.#now() / 1000),
      });
      await erc8004.requestValidation({ validator: registry, agentId: this.state.erc8004AgentId, requestURI: `${publicUrl.replace(/\/+$/, "")}/attestation`, requestHash });
      this.state.validationRequestHash = requestHash;
      await erc8004.answerValidation({ enclaveRegistry: registry, requestHash, role: this.config.role });
      log.info("machine.erc8004.verdict", { requestHash });
    } catch {
      log.warn("machine.erc8004.verdict.failed");
    }
  }

  stop(): void {
    this.#stopped = true;
    this.admission.stop();
  }

  /** The `/attestation` document. */
  attestation() {
    return attestationDocument(
      this.keys,
      this.proof,
      { erc8004AgentId: this.state.erc8004AgentId, ledgerTopic: this.state.ledgerTopic, account: this.state.account },
      this.config.imageVersion,
    );
  }

  /** The ERC-8004 registration file. */
  registration() {
    return registrationFile({ ...this.config.identity, agentId: this.state.erc8004AgentId });
  }

  #buildApp(): Hono {
    const app = new Hono();
    app.get("/health", (c) =>
      c.json({
        ok: true,
        role: this.config.role,
        admitted: this.admitted,
        funded: this.state.account !== null,
        ledger: this.state.ledgerTopic !== null,
        tokenAssociated: this.state.tokenAssociated,
        ledgerPending: this.ledger.pending,
      }),
    );
    app.get("/attestation", (c) => c.json(this.attestation()));
    app.post("/attestation/renew", async (c) => {
      const minInterval = this.config.renewProofMinIntervalMs ?? 60_000;
      const wait = this.#lastRenewAt + minInterval - this.#now();
      if (wait > 0) return json(429, { error: "a new quote was asked less than a minute ago" }, { "retry-after": String(Math.ceil(wait / 1000)) });
      this.#lastRenewAt = this.#now();
      try {
        await this.renewProof();
      } catch {
        this.#deps.log.warn("machine.proof.renew.failed");
        return json(503, { error: "the TEE gave no new quote; try again later" });
      }
      return c.json(this.attestation());
    });
    app.get("/.well-known/agent-registration.json", (c) => c.json(this.registration()));
    app.post(SEALED_PATH, (c) => this.#sealed(c));
    return app;
  }

  /** The resource URL of a path, for 402 answers. */
  resourceUrl(path: string): string {
    return this.config.publicUrl ? `${this.config.publicUrl.replace(/\/+$/, "")}${path}` : path;
  }

  #acquire(payer: PayerIdentity): boolean {
    const limit = this.config.maxInFlightPerPayer ?? 20;
    const current = this.#inFlight.get(payer.evmAddress) ?? 0;
    if (current >= limit) return false;
    this.#inFlight.set(payer.evmAddress, current + 1);
    return true;
  }

  /** Served calls a payer may leave unpaid per UTC day (`MachineConfig.unpaidPerPayerDaily`). */
  get unpaidAllowance(): number {
    return this.#unpaid.limit;
  }

  /** Served calls `payer` left unpaid today. */
  unpaidCount(payer: PayerIdentity): number {
    return this.#unpaid.count(payer.evmAddress);
  }

  /** Billed errors of `payer` counted now (its billed errors less its charged calls, `BilledErrors`). */
  billedErrorCount(payer: PayerIdentity): number {
    return this.#billedErrors.count(payer.evmAddress);
  }

  /** Charged sealed answers kept now for a retry of the same bytes (tests, `/health`). */
  get answersKept(): number {
    return this.#answers?.size ?? 0;
  }

  /**
   * Retries of the same sealed bytes waiting now for a call in flight (one per message at most).
   * Read only: a test waits for it instead of a delay (a retry is waiting, holding no slot).
   */
  get retriesWaiting(): number {
    return this.#waiting.size;
  }

  /** Holds one of the payer's x402 slots until its payment is settled or released; false when they are all taken. */
  #claimX402(payer: PayerIdentity): boolean {
    const limit = this.config.maxX402InFlightPerPayer ?? DEFAULT_X402_IN_FLIGHT_PER_PAYER;
    const key = payer.evmAddress.toLowerCase();
    const current = this.#x402InFlight.get(key) ?? 0;
    if (current >= limit) return false;
    this.#x402InFlight.set(key, current + 1);
    return true;
  }

  #releaseX402(payer: PayerIdentity): void {
    const key = payer.evmAddress.toLowerCase();
    const current = this.#x402InFlight.get(key) ?? 1;
    if (current <= 1) this.#x402InFlight.delete(key);
    else this.#x402InFlight.set(key, current - 1);
  }

  /**
   * Why this payer may not be served now, before any work (null: it may): past its daily
   * allowance of unpaid work, or (an x402 payment) another of its x402 payments is being served.
   * On null with `x402`, one x402 slot is held: the caller releases it after the settlement.
   */
  #refuseBeforeWork(payer: PayerIdentity, x402: boolean): { message: string; retryAfter: string; reason: string } | null {
    if (!this.#unpaid.allowed(payer.evmAddress)) {
      return { message: this.#unpaid.message(), retryAfter: String(secondsUntilUtcMidnight(this.#now())), reason: "unpaid work" };
    }
    if (!this.#billedErrors.allowed(payer.evmAddress)) {
      return {
        message: `this payer's calls ended in ${this.#billedErrors.limit} errors after the machine's work was billed (a provider time-out or failure): try again in a few minutes; nothing was charged`,
        retryAfter: String(this.#billedErrors.retryAfterSeconds(payer.evmAddress)),
        reason: "billed errors",
      };
    }
    if (x402 && !this.#claimX402(payer)) {
      return { message: "one x402 payment of this payer is being served: wait for its answer, or buy a credit pack for calls in parallel; nothing was charged", retryAfter: "5", reason: "x402 in flight" };
    }
    return null;
  }

  #releaseSlot(payer: PayerIdentity): void {
    const current = this.#inFlight.get(payer.evmAddress) ?? 1;
    if (current <= 1) this.#inFlight.delete(payer.evmAddress);
    else this.#inFlight.set(payer.evmAddress, current - 1);
  }

  /** The sealed body limit of this machine (bytes). */
  get maxSealedBytes(): number {
    return this.#maxSealedBytes;
  }

  async #readBody(c: Context): Promise<Uint8Array | Response> {
    // read as a stream under the limit: a chunked body without content-length stops at the limit too;
    // and at a least pace: a sender who trickles bytes is cut off (its slot is freed)
    let body: Uint8Array | null;
    try {
      body = await readBodyLimited(c.req.raw, this.#maxSealedBytes, this.config.sealedBodyPace ?? DEFAULT_SEALED_BODY_PACE);
    } catch (error) {
      if (!(error instanceof BodyTooSlowError)) throw error;
      this.#deps.log.info("sealed.refused", { status: 408, reason: "body too slow", bytes: error.received });
      return json(408, { error: "the request body arrived too slowly" }, { connection: "close" });
    }
    if (body === null) return json(413, { error: `request too large (${this.#maxSealedBytes} bytes at most)` });
    return body;
  }

  /** Takes one of the machine's sealed slots (`maxConcurrentSealed`); false when they are all taken. */
  #takeSealedSlot(): boolean {
    const limit = this.config.maxConcurrentSealed;
    if (limit !== undefined && this.#sealedHeld >= limit) return false;
    this.#sealedHeld++;
    return true;
  }

  #busy(): Response {
    this.#deps.log.info("sealed.refused", { status: 503, reason: "busy" });
    return json(503, { error: "this machine is busy: try again shortly" }, { "retry-after": "5" });
  }

  async #sealed(c: Context): Promise<Response> {
    if (!this.#takeSealedSlot()) return this.#busy();
    // a retry waiting for the same bytes gives its slot back while it waits, then takes one again
    let held = true;
    const slot: SealedSlot = {
      release: () => {
        if (!held) return;
        held = false;
        this.#sealedHeld--;
      },
      retake: () => {
        if (held) return true;
        held = this.#takeSealedSlot();
        return held;
      },
    };
    try {
      return await this.#sealedHeldCall(c, slot);
    } finally {
      slot.release();
    }
  }

  async #sealedHeldCall(c: Context, slot: SealedSlot): Promise<Response> {
    const started = this.#now();
    const { log } = this.#deps;
    const body = await this.#readBody(c);
    if (body instanceof Response) return body;
    let opened: Awaited<ReturnType<typeof openSealedRequest>>;
    try {
      opened = await openSealedRequest(this.keys.hpke, body, { maxBytes: this.#maxSealedBytes });
    } catch (error) {
      if (error instanceof SealedEnvelopeError) {
        log.info("sealed.refused", { status: 400, bytes: body.length });
        return json(400, { error: error.message });
      }
      throw error;
    }
    // The same sealed bytes again, after a charged answer: that answer once more, no new charge
    // (the client lost it while the payment settled; only its sender can open it).
    const key = this.#answers === null ? null : sealedMessageKey(body);
    const kept = this.#replayKept(key);
    if (kept !== null) return kept;
    // A message answered once is never served again (a replay could spend the sender's credit).
    let ticket = this.#replays.reserve(body);
    if (ticket === null) {
      // the same bytes are being served now: one retry waits for that call (bounded by its own
      // limits) and gets its sealed answer; it holds no slot while it waits, and a second copy is
      // refused at once (copies cannot hold the machine's slots: review of 4/12, finding 1)
      const pending = key === null ? undefined : this.#answering.get(key);
      if (pending === undefined || key === null) {
        log.info("sealed.refused", { status: 400, reason: "replay" });
        return json(400, { error: "this sealed request was already served" });
      }
      if (this.#waiting.has(key)) {
        log.info("sealed.refused", { status: 409, reason: "being served" });
        return json(409, { error: "this sealed request is being served: retry shortly" }, { "retry-after": "5" });
      }
      // A waiter that hangs up stops waiting at once: the call it waited for then has no caller
      // again, so it is not settled for an answer nobody receives (red team 2, goal 2, W1).
      const signal = c.req.raw.signal;
      if (signal.aborted) return json(503, { error: "the caller has gone" });
      this.#waiting.add(key);
      slot.release();
      let left = false;
      let leave: () => void = () => {};
      const gone = new Promise<"gone">((resolve) => {
        leave = () => {
          left = true;
          this.#waiting.delete(key);
          resolve("gone");
        };
      });
      signal.addEventListener("abort", leave, { once: true });
      let answer: SealedAnswer | null | "gone";
      try {
        answer = await Promise.race([pending, gone]);
      } finally {
        signal.removeEventListener("abort", leave);
        if (!left) this.#waiting.delete(key);
      }
      if (answer === "gone") {
        log.info("sealed.refused", { status: 503, reason: "the retry has gone" });
        return json(503, { error: "the caller has gone" });
      }
      if (answer !== null) {
        log.info("sealed.replayed", { bytesOut: answer.sealed.length, waited: true });
        return new Response(answer.sealed.slice(), { status: 200, headers: answer.headers });
      }
      const late = this.#replayKept(key);
      if (late !== null) return late;
      // no charged answer: if the first call ended with no sealed answer at all (its caller had
      // gone before a waiter came, a refusal in the clear), these bytes were never answered and
      // are served now; an uncharged sealed answer was an answer (a replay, refused)
      ticket = this.#replays.reserve(body);
      if (ticket === null) {
        log.info("sealed.refused", { status: 400, reason: "replay" });
        return json(400, { error: "this sealed request was already served" });
      }
      if (!slot.retake()) {
        ticket.release();
        return this.#busy();
      }
    }
    let finished: (answer: SealedAnswer | null) => void = () => {};
    if (key !== null) this.#answering.set(key, new Promise<SealedAnswer | null>((resolve) => (finished = resolve)));
    let answered = false;
    let charged: SealedAnswer | null = null;
    try {
      return await this.#serveSealed(c, opened, started, (inner, sealed, headers) => {
        answered = true;
        // only a charged answer is kept, and handed to a waiting retry: an uncharged one cost the
        // caller nothing (the retry is refused as a replay, as before)
        if (inner.receipt === null || key === null) return;
        charged = { sealed, headers };
        if (this.#answers!.put(key, charged) === false) log.warn("sealed.answer.not.kept", { bytes: sealed.length });
      }, () => key !== null && this.#waiting.has(key));
    } finally {
      if (answered) ticket.commit();
      else ticket.release();
      if (key !== null) {
        this.#answering.delete(key);
        finished(charged);
      }
    }
  }

  /** The charged answer kept for exactly these sealed bytes, as a response (null: none). */
  #replayKept(key: string | null): Response | null {
    if (key === null) return null;
    const kept = this.#answers!.get(key);
    if (kept === null) return null;
    this.#deps.log.info("sealed.replayed", { bytesOut: kept.sealed.length });
    return new Response(kept.sealed.slice(), { status: 200, headers: kept.headers });
  }

  async #serveSealed(
    c: Context,
    opened: Awaited<ReturnType<typeof openSealedRequest>>,
    started: number,
    onAnswer: (inner: InnerResponse, sealed: Uint8Array, headers: Record<string, string>) => void,
    waited: () => boolean,
  ): Promise<Response> {
    const { log } = this.#deps;
    const { request } = opened;
    // The call's time limit counts from here (the body is in): the payment's verification, the
    // payer's look-up and the work all fit in it, so the client, whose own wait starts once its
    // body is sent, only has to add the settlement (packages/cli/test/timeoutChain.test.ts).
    const received = this.#now();
    const answer = async (inner: InnerResponse, headers: Record<string, string> = {}): Promise<Response> => {
      const sealed = await opened.seal(inner);
      const outer = { "content-type": "application/octet-stream", ...headers };
      onAnswer(inner, sealed, outer);
      log.info("sealed.served", { path: request.path, status: inner.status, bytesIn: opened.size, bytesOut: sealed.length, ms: this.#now() - started, receipt: inner.receipt !== null });
      return new Response(sealed, { status: 200, headers: outer });
    };
    const route = this.#routes.get(request.path);
    if (!route) return answer({ v: 1, status: 404, headers: {}, body: { error: { message: `no route ${request.path}` } }, receipt: null });

    const paid = route.price !== undefined;
    if (paid && !this.admitted) {
      log.info("sealed.refused", { path: request.path, status: 503, reason: "not admitted" });
      return json(503, { error: "this machine is not admitted on Hedera yet: no paid call is accepted" });
    }
    if (route.available) {
      const availability = await route.available();
      if (!availability.ok) {
        log.info("sealed.refused", { path: request.path, status: 503, reason: availability.reason });
        return json(503, { error: availability.reason });
      }
    }

    // Free route: no payment, no receipt.
    if (!route.price) {
      const result = await this.#run(route, request, null, received);
      return answer({ v: 1, status: result.status, headers: result.headers ?? {}, body: result.body, receipt: null });
    }

    const priced = route.price(request);
    if (!("amount" in priced)) return answer({ v: 1, status: priced.status, headers: priced.headers ?? {}, body: priced.body, receipt: null });
    const price = priced;

    // Payment: a prepaid credit first, otherwise x402 on this outer request.
    let prepaid: PrepaidUse | null = null;
    let verified: VerifiedPayment | null = null;
    let payer: PayerIdentity | null = null;
    const pre = route.prepaid ? await route.prepaid(request, price, { enc: opened.enc }) : null;
    if (pre && "use" in pre) {
      prepaid = pre.use;
      payer = prepaid.payer;
    } else {
      let decision: Awaited<ReturnType<PaymentGate["check"]>>;
      try {
        decision = await this.#deps.payments.check(c.req.raw.headers, price);
      } catch (error) {
        if (error instanceof PaymentUnavailableError) return json(503, { error: error.message });
        log.error("x402.unavailable");
        return json(503, { error: "payments are unavailable right now" });
      }
      if (decision.kind === "required") {
        log.info("sealed.payment.required", { path: request.path, prepaid: pre ? pre.refused : "none" });
        return pre && "refused" in pre ? withPaymentError(decision.response, pre.refused) : decision.response;
      }
      verified = decision.payment;
      const outside = await this.#outsideWindow(verified, price, "sealed.refused", request.path);
      if (outside !== null) return outside;
      payer = await resolvePayer(verified.payer, this.#deps.payers);
      if (payer === null) {
        this.#deps.payments.release(verified);
        return this.#deps.payments.paymentRequired(price, "the payer's account could not be found");
      }
    }

    const refusal = this.#refuseBeforeWork(payer, verified !== null);
    if (refusal !== null) {
      prepaid?.release();
      if (verified) this.#deps.payments.release(verified);
      log.info("sealed.refused", { path: request.path, status: 429, reason: refusal.reason });
      return answer({ v: 1, status: 429, headers: { "retry-after": refusal.retryAfter }, body: { error: { message: refusal.message } }, receipt: null });
    }
    try {
      return await this.#workAndCharge(c, { route, request, opened, answer, price, payer, prepaid, verified, received, waited });
    } finally {
      // the x402 slot is held until the payment is settled or released (red team U2)
      if (verified) this.#releaseX402(payer);
    }
  }

  /** The work of a paid call, then its settlement (x402) or consumption (credit), its receipt and its revenue line. */
  async #workAndCharge(
    c: Context,
    call: {
      route: SealedRoute;
      request: InnerRequest;
      opened: Awaited<ReturnType<typeof openSealedRequest>>;
      answer: (inner: InnerResponse, headers?: Record<string, string>) => Promise<Response>;
      price: Price;
      payer: PayerIdentity;
      prepaid: PrepaidUse | null;
      verified: VerifiedPayment | null;
      /** When the sealed body was received: the call's time limit counts from it. */
      received: number;
      /** True while a retry of the same sealed bytes waits for this call's answer. */
      waited: () => boolean;
    },
  ): Promise<Response> {
    const { log } = this.#deps;
    const { route, request, opened, answer, price, payer, prepaid, verified, received, waited } = call;
    if (!this.#acquire(payer)) {
      prepaid?.release();
      if (verified) this.#deps.payments.release(verified);
      return answer({ v: 1, status: 429, headers: {}, body: { error: { message: "too many requests in flight for this payer" } }, receipt: null });
    }
    let result: RunResult;
    try {
      result = await this.#run(route, request, payer, received, verified?.validUntil ?? null);
    } finally {
      this.#releaseSlot(payer);
    }
    if (result.status >= 400) {
      prepaid?.release();
      if (verified) this.#deps.payments.release(verified);
      // not charged, but the work was billed to the machine: it counts against the payer (remains 2)
      if (result.billed === true) {
        this.#billedErrors.add(payer.evmAddress);
        log.info("sealed.billed.error", { path: request.path, status: result.status });
      }
      // the route answered under 400 after the deadline and the kit dropped it: the route never saw
      // that answer refused, so it hears that the call was not charged (review of hard3, finding 1)
      if (result.droppedLate === true) this.#unsettledHook(route, request, "too-late");
      return answer({ v: 1, status: result.status, headers: result.headers ?? {}, body: result.body, receipt: null });
    }
    // The caller has gone (its client gave up during a long call): nobody would receive the answer,
    // so nothing is settled nor consumed (a payer never pays for an answer it cannot get). Unless
    // the same sealed bytes came back meanwhile (the client's retry after a network error): that
    // retry is the caller, so the call settles and the retry gets the answer, with no hang-up
    // counted (review of 4/12, finding 2).
    // A prepaid payment that says so (`PrepaidUse.chargedWhenCallerGone`, the gateway's packs) is
    // charged all the same: it was paid in advance, so nothing goes unpaid and the payer's unpaid
    // count does not move (5/12, gwvc).
    const gone = c.req.raw.signal.aborted && !waited();
    if (gone && prepaid?.chargedWhenCallerGone === true) log.info("sealed.caller.gone", { path: request.path, charged: "credit" });
    else if (gone) {
      prepaid?.release();
      if (verified) this.#deps.payments.release(verified);
      log.info("sealed.unsettled", { path: request.path, reason: "the caller has gone" });
      this.#unpaid.add(payer.evmAddress);
      this.#unsettledHook(route, request, "caller-gone");
      return json(503, { error: "the caller has gone: nothing was settled" });
    }

    // Settlement (x402) or consumption (credit).
    let payment: string;
    let txId: string | undefined;
    let amount: bigint;
    let outerHeaders: Record<string, string> = {};
    if (verified) {
      const settled = await this.#deps.payments.settle(verified, price, { payerAccount: payer.accountId });
      if (!settled.ok) {
        if (settled.refused) this.#unpaid.add(payer.evmAddress);
        this.#unsettledHook(route, request, "settlement-failed");
        return settled.response;
      }
      const tx = normalizeTransactionId(settled.transaction);
      if (tx === null) {
        log.error("receipt.unrecorded", { reason: "settlement without a Hedera transaction id" });
        return answer({ v: 1, status: result.status, headers: result.headers ?? {}, body: result.body, receipt: null }, settled.headers);
      }
      payment = tx;
      amount = price.amount;
      outerHeaders = settled.headers;
    } else {
      prepaid!.commit();
      payment = prepaid!.payment;
      txId = prepaid!.txId;
      amount = prepaid!.amount;
    }

    this.#billedErrors.charged(payer.evmAddress);
    const receipt = await this.#receipt({ payer, amount, payment, requestHash: opened.requestHash, body: result.body, gpuCheckHash: result.gpuCheckHash });
    this.#ledgerRevenue(receipt, payer, txId);
    if (route.settled) this.#settledHook(route, request, { payer, amount, transaction: verified ? payment : txId!, receipt, via: verified ? "x402" : "credit" });
    return answer({ v: 1, status: result.status, headers: result.headers ?? {}, body: result.body, receipt }, outerHeaders);
  }

  /**
   * Runs a route's work under the call's time limit: `requestTimeoutMs` from the body's receipt
   * (`received`), or less when the x402 payment's validity window ends sooner (`paidUntil`, less
   * `SETTLEMENT_MARGIN_MS`), so the work never ends after the point where the payment can still be
   * settled.
   */
  async #run(route: SealedRoute, request: InnerRequest, payer: PayerIdentity | null, received: number, paidUntil: number | null = null): Promise<RunResult> {
    const controller = new AbortController();
    const byLimit = received + (this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    const byWindow = paidUntil === null ? Number.POSITIVE_INFINITY : paidUntil - SETTLEMENT_MARGIN_MS;
    const byPayment = byWindow < byLimit;
    const deadline = Math.min(byLimit, byWindow);
    const timeLeftMs = () => Math.max(0, deadline - this.#now());
    const timedOut = (): InnerResult =>
      byPayment
        ? { status: 504, body: { error: { message: "the call could not finish before its payment expired on Hedera: nothing was charged" } } }
        : { status: 504, body: { error: { message: "the request took too long" } } };
    // The route is raced against the deadline (security review 2, goal 6, "What remains"): at the
    // deadline its signal aborts, and the route has `ROUTE_ABORT_GRACE_MS` to answer for itself (the
    // gateway's cut upstream call answers `504` with `billed`, first round HP3); a route that ignores
    // its signal gets the kit's `504` then, and its late result is dropped. An answer under 400 that
    // comes after the deadline is never charged either: no settlement, no receipt, no revenue line.
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const cut = new Promise<"cut">((resolve) => {
      controller.signal.addEventListener("abort", () => (graceTimer = setTimeout(() => resolve("cut"), ROUTE_ABORT_GRACE_MS)), { once: true });
    });
    const timer = setTimeout(() => controller.abort(), timeLeftMs());
    const work = Promise.resolve().then(() => route.handle(request, { payer, signal: controller.signal, timeLeftMs }));
    try {
      const outcome = await Promise.race([work.then((result) => ({ result }), (error: unknown) => ({ error })), cut]);
      if (outcome === "cut") {
        work.catch(() => {});
        this.#deps.log.warn("route.late", { path: request.path, byPayment, dropped: true });
        return timedOut();
      }
      if ("error" in outcome) {
        this.#deps.log.warn("route.failed", { path: request.path, timeout: controller.signal.aborted, byPayment: controller.signal.aborted && byPayment });
        if (!controller.signal.aborted) return { status: 500, body: { error: { message: "the machine could not serve this request" } } };
        return timedOut();
      }
      if (controller.signal.aborted && outcome.result.status < 400) {
        // answered after the deadline, as if it had not been cut: dropped, never charged. The work
        // was done (the gateway's provider was paid), so it is a billed error, as a cut upstream call
        // (remains 2), and the route hears the call was not charged (`droppedLate`)
        this.#deps.log.warn("route.late", { path: request.path, byPayment, dropped: true });
        return { ...timedOut(), billed: true, droppedLate: true };
      }
      return outcome.result;
    } finally {
      clearTimeout(timer);
      clearTimeout(graceTimer);
    }
  }

  async #receipt(input: { payer: PayerIdentity; amount: bigint; payment: string; requestHash: Hex; body: unknown; gpuCheckHash?: Hex | undefined }): Promise<SignedReceipt> {
    return signMachineReceipt(
      this.keys,
      {
        role: this.config.role,
        ...(this.config.skillVersion === undefined ? {} : { skillVersion: this.config.skillVersion }),
        payer: input.payer.evmAddress,
        amount: input.amount,
        payment: input.payment,
        requestHash: input.requestHash,
        responseHash: responseHashOf(input.body),
        ...(input.gpuCheckHash === undefined ? {} : { gpuCheckHash: input.gpuCheckHash }),
      },
      this.#now,
    );
  }

  /** The route's hook for a call that ran but was not charged: once, never fatal. */
  #unsettledHook(route: SealedRoute, request: InnerRequest, reason: UnsettledReason): void {
    if (!route.unsettled) return;
    try {
      route.unsettled(request, reason);
    } catch {
      this.#deps.log.error("route.unsettled.failed", { path: request.path });
    }
  }

  /** The route's post-settlement hook: once per settled payment, never awaited, never fatal. */
  #settledHook(route: SealedRoute, request: InnerRequest, event: SettledPayment): void {
    const failed = () => this.#deps.log.error("route.settled.failed", { path: request.path });
    try {
      const pending = route.settled!(request, event);
      if (pending instanceof Promise) pending.catch(failed);
    } catch {
      failed();
    }
  }

  /** One revenue line per receipt (I9): its hash only, never its content. */
  #ledgerRevenue(receipt: SignedReceipt, payer: PayerIdentity, txId: string | undefined): void {
    try {
      this.ledger.append(ledgerLineFromReceipt(receipt, { kind: "revenue", counterparty: payer.accountId, ...(txId === undefined ? {} : { txId }) }));
    } catch {
      this.#deps.log.error("ledger.line.invalid");
    }
  }

  /**
   * A verified payment whose validity window does not fit this call is given back and answered 402 (with the
   * x402 requirements in the clear: the client signs a new payment and retries); null when it fits.
   * - a valid start in the future (the payer picks it): the window would look longer than any Hedera
   *   transfer's, giving the work the whole request limit for a transfer Hedera then refuses;
   * - a payment that expires before the call could be settled (`SETTLEMENT_MARGIN_MS`).
   */
  async #outsideWindow(verified: VerifiedPayment, price: Price, event: string, path: string | null): Promise<Response | null> {
    if (verified.validUntil === null) return null;
    const where = path === null ? {} : { path };
    if (verified.validUntil - this.#now() > X402_MAX_PAYMENT_WINDOW_MS) {
      this.#deps.payments.release(verified);
      this.#deps.log.info(event, { ...where, status: 402, reason: "payment starts later" });
      return this.#deps.payments.paymentRequired(price, "this payment's valid start is in the future (or it lasts longer than Hedera allows): sign a new one");
    }
    if (verified.validUntil - SETTLEMENT_MARGIN_MS <= this.#now()) {
      this.#deps.payments.release(verified);
      this.#deps.log.info(event, { ...where, status: 402, reason: "payment expires" });
      return this.#deps.payments.paymentRequired(price, "this payment expires before the call could be settled: sign a new one");
    }
    return null;
  }

  /**
   * A paid route in the clear (the gateway's `POST /v1/credits`): x402 on the request itself,
   * `run` before the settlement (it may refuse without charging), `finish` after it. A caller gone
   * before the settlement is not charged.
   */
  async paidClear<T>(
    c: Context,
    price: Price,
    work: {
      available?: () => Promise<{ ok: true } | { ok: false; reason: string }>;
      run(payer: PayerIdentity): Promise<{ ok: true; value: T } | { ok: false; response: Response }>;
      finish(value: T, paid: { payer: PayerIdentity; txId: string }): Promise<Response>;
    },
  ): Promise<Response> {
    const { log } = this.#deps;
    if (!this.admitted) return json(503, { error: "this machine is not admitted on Hedera yet: no paid call is accepted" });
    if (work.available) {
      const availability = await work.available();
      if (!availability.ok) return json(503, { error: availability.reason });
    }
    let decision: Awaited<ReturnType<PaymentGate["check"]>>;
    try {
      decision = await this.#deps.payments.check(c.req.raw.headers, price);
    } catch (error) {
      if (error instanceof PaymentUnavailableError) return json(503, { error: error.message });
      return json(503, { error: "payments are unavailable right now" });
    }
    if (decision.kind === "required") return decision.response;
    // the same window as a sealed call: an expired payment (a settled one presented again, among others) is
    // refused before any work, and never reaches the settlement (review of the chaos lane, finding 1)
    const outside = await this.#outsideWindow(decision.payment, price, "paid.refused", null);
    if (outside !== null) return outside;
    const payer = await resolvePayer(decision.payment.payer, this.#deps.payers);
    if (payer === null) {
      this.#deps.payments.release(decision.payment);
      return json(402, { error: "the payer's account could not be found" });
    }
    const refusal = this.#refuseBeforeWork(payer, true);
    if (refusal !== null) {
      this.#deps.payments.release(decision.payment);
      log.info("paid.refused", { status: 429, reason: refusal.reason });
      return json(429, { error: refusal.message }, { "retry-after": refusal.retryAfter });
    }
    try {
      return await this.#paidClearWork(price, work, decision.payment, payer, c.req.raw.signal);
    } finally {
      this.#releaseX402(payer);
    }
  }

  async #paidClearWork<T>(
    price: Price,
    work: {
      run(payer: PayerIdentity): Promise<{ ok: true; value: T } | { ok: false; response: Response }>;
      finish(value: T, paid: { payer: PayerIdentity; txId: string }): Promise<Response>;
    },
    payment: VerifiedPayment,
    payer: PayerIdentity,
    caller: AbortSignal,
  ): Promise<Response> {
    const { log } = this.#deps;
    const ran = await work.run(payer).catch(() => null);
    if (ran === null || !ran.ok) {
      this.#deps.payments.release(payment);
      return ran?.response ?? json(500, { error: "the machine could not serve this request" });
    }
    // The caller has gone (during the verification or the work): nobody would receive what it
    // paid for (a credit token, a pack, a snapshot), so nothing is settled, as for a sealed call
    // (red team 2, goal 1, C2: a skill credit's purchase was settled and its token went nowhere).
    if (caller.aborted) {
      this.#deps.payments.release(payment);
      this.#unpaid.add(payer.evmAddress);
      log.info("paid.unsettled", { reason: "the caller has gone" });
      return json(503, { error: "the caller has gone: nothing was settled" });
    }
    const settled = await this.#deps.payments.settle(payment, price, { payerAccount: payer.accountId });
    if (!settled.ok) {
      // the work was done and the payer's transfer did not go through (red team U3)
      if (settled.refused) this.#unpaid.add(payer.evmAddress);
      return settled.response;
    }
    const txId = normalizeTransactionId(settled.transaction);
    if (txId === null) {
      log.error("receipt.unrecorded", { reason: "settlement without a Hedera transaction id" });
      return json(502, { error: "the payment settled without a readable transaction id" }, settled.headers);
    }
    const response = await work.finish(ran.value, { payer, txId });
    for (const [k, v] of Object.entries(settled.headers)) response.headers.set(k, v);
    log.info("paid.served", { status: response.status });
    return response;
  }
}

function withPaymentError(response: Response, message: string): Response {
  const headers = new Headers(response.headers);
  headers.set("x-credit-refused", message.replace(/[^\x20-\x7e]/g, "").slice(0, 120));
  return new Response(response.body, { status: response.status, headers });
}
