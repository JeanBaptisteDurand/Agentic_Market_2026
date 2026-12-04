/**
 * A local x402 facilitator, run in process from `@x402/hedera` 2.33.0 itself (its facilitator side,
 * `exact` scheme on `hedera:testnet`): the payer's partially signed transfer is checked (payer
 * signature against the mirror node's key, balance, payTo association), co-signed by the fee payer
 * (a local account) and submitted to the LOCAL consensus node, then its record is read back on the
 * local mirror node. It is the same code a facilitator such as Blocky402 runs on testnet, minus the
 * hosting. Exposed as the `FacilitatorClient` the kit's PaymentGate takes.
 *
 * `@x402/hedera` carries its own Hedera SDK (2.90.1, a separate copy from ours): its keys and
 * clients are built from its own exports, and its `Client.forTestnet` is pointed at the local node
 * too (the client signer freezes the payment with it).
 */
import * as x402Hedera from "../../../enclave/kit/node_modules/@x402/hedera/dist/esm/index.mjs";
import { ExactHederaScheme as FacilitatorScheme } from "../../../enclave/kit/node_modules/@x402/hedera/dist/esm/exact/facilitator/index.mjs";
import type { LocalAccount } from "./accounts.ts";
import { REHEARSAL_ENV } from "./env.ts";

export const X402_NETWORK = "hedera:testnet";
const LOCAL_NODE = REHEARSAL_ENV.HEDERA_LOCAL_NODE;
const MIRROR = REHEARSAL_ENV.MIRROR_NODE_URL;

function localX402Client() {
  return x402Hedera.Client.forNetwork({ [LOCAL_NODE]: x402Hedera.AccountId.fromString("0.0.3") });
}

/** Points the x402 copy of the Hedera SDK at the local node (its client signer freezes with `Client.forTestnet`). */
export function pointX402SdkAtLocalNode(): void {
  (x402Hedera.Client as unknown as Record<string, unknown>)["forTestnet"] = localX402Client;
}

export type FacilitatorLike = {
  getSupported(): Promise<{ kinds: Array<{ x402Version: number; scheme: string; network: string; extra?: Record<string, unknown> }>; extensions: string[]; signers: Record<string, string[]> }>;
  verify(payload: unknown, requirements: unknown): Promise<{ isValid: boolean; invalidReason?: string; invalidMessage?: string; payer?: string }>;
  settle(payload: unknown, requirements: unknown): Promise<{ success: boolean; errorReason?: string; errorMessage?: string; transaction: string; network: string; payer?: string }>;
  calls: Array<{ op: "verify" | "settle"; ok: boolean; reason?: string; transaction?: string; payer?: string }>;
};

/** The facilitator, paid (HBAR fees) by `feePayer`. */
export function createLocalFacilitator(feePayer: LocalAccount): FacilitatorLike {
  const key = x402Hedera.PrivateKey.fromStringECDSA(feePayer.keyHex.slice(2));
  const signer = x402Hedera.toFacilitatorHederaSigner({
    getAddresses: () => [feePayer.accountId],
    signAndSubmitTransaction: x402Hedera.createHederaSignAndSubmitTransaction(() => localX402Client().setOperator(feePayer.accountId, key), key),
    verifyPayerSignature: x402Hedera.createHederaVerifyPayerSignature({ mirrorNodeUrl: MIRROR }),
    preflightTransfer: x402Hedera.createHederaPreflightTransfer({ mirrorNodeUrl: MIRROR }),
    resolveEvmAddress: x402Hedera.createHederaResolveEvmAddress({ mirrorNodeUrl: MIRROR }),
    getTokenCustomFees: x402Hedera.createHederaGetTokenCustomFees({ mirrorNodeUrl: MIRROR }),
    getTransactionRecord: x402Hedera.createHederaGetTransactionRecord({ mirrorNodeUrl: MIRROR }),
  });
  const scheme = new FacilitatorScheme(signer);
  const calls: FacilitatorLike["calls"] = [];
  return {
    calls,
    async getSupported() {
      return { kinds: [{ x402Version: 2, scheme: "exact", network: X402_NETWORK, extra: scheme.getExtra(X402_NETWORK) ?? {} }], extensions: ["bazaar"], signers: { [X402_NETWORK]: scheme.getSigners(X402_NETWORK) } };
    },
    async verify(payload, requirements) {
      const r = await scheme.verify(payload as never, requirements as never);
      calls.push({ op: "verify", ok: r.isValid, ...(r.invalidReason ? { reason: `${r.invalidReason}${r.invalidMessage ? `: ${r.invalidMessage}` : ""}` } : {}) });
      return r;
    },
    async settle(payload, requirements) {
      const r = await scheme.settle(payload as never, requirements as never);
      calls.push({ op: "settle", ok: r.success, ...(r.errorReason ? { reason: `${r.errorReason}${r.errorMessage ? `: ${r.errorMessage}` : ""}` } : {}), transaction: r.transaction, ...(r.payer ? { payer: r.payer } : {}) });
      return r;
    },
  };
}

/** The payer's side (`createClientHederaSigner` of `@x402/hedera`), as the CLI's init wallet builds it. */
export function localClientSigner(payer: LocalAccount) {
  return x402Hedera.createClientHederaSigner(payer.accountId, x402Hedera.PrivateKey.fromStringECDSA(payer.keyHex.slice(2)), { network: X402_NETWORK });
}
