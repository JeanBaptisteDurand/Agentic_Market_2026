/**
 * `node ops/scripts/associate-usdc.ts [--only platform,operator,…] [--dry-run] [--dotenv .env]`
 *
 * Associates Circle USDC (`0.0.429274`) with the accounts of the server's `.env` that must hold
 * it (preflight's list: the split recipients, the faucet, the demo runner), each signed by its own
 * key; an account already associated is left alone. `--dry-run` only reads the mirror node.
 * Exit: 0 every listed account is associated, 1 otherwise, 2 bad usage.
 *
 * Guarded local mode (docs/rehearsal.md § 3 and § 7): with `HEDERA_LOCAL_REHEARSAL=1` and every address on this
 * machine, the token is the local Circle USDC stand-in and each association is signed for the LOCAL consensus node
 * (`networkClient`), after `assertLocalNetworkLive` (relay 298, the local node on the mirror node), never a testnet
 * client: the mode can no longer read local state and then send to testnet (the review's concern of 4/12).
 */
import { AccountId, Status, TokenAssociateTransaction, TokenId } from "@hiero-ledger/sdk";
import { HEDERA_TESTNET_EXTERNAL, createMirrorNodeClient, hashscanTransactionUrl, toDashTransactionId } from "@am/sdk";
import { parseArgs } from "node:util";
import { defaultDeploymentsFile } from "../deploymentsFile.ts";
import { NetworkRefused, Redactor, assertNetwork, loadEnv, mirrorNodeUrl, redactingPrinter, setting, type Env } from "../env.ts";
import { HederaStepError, networkClient, safeReason } from "../hiero.ts";
import { requirePrivateKey } from "../keys.ts";
import { assertLocalNetworkLive, type LocalLiveDeps } from "../localLive.ts";
import { localRehearsal } from "../localRehearsal.ts";
import { SETTING_GROUPS, usdcTokenIdOf, type AccountSpec } from "../preflight.ts";
import type { CliIo } from "./createTopics.ts";

/** The accounts with a key in the `.env` that must be associated with Circle USDC. */
export const USDC_ACCOUNTS: Array<AccountSpec & { group: string }> = SETTING_GROUPS.flatMap((g) => g.accounts.filter((a) => a.usdcAssociated && a.keyName !== null).map((a) => ({ ...a, group: g.id })));

export type AssociateDeps = {
  /** null when not associated; the balance otherwise. */
  usdcBalance?: (env: Env, accountId: string, tokenId: string) => Promise<bigint | null>;
  associate?: (env: Env, spec: AccountSpec, tokenId: string) => Promise<{ txId: string }>;
  /** The live check of the local mode (tests). */
  live?: LocalLiveDeps;
  /** Wait between mirror node reads after an association (default 5 s, 6 reads). */
  delayMs?: number;
};

async function mirrorUsdcBalance(env: Env, accountId: string, tokenId: string): Promise<bigint | null> {
  return createMirrorNodeClient({ baseUrl: mirrorNodeUrl(env) }).getTokenBalance(accountId, tokenId);
}

async function hieroAssociate(env: Env, spec: AccountSpec, tokenId: string): Promise<{ txId: string }> {
  const id = setting(env, spec.idName) as string;
  const key = requirePrivateKey(env, spec.keyName as string);
  // testnet's client, or the local consensus node in the guarded local mode (never a testnet client there)
  const client = networkClient(env, id, key);
  try {
    const tx = await new TokenAssociateTransaction().setAccountId(AccountId.fromString(id)).setTokenIds([TokenId.fromString(tokenId)]).freezeWith(client).sign(key.privateKey);
    const response = await tx.execute(client);
    const receipt = await response.getReceipt(client);
    if (receipt.status !== Status.Success) throw new HederaStepError(`association: ${receipt.status.toString()}`);
    return { txId: toDashTransactionId(response.transactionId.toString()) };
  } catch (error) {
    if (error instanceof HederaStepError) throw error;
    throw new HederaStepError(`association failed: ${safeReason(error)}`);
  } finally {
    client.close();
  }
}

export async function associateUsdcCli(argv: string[], io: CliIo = {}, deps: AssociateDeps = {}): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, strict: true, options: { only: { type: "string" }, "dry-run": { type: "boolean", default: false }, dotenv: { type: "string" } } }));
  } catch {
    (io.err ?? ((t) => process.stderr.write(t)))(`usage: associate-usdc [--only ${USDC_ACCOUNTS.map((a) => a.group).join(",")}] [--dry-run] [--dotenv <file>]\n`);
    return 2;
  }
  const { env } = loadEnv({ envFile: values.dotenv, ...(io.env ? { shell: io.env } : {}) });
  const print = redactingPrinter(new Redactor(env), io.out, io.err);
  try {
    assertNetwork(env);
    let tokenId: string = HEDERA_TESTNET_EXTERNAL.usdc.tokenId;
    if (localRehearsal(env) !== null) {
      await assertLocalNetworkLive(env, deps.live ?? {});
      const local = usdcTokenIdOf(env, defaultDeploymentsFile(env));
      if (local === null) throw new NetworkRefused("local rehearsal: no Circle USDC stand-in known (REHEARSAL_EXTERNAL_FILE, or the local deployments file)");
      tokenId = local;
      print.line(`LOCAL Hedera network (rehearsal): Circle USDC stand-in ${tokenId}`);
    }
    const only = values.only ? values.only.split(",").map((s) => s.trim()) : null;
    const specs = USDC_ACCOUNTS.filter((a) => !only || only.includes(a.group));
    const balance = deps.usdcBalance ?? mirrorUsdcBalance;
    const associate = deps.associate ?? hieroAssociate;
    let notDone = 0;
    for (const spec of specs) {
      const id = setting(env, spec.idName);
      if (!id || !setting(env, spec.keyName as string)) {
        print.line(`${spec.label}: skipped (${[!id ? spec.idName : null, !setting(env, spec.keyName as string) ? spec.keyName : null].filter(Boolean).join(", ")} not set)`);
        notDone++;
        continue;
      }
      if ((await balance(env, id, tokenId)) !== null) {
        print.line(`${spec.label} (${spec.idName}): already associated with Circle USDC`);
        continue;
      }
      if (values["dry-run"]) {
        print.line(`${spec.label} (${spec.idName}): would associate Circle USDC (signed by ${spec.keyName})`);
        notDone++;
        continue;
      }
      const { txId } = await associate(env, spec, tokenId);
      let after: bigint | null = null;
      for (let i = 0; i < 6 && after === null; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, deps.delayMs ?? 5000));
        after = await balance(env, id, tokenId);
      }
      print.line(`${spec.label} (${spec.idName}): associated ${hashscanTransactionUrl(txId)}; check ${after !== null ? "ok" : "not visible on the mirror node yet (run again in a minute)"}`);
      if (after === null) notDone++;
    }
    print.line(values["dry-run"] ? "dry run: nothing sent" : notDone ? `${notDone} account(s) not associated` : "every listed account is associated with Circle USDC");
    return notDone ? 1 : 0;
  } catch (error) {
    print.error(`associate-usdc: ${error instanceof Error ? error.message : "failed"}`);
    return 1;
  }
}
