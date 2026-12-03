/**
 * The pieces of the workstation's gateway client that another payer reuses (`@am/cli/gateway-client`):
 * the fleet host's agents buy their AI decision from the same gateway, with the same checks
 * (I1 machine check, the GPU link, I16 `payTo` before signing, the sealed format, the receipt
 * check). Re-exports only: the code stays where the bridge uses it.
 */
import type { createX402Payer } from "./payments.ts";

export { chainReadsFrom, type ChainReads } from "./chain.ts";
export { checkModelAttestation, MachineRefusedError, verifyMachine, type ModelCheck, type VerifiedMachine } from "./machine.ts";
export { createX402Payer, PaymentRefusedError, X402_NETWORK, type PaidResponse, type PaymentExpectation, type PaymentRecord, type X402Payer } from "./payments.ts";
export { checkReceipt, openInner, sealInner, SEALED_PATH, SealedResponseError, type InnerRequest, type ReceiptCheck, type SealedMessage } from "./sealed.ts";

/** The x402 Hedera signer the payer takes (`ClientHederaSigner` of `@x402/hedera`). */
export type X402Signer = Parameters<typeof createX402Payer>[0]["signer"];
/** The payment requirements a signer is asked to pay. */
export type X402Requirements = Parameters<X402Signer["createPartiallySignedTransferTransaction"]>[0];
