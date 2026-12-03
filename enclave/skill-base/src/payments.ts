/**
 * The kit's x402 server, with one hook: after a payment settled, the skill gate is told (to make
 * the split). Everything else (verification, the replay guard, the settlement) is the kit's.
 */
import { PaymentGate, type PaymentGateOptions, type Price, type Settlement, type VerifiedPayment } from "@am/enclave-kit";

export type SettledEvent = { price: Price; transaction: string; payer: string };

export class SettlingPaymentGate extends PaymentGate {
  /** Called once per settled payment, after the settlement (set by the skill gate). */
  onSettled: ((event: SettledEvent) => void) | null = null;

  constructor(options: PaymentGateOptions) {
    super(options);
  }

  override async settle(payment: VerifiedPayment, price: Price): Promise<Settlement> {
    const settled = await super.settle(payment, price);
    if (settled.ok && this.onSettled) {
      try {
        this.onSettled({ price, transaction: settled.transaction, payer: settled.payer });
      } catch {
        // the split is queued work: it never changes the answer of the paid call
      }
    }
    return settled;
  }
}
