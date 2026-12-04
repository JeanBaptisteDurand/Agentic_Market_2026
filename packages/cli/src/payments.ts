/**
 * Paying a machine in x402 from the init wallet (spec S3 § 2, ARCHITECTURE F2 and F4), with
 * `@x402/fetch` and the `exact` scheme of `@x402/hedera`.
 *
 * Before the wallet signs anything, a hook checks, in this order, and refuses (nothing is
 * signed) on the first failure:
 * 1. Hedera testnet, scheme `exact`, Circle USDC (`0.0.429274`), an amount above zero;
 * 2. the amount the caller expects (a skill's price registered on chain), when given;
 * 3. **I16**: the `payTo` is a key admitted now for the expected role in `EnclaveRegistry`,
 *    and the `agentWallet` of the machine's ERC-8004 identity (`checkPayTo` of the sdk), and
 *    it is the key of the machine the caller verified and sealed to (`payee`): the identity
 *    comes from the machine's own `/attestation`, which nothing authenticates, so the payee
 *    read on chain is what binds the payment to that machine (gap H4 of docs/invariants.md);
 * 4. **I11**: the init wallet's caps (0.20 USDC per call, a pack included; 1 USDC per day),
 *    reserved under a lock shared with the other process.
 *
 * No confirmation dialog here (I15 is for the fleet only): the caps are the limit. The
 * library's own spend controls are turned off: our hook is the one rule, and it is stricter.
 */
