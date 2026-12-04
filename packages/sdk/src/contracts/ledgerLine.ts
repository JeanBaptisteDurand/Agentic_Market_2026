/**
 * One line of the `ledger-<agent>` HCS topic of a sealed agent: a revenue or a cost
 * (ARCHITECTURE § 5.5, spec S2 § 1, spec S5 § 5), or a change of one of its paid services (a new
 * price, a stop, a resume: no money moves). Only the receipt's hash goes on HCS (I9); there is no
 * `receipts` topic.
 *
 * Authorship: the topic's submit key is the agent key born in the enclave, so only the
 * agent can write a line; the line itself carries no second signature.
 */
import { z } from "zod";
import { isBaseUnits } from "../amounts.ts";
import { isDashTransactionId } from "../ids.ts";
import { BaseUnitsSchema, Bytes32Schema, EntityIdSchema, TransactionIdSchema, UnixSecondsSchema } from "./primitives.ts";

/**
 * - `revenue`: a payment received (the payer is the counterparty);
 * - `usdc-cost`: USDC paid on Hedera (an x402 purchase, a share of the split); since 4/12 it may
 *   carry a fixed `reason` code and the amount it `kept` (below, backward compatible);
 * - `hbar-fee`: HBAR network fees;
 * - `offchain-cost`: a cost paid outside Hedera (the VM, the model), declared and marked as such;
 * - `service-change` (added 4/12, backward compatible): a paid service changed its price, stopped
 *   or resumed selling. **No money moves**: `amount` is the service's price after the change,
 *   never a sum to add to revenue or costs.
 */
export const LEDGER_LINE_KINDS = ["revenue", "usdc-cost", "hbar-fee", "offchain-cost", "service-change"] as const;
export const LedgerLineKindSchema = z.enum(LEDGER_LINE_KINDS);
export type LedgerLineKind = z.infer<typeof LedgerLineKindSchema>;

/**
 * Units of `amount`:
 * - `USDC`: Circle USDC `0.0.429274`, 6 decimals;
 * - `HBAR`: tinybars (8 decimals);
 * - `USD`: a declared off-chain cost in micro-dollars (6 decimals).
 */
export const LEDGER_ASSETS = ["USDC", "HBAR", "USD"] as const;
export const LedgerAssetSchema = z.enum(LEDGER_ASSETS);
export type LedgerAsset = z.infer<typeof LedgerAssetSchema>;

/** The kinds that move money (every kind but `service-change`): what a sum of revenue or costs reads. */
export const LEDGER_MONEY_KINDS = ["revenue", "usdc-cost", "hbar-fee", "offchain-cost"] as const satisfies readonly LedgerLineKind[];

/** What happened to a paid service, on a `service-change` line. */
export const SERVICE_CHANGE_EVENTS = ["price-raised", "price-lowered", "stopped", "resumed"] as const;
export const ServiceChangeEventSchema = z.enum(SERVICE_CHANGE_EVENTS);
export type ServiceChangeEvent = z.infer<typeof ServiceChangeEventSchema>;

/**
 * Why, as a short code (no prose on HCS). The data seller's codes:
 * - `balance-under-floor`: its USDC balance is under one AI summary (price raised);
 * - `balance-under-stop`: at its highest price, its balance is under its stop level (stopped);
 * - `balance-at-floor`: its balance is back at the floor (price lowered, or resumed);
 * - `operator`: set by its operator (a new image, a new setting).
 */
export const ServiceChangeReasonSchema = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/, "expected a short lowercase reason code");

/**
 * Why a `usdc-cost` line paid out less than it could, as a fixed code (added 4/12, backward
 * compatible). A closed list, never free text:
 * - `plan-reserve`: a skill machine could not buy its AI plan (it held less USDC than one plan),
 *   so it kept that plan's price out of this call's split, to buy the next one. The line's `amount`
 *   is what was paid out; `kept` is what the machine kept. `kept` moves nothing: it is never
 *   added to a sum of costs or revenue (show it as text).
 */
export const USDC_COST_REASONS = ["plan-reserve"] as const;
export const UsdcCostReasonSchema = z.enum(USDC_COST_REASONS);
export type UsdcCostReason = z.infer<typeof UsdcCostReasonSchema>;

/** The paid route that changed (`/v1/snapshot`), as a path. */
export const ServicePathSchema = z.string().regex(/^\/[A-Za-z0-9._~/-]{0,63}$/, "expected a route path like /v1/snapshot");

