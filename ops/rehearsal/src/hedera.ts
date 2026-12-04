/**
 * Hedera SDK helpers of the rehearsal: a client for the local consensus node only (through
 * `networkClient`, the guarded local mode of ops/src/hiero.ts), mirror node reads with the lag of
 * the importer, and the dash form of transaction ids.
 */
import { AccountId, Client, type PrivateKey, type TransactionId } from "@hiero-ledger/sdk";
import { localRehearsal } from "../../src/localRehearsal.ts";
import { REHEARSAL_ENV } from "./env.ts";

/** A client of the LOCAL consensus node, paid by `accountId` (refuses outside the local mode). */
export function localClient(accountId: string, key: PrivateKey, env: Record<string, string | undefined> = REHEARSAL_ENV): Client {
  const local = localRehearsal(env);
  if (local === null) throw new Error("not in the local rehearsal mode");
  const client = Client.forNetwork({ [local.consensusNode]: AccountId.fromString(local.nodeAccountId) }).setMirrorNetwork([local.mirrorGrpc]);
  client.setOperator(AccountId.fromString(accountId), key);
  return client;
}

export function dashTx(id: TransactionId | string): string {
  const text = typeof id === "string" ? id : id.toString();
  const m = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(text);
  return m ? `${m[1]}-${m[2]}-${(m[3] as string).padStart(9, "0")}` : text;
}

/** GET on the mirror node, retried while it answers 404 (the importer lags consensus by a few seconds). */
export async function mirrorGet<T = unknown>(mirrorUrl: string, path: string, options: { attempts?: number; delayMs?: number; until?: (json: T) => boolean } = {}): Promise<T> {
  const attempts = options.attempts ?? 30;
  let last = "";
  for (let i = 0; i < attempts; i++) {
    const response = await fetch(`${mirrorUrl}${path}`);
    if (response.ok) {
      const json = (await response.json()) as T;
      if (!options.until || options.until(json)) return json;
      last = "condition not met";
    } else last = `HTTP ${response.status}`;
    await new Promise((r) => setTimeout(r, options.delayMs ?? 1000));
  }
  throw new Error(`mirror node ${path}: ${last}`);
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
