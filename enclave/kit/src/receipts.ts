/**
 * One signed receipt per served paid call (I9), with the sdk's format (EIP-712, domain `<name>`,
 * version 1, chain id 296; docs/contracts/receipts.md), signed by the machine's in-memory key.
 */
import { buildReceipt, signReceipt, type SignedReceipt } from "@am/sdk";
import type { MachineKeys } from "./keys.ts";

export type ReceiptFields = {
  role: string;
  /** The skill version for `skill:<id>`; omitted for `inference`. */
  skillVersion?: string;
  /** The payer's EVM address. */
  payer: string;
  /** Circle USDC base units. */
  amount: bigint;
  /** The settlement transaction id, or `credit:<id>`. */
  payment: string;
  requestHash: string;
  responseHash: string;
  /** The gateway's GPU check hash; 32 zero bytes for skills. */
  gpuCheckHash?: string;
  /** Unix seconds; now by default. */
  timestamp?: number;
};

export async function signMachineReceipt(keys: MachineKeys, fields: ReceiptFields, now: () => number = Date.now): Promise<SignedReceipt> {
  const receipt = buildReceipt(
    {
      role: fields.role,
      ...(fields.skillVersion === undefined ? {} : { skillVersion: fields.skillVersion }),
      payer: fields.payer,
      amount: fields.amount,
      payment: fields.payment,
      requestHash: fields.requestHash,
      responseHash: fields.responseHash,
      ...(fields.gpuCheckHash === undefined ? {} : { gpuCheckHash: fields.gpuCheckHash }),
      ...(fields.timestamp === undefined ? {} : { timestamp: fields.timestamp }),
    },
    { now },
  );
  return signReceipt(receipt, keys.account);
}