export const LedgerLineSchema = z
  .strictObject({
    kind: LedgerLineKindSchema,
    amount: BaseUnitsSchema,
    asset: LedgerAssetSchema,
    /** The other account: the payer of a revenue, the payee of a USDC cost; null for fees and off-chain costs. */
    counterparty: EntityIdSchema.nullable(),
    /** For an off-chain cost: who was paid (`phala`, `redpill`). */
    vendor: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,31}$/, "expected a short lowercase vendor name")
      .optional(),
    /**
     * The Hedera transaction (dash form); `"offchain"` for an off-chain cost; null for an
     * aggregate of network fees over `period`. For a call served from a credit pack, the
     * transaction that bought the pack.
     */
    txId: z.union([TransactionIdSchema, z.literal("offchain")]).nullable(),
    /** The EIP-712 hash of the receipt behind the line, if any (docs/contracts/receipts.md). */
    receiptHash: Bytes32Schema.nullable(),
    /** When the revenue or cost happened, unix seconds (the receipt's timestamp for a receipt line). */
    at: UnixSecondsSchema,
    /** For an aggregate or a daily off-chain cost: the time span covered, unix seconds. */
    period: z.strictObject({ from: UnixSecondsSchema, to: UnixSecondsSchema }).optional(),
    /** `service-change` only: what happened. */
    event: ServiceChangeEventSchema.optional(),
    /** `service-change` only: the paid route (`/v1/snapshot`). */
    service: ServicePathSchema.optional(),
    /** `service-change` only: the price before the change, base units of `asset`. */
    previousAmount: BaseUnitsSchema.optional(),
    /**
     * Why, as a short code: on a `service-change` line (required, `ServiceChangeReasonSchema`), or on
     * a `usdc-cost` line (optional, one of `USDC_COST_REASONS`).
     */
    reason: ServiceChangeReasonSchema.optional(),
    /** `usdc-cost` with `reason: "plan-reserve"` only: the USDC the machine kept, base units (never summed). */
    kept: BaseUnitsSchema.optional(),
  })
  .superRefine((line, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    const onChainTx = isDashTransactionId(line.txId);
    const changeFields = [line.event, line.service, line.previousAmount, line.reason];
    if (line.kind !== "service-change" && [line.event, line.service, line.previousAmount].some((f) => f !== undefined)) fail("event, service and previousAmount belong to a service-change line");
    if (line.reason !== undefined && line.kind !== "service-change" && line.kind !== "usdc-cost") fail("reason belongs to a service-change or a usdc-cost line");
    if (line.kept !== undefined && line.kind !== "usdc-cost") fail("kept belongs to a usdc-cost line");
    switch (line.kind) {
      case "revenue":
      case "usdc-cost":
        if (line.asset !== "USDC") fail(`a ${line.kind} line is in USDC`);
        if (!onChainTx) fail(`a ${line.kind} line names its Hedera transaction`);
        if (line.counterparty === null) fail(`a ${line.kind} line names its counterparty account`);
        if (line.kind === "usdc-cost") {
          if (line.reason !== undefined && !UsdcCostReasonSchema.safeParse(line.reason).success) fail(`a usdc-cost reason is one of ${USDC_COST_REASONS.join(", ")}`);
          if ((line.reason === "plan-reserve") !== (line.kept !== undefined)) fail('a usdc-cost line says what it kept (kept) with reason "plan-reserve", and only then');
          if (line.kept !== undefined && isBaseUnits(line.kept) && BigInt(line.kept) === 0n) fail("kept is above zero");
        }
        break;
      case "hbar-fee":
        if (line.asset !== "HBAR") fail("an hbar-fee line is in HBAR");
        if (line.txId === "offchain") fail("an hbar-fee line is on chain");
        if (line.txId === null && !line.period) fail("an aggregate hbar-fee line (txId null) needs a period");
        break;
      case "offchain-cost":
        if (line.asset !== "USD") fail("an offchain-cost line is declared in USD");
        if (line.txId !== "offchain") fail('an offchain-cost line has txId "offchain"');
        if (!line.vendor) fail("an offchain-cost line names its vendor");
        break;
      case "service-change":
        if (line.asset !== "USDC") fail("a service-change line gives a USDC price");
        if (line.txId !== null || line.counterparty !== null || line.receiptHash !== null) fail("a service-change line moves no money: txId, counterparty and receiptHash are null");
        if (line.vendor !== undefined || line.period !== undefined) fail("a service-change line has no vendor nor period");
        if (changeFields.some((f) => f === undefined)) fail("a service-change line names its event, service, previousAmount and reason");
        // Compared only when both are base units: zod still runs this check after a failed field,
        // and BigInt("abc") throws (a schema read on network data must never throw).
        if (line.event !== undefined && line.previousAmount !== undefined && isBaseUnits(line.amount) && isBaseUnits(line.previousAmount)) {
          const after = BigInt(line.amount);
          const before = BigInt(line.previousAmount);
          if (line.event === "price-raised" && !(after > before)) fail("a price-raised line has a higher amount than previousAmount");
          if (line.event === "price-lowered" && !(after < before)) fail("a price-lowered line has a lower amount than previousAmount");
          if ((line.event === "stopped" || line.event === "resumed") && after !== before) fail("a stopped or resumed line keeps the price (amount = previousAmount)");
        }
        break;
    }
    if (line.period && line.period.from > line.period.to) fail("period.from is after period.to");
  });
export type LedgerLine = z.infer<typeof LedgerLineSchema>;