import { networkText, networkValue } from "./networkText.ts";
import {
  HEDERA_TESTNET_EXTERNAL,
  checkPayTo,
  formatUsdc,
  isTransactionId,
  toDashTransactionId,
  toLongZeroAddress,
  type PayToReads,
  type SpendGuard,
} from "@am/sdk";
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client, type PaymentRequirements } from "@x402/fetch";
import type { ClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

/** The CAIP-2 network of Hedera testnet in x402. Mainnet is never registered. */
export const X402_NETWORK = "hedera:testnet";

export type PaymentRefusalCode =
  | "wrong-network"
  | "wrong-scheme"
  | "wrong-asset"
  | "invalid-amount"
  | "unexpected-amount"
  | "pay-to-refused"
  | "over-per-call-cap"
  | "over-daily-cap"
  | "payment-failed";

export class PaymentRefusedError extends Error {
  override name = "PaymentRefusedError";
  readonly code: PaymentRefusalCode;
  /** True when the wallet signed nothing. */
  readonly nothingSigned: boolean;
  /**
   * A signed payment that was sent and may have settled (its settlement is unknown): what it was,
   * so the caller can trace the money. Null when nothing was signed or the payment was refused.
   */
  readonly unconfirmed: PaymentRecord | null;
  constructor(code: PaymentRefusalCode, message: string, nothingSigned: boolean, unconfirmed: PaymentRecord | null = null) {
    super(message);
    this.code = code;
    this.nothingSigned = nothingSigned;
    this.unconfirmed = unconfirmed;
  }
}

/** What the caller expects to pay, and to whom. */
export type PaymentExpectation = {
  /** `inference` (the gateway) or `skill:<id>`. */
  role: string;
  /** The ERC-8004 identity the machine claims (its `/attestation`); verified on chain by I16. */
  agentId: string | null;
  /**
   * The verified machine's key (`VerifiedMachine.address`: admitted now on Hedera, the key the
   * request was sealed to). Required: the `payTo` must resolve to exactly this address (I16).
   */
  payee: string;
  /** When set, any other amount is refused (a skill's price registered in `SkillRegistry`, or the gateway's price by size). */
  exactAmount?: bigint;
  /** Where `exactAmount` comes from, for the refusal message; default "registered on Hedera". */
  exactAmountSource?: string;
};

export type PaymentRecord = {
  amount: bigint;
  payTo: string;
  /** The settlement transaction (dash form) when the facilitator returned it. */
  transactionId: string | null;
  day: string;
};

export type PaidResponse = { response: Response; payment: PaymentRecord | null };

const USDC_IDS = new Set<string>([HEDERA_TESTNET_EXTERNAL.usdc.tokenId, toLongZeroAddress(HEDERA_TESTNET_EXTERNAL.usdc.tokenId)]);

export type X402Payer = {
  /**
   * `fetch` that answers a 402 by paying, under I16 and I11, then retries the same request.
   * Throws `PaymentRefusedError` when a check refuses (nothing signed), or when the payment
   * failed. A network error before any 402 is thrown as it is.
   */
  fetchPaying(url: string, init: RequestInit, expectation: PaymentExpectation): Promise<PaidResponse>;
  /**
   * Gives a payment back to the day's count when the machine answered an error without
   * settling it (no settlement header): the kit settles only after a successful run.
   */
  releaseUnsettled(record: PaymentRecord): Promise<boolean>;
};

type CallState = {
  refusal: PaymentRefusedError | null;
  reserved: { day: string; amount: bigint; payTo: string } | null;
  signingFailed: boolean;
};

export function createX402Payer(options: {
  /** The init wallet's signer: the only key that pays here (never the owner wallet). */
  signer: ClientHederaSigner;
  guard: SpendGuard;
  payToReads: PayToReads;
  fetch?: typeof globalThis.fetch;
}): X402Payer {
  const baseFetch = options.fetch ?? globalThis.fetch;

  return {
    async releaseUnsettled(record) {
      if (record.transactionId !== null) return false;
      await options.guard.release(record.day, record.amount);
      return true;
    },
    async fetchPaying(url, init, expectation) {
      const state: CallState = { refusal: null, reserved: null, signingFailed: false };
      const refuse = (code: PaymentRefusalCode, message: string) => {
        state.refusal = new PaymentRefusedError(code, `payment refused, nothing signed: ${message}`, true);
        return { abort: true as const, reason: message };
      };
      const release = async () => {
        const held = state.reserved;
        state.reserved = null;
        if (held !== null) await options.guard.release(held.day, held.amount);
      };

      const client = new x402Client();
      client.setSpendControls(false);
      client.register(X402_NETWORK, new ExactHederaScheme(options.signer));
      client.onBeforePaymentCreation(async ({ selectedRequirements }) => {
        const r: PaymentRequirements = selectedRequirements;
        if (r.network !== X402_NETWORK) return refuse("wrong-network", `network ${networkValue(r.network)} is not Hedera testnet`);
        if (r.scheme !== "exact") return refuse("wrong-scheme", `scheme ${networkValue(r.scheme)} is not exact`);
        if (!USDC_IDS.has(String(r.asset).toLowerCase())) return refuse("wrong-asset", `asset ${networkValue(r.asset)} is not Circle USDC (${HEDERA_TESTNET_EXTERNAL.usdc.tokenId})`);
        if (typeof r.amount !== "string" || !/^[1-9]\d{0,30}$/.test(r.amount)) return refuse("invalid-amount", `amount ${networkValue(r.amount)} is not a positive integer of base units`);
        const amount = BigInt(r.amount);
        if (expectation.exactAmount !== undefined && amount !== expectation.exactAmount) {
          return refuse("unexpected-amount", `the machine asks ${formatUsdc(amount)} USDC, the price ${expectation.exactAmountSource ?? "registered on Hedera"} is ${formatUsdc(expectation.exactAmount)} USDC`);
        }
        // I16, before anything is reserved or signed.
        const payTo = await checkPayTo({ payTo: String(r.payTo), role: expectation.role, agentId: expectation.agentId }, options.payToReads);
        if (!payTo.ok) return refuse("pay-to-refused", payTo.message.replace(/^payment refused, nothing signed: /, ""));
        // I16 (H4): the identity is the machine's own claim; the payee is the key verified on chain.
        if (!/^0x[0-9a-fA-F]{40}$/.test(expectation.payee) || payTo.address !== expectation.payee.toLowerCase()) {
          return refuse("pay-to-refused", `payTo ${networkValue(r.payTo)} is not the machine that was verified (${expectation.payee})`);
        }
        // I11, reserved under the lock shared with the other process.
        const decision = await options.guard.reserve(amount);
        if (!decision.allowed) {
          const code = decision.reason === "over-daily-cap" ? "over-daily-cap" : decision.reason === "over-per-call-cap" ? "over-per-call-cap" : "invalid-amount";
          return refuse(code, decision.message);
        }
        state.reserved = { day: decision.day, amount, payTo: String(r.payTo) };
        return undefined;
      });
      client.onPaymentCreationFailure(async () => {
        // The signature itself failed: nothing was signed, give the reservation back.
        state.signingFailed = true;
        await release();
        return undefined;
      });

      const paying = wrapFetchWithPayment(baseFetch, client);
      let response: Response;
      try {
        response = await paying(url, init);
      } catch (error) {
        if (state.refusal !== null) throw state.refusal;
        const raw = error instanceof Error ? error.message : String(error);
        // The x402 library's message may quote the machine's 402 body (red team goal 3): filtered.
        const reason = networkText(raw);
        if (state.signingFailed) throw new PaymentRefusedError("payment-failed", `the payment could not be signed: ${reason}`, true);
        if (state.reserved === null) {
          // The 402 offered nothing we can pay (another network or scheme): refused before any check could sign.
          if (/Failed to create payment payload|Failed to parse payment requirements/.test(raw)) {
            throw new PaymentRefusedError("payment-failed", `payment refused, nothing signed: ${reason}`, true);
          }
          throw error;
        }
        // The signed payment was sent, then the request failed: it may have settled, so it stays counted.
        const sent = state.reserved;
        throw new PaymentRefusedError("payment-failed", `the paid request failed after signing (counted as spent): ${reason}`, false, {
          amount: sent.amount,
          payTo: sent.payTo,
          transactionId: null,
          day: sent.day,
        });
      }
      const held = state.reserved;
      if (held === null) return { response, payment: null };
      if (response.status === 402) {
        // The machine did not accept the payment: it was not settled.
        await release();
        throw new PaymentRefusedError("payment-failed", "the machine refused the payment (402 after paying)", false);
      }
      return { response, payment: { amount: held.amount, payTo: held.payTo, transactionId: settlementOf(response), day: held.day } };
    },
  };
}

function settlementOf(response: Response): string | null {
  const header = response.headers.get("PAYMENT-RESPONSE") ?? response.headers.get("X-PAYMENT-RESPONSE");
  if (header === null) return null;
  try {
    const settle = decodePaymentResponseHeader(header);
    return typeof settle.transaction === "string" && isTransactionId(settle.transaction) ? toDashTransactionId(settle.transaction) : null;
  } catch {
    return null;
  }
}

/** The real signer of the init wallet (loaded on demand: the Hedera SDK is heavy). */
export async function createInitWalletSigner(wallet: { accountId: string | null; readonly privateKey: `0x${string}` }): Promise<ClientHederaSigner> {
  if (wallet.accountId === null) throw new Error('the init wallet has no Hedera account yet: run "init" (it waits for the account and completes it)');
  const { createClientHederaSigner, PrivateKey } = await import("@x402/hedera");
  return createClientHederaSigner(wallet.accountId, PrivateKey.fromStringECDSA(wallet.privateKey.slice(2)), { network: X402_NETWORK });
}
