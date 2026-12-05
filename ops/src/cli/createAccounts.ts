/**
 * `node ops/scripts/create-accounts.ts --dotenv .env [--dry-run] [--hbar operator=200,faucet=60]`
 *
 * Runbook step 1 from one funded portal account: creates, paid by the platform account
 * (`PLATFORM_ACCOUNT_ID`, `PLATFORM_PRIVATE_KEY`), every account of the step whose settings are
 * empty in the file (each a fresh ECDSA key with its EVM alias), the machine verifier's key
 * (`VERIFIER_KEY`, no account), and the demo owner (its key in `demo-owner.key` next to the `.env`,
 * its public id in `API_DEMO_OWNER`, written once it is associated with Circle USDC, SaucerSwap's test
 * USDC and WHBAR). A value already set is never replaced. Hedera testnet only.
 * Prints public facts only. `--dry-run` prints the plan, the total HBAR and the platform's balance
 * check (mirror node, read-only), and sends and writes nothing.
 * Exit: 0 done (or a complete plan), 1 refused, stopped or a role left incomplete, 2 bad usage.
 */
import { parseArgs } from "node:util";
import { dirname, join, resolve } from "node:path";
import { AccountCreateTransaction, AccountId, Hbar, Status, TokenAssociateTransaction, TokenId } from "@hiero-ledger/sdk";
import { createMirrorNodeClient, formatHbar, toDashTransactionId } from "@am/sdk";
import { z } from "zod";
import {
  DEMO_OWNER_KEY_FILE,
  ROLE_IDS,
  SafePrinter,
  checkPlatform,
  describePlanItem,
  parseHbarOverrides,
  planAccounts,
  readEnvFile,
  runAccounts,
  type AccountCreator,
  type AccountsDeps,
  type LedgerAccount,
} from "../accounts.ts";
import { OpsError, assertTestnet, loadEnv, mirrorNodeUrl, parseDotEnv, type Env } from "../env.ts";
import { HederaStepError, safeReason, testnetClient } from "../hiero.ts";
import { requireAccountId, requirePrivateKey } from "../keys.ts";
import type { CliIo } from "./createTopics.ts";

const MirrorAccountSchema = z.object({
  account: z.string(),
  deleted: z.boolean().optional(),
  key: z.object({ _type: z.string(), key: z.string() }).nullable().optional(),
  evm_address: z.string().nullable().optional(),
  balance: z.object({ balance: z.union([z.number(), z.string()]).transform((v) => BigInt(v)) }).optional(),
});

/** The mirror node read of an account by `0.0.x` or EVM address (testnet's, `mirrorNodeUrl`). */
export function mirrorLookup(env: Env): AccountsDeps["lookup"] {
  const mirror = createMirrorNodeClient({ baseUrl: mirrorNodeUrl(env) });
  return async (idOrEvm): Promise<LedgerAccount | null> => {
    const json = await mirror.getJson(`/api/v1/accounts/${idOrEvm}?transactions=false`);
    if (json === null) return null;
    const a = MirrorAccountSchema.parse(json);
    return {
      accountId: a.account,
      deleted: a.deleted ?? false,
      ecdsaPublicKey: a.key?._type === "ECDSA_SECP256K1" ? a.key.key.toLowerCase() : null,
      evmAddress: a.evm_address?.toLowerCase() ?? null,
      balanceTinybars: a.balance?.balance ?? 0n,
    };
  };
}

const MirrorTokensSchema = z.object({ tokens: z.array(z.object({ token_id: z.string() })) });

/** The tokens associated with an account (testnet's mirror node; its first 100, more than the demo owner's three). */
export function mirrorTokens(env: Env): AccountsDeps["tokensOf"] {
  const mirror = createMirrorNodeClient({ baseUrl: mirrorNodeUrl(env) });
  return async (accountId) => {
    const json = await mirror.getJson(`/api/v1/accounts/${accountId}/tokens?limit=100`);
    if (json === null) throw new Error("no answer");
    return new Set(MirrorTokensSchema.parse(json).tokens.map((t) => t.token_id));
  };
}

/** The association of `tokenIds` with `accountId` (unsigned, unfrozen): paid by the client's operator, to be signed by the account's key too. */
export function associationTransaction(accountId: string, tokenIds: readonly string[]): TokenAssociateTransaction {
  if (tokenIds.length === 0) throw new HederaStepError("no token to associate");
  return new TokenAssociateTransaction().setAccountId(AccountId.fromString(accountId)).setTokenIds(tokenIds.map((t) => TokenId.fromString(t)));
}

/** The real creator: `Client.forTestnet()` paid by the platform; the new key signs too (its EVM alias, its associations). */
export function hieroAccountCreator(fileEnv: Env): AccountCreator {
  const client = testnetClient(requireAccountId(fileEnv, "PLATFORM_ACCOUNT_ID"), requirePrivateKey(fileEnv, "PLATFORM_PRIVATE_KEY"));
  return {
    async create({ key, initialTinybars, maxAutoAssociations }) {
      try {
        const tx = new AccountCreateTransaction()
          .setECDSAKeyWithAlias(key.publicKey)
          .setInitialBalance(Hbar.fromTinybars(initialTinybars.toString()))
          .setMaxAutomaticTokenAssociations(maxAutoAssociations)
          .freezeWith(client);
        const signed = await tx.sign(key);
        const response = await signed.execute(client);
        const receipt = await response.getReceipt(client);
        if (receipt.status !== Status.Success || !receipt.accountId) throw new HederaStepError(`account creation: ${receipt.status.toString()}`);
        return { accountId: receipt.accountId.toString(), txId: toDashTransactionId(response.transactionId.toString()) };
      } catch (error) {
        if (error instanceof HederaStepError) throw error;
        throw new HederaStepError(`account creation failed: ${safeReason(error)}`);
      }
    },
    async associate({ accountId, key, tokenIds }) {
      try {
        const signed = await associationTransaction(accountId, tokenIds).freezeWith(client).sign(key);
        const response = await signed.execute(client);
        const receipt = await response.getReceipt(client);
        if (receipt.status !== Status.Success) throw new HederaStepError(`association: ${receipt.status.toString()}`);
        return { txId: toDashTransactionId(response.transactionId.toString()) };
      } catch (error) {
        if (error instanceof HederaStepError) throw error;
        throw new HederaStepError(`association failed: ${safeReason(error)}`);
      }
    },
    close: () => client.close(),
  };
}

export type CreateAccountsDeps = Partial<AccountsDeps>;

export async function createAccountsCli(argv: string[], io: CliIo = {}, deps: CreateAccountsDeps = {}): Promise<number> {
  const errOut = io.err ?? ((t: string) => process.stderr.write(t));
  let values;
  try {
    ({ values } = parseArgs({ args: argv, strict: true, options: { dotenv: { type: "string" }, "dry-run": { type: "boolean", default: false }, hbar: { type: "string" } } }));
  } catch {
    errOut(`usage: create-accounts --dotenv <file> [--dry-run] [--hbar ${ROLE_IDS.filter((r) => r !== "machine-verifier").join("|")}=<HBAR>,…]\n`);
    return 2;
  }
  if (!values.dotenv) {
    errOut("usage: create-accounts --dotenv <file> [--dry-run] [--hbar <role>=<HBAR>,…] (the .env to fill is required)\n");
    return 2;
  }
  const envPath = resolve(values.dotenv);
  const ownerKeyPath = join(dirname(envPath), DEMO_OWNER_KEY_FILE);
  // nothing is printed before the printer knows the secrets of the shell (and, once read, of the file)
  const shell: Env = io.env ?? process.env;
  let print = new SafePrinter(shell, io.out ?? ((t) => process.stdout.write(t)), errOut);
  try {
    const text = readEnvFile(envPath);
    const fileEnv: Env = Object.fromEntries(parseDotEnv(text).values);
    // the network guard reads the shell and the file together (the file wins, as loadEnv)
    const { env } = loadEnv({ envFile: envPath, shell });
    print = new SafePrinter(env, io.out ?? ((t) => process.stdout.write(t)), errOut);
    // both: the file's settings win for the scripts, but a shell set for another network is refused too
    assertTestnet(shell);
    assertTestnet(env);
    const hbar = parseHbarOverrides(values.hbar);
    const plan = planAccounts(text, ownerKeyPath, hbar);

    print.line(`Hedera testnet, env file ${envPath}`);
    for (const item of plan.items) print.line(`  ${describePlanItem(item, ownerKeyPath)}`);
    print.line(`total: ${plan.creations} account(s), ${formatHbar(plan.totalTinybars)} HBAR of initial balances, paid by PLATFORM_ACCOUNT_ID`);

    const toDo = plan.items.some((i) => i.action !== "keep" && i.action !== "incomplete");
    const lookup = deps.lookup ?? mirrorLookup(env);
    if (plan.creations > 0) {
      const platformId = requireAccountId(fileEnv, "PLATFORM_ACCOUNT_ID");
      // the dry run needs no key; the real run reads it (named, never shown, if it cannot be read)
      const platformKey = values["dry-run"] ? null : requirePrivateKey(fileEnv, "PLATFORM_PRIVATE_KEY");
      const check = await checkPlatform(lookup, platformId, platformKey?.publicKey ?? null, plan);
      for (const line of check.lines) print.line(line);
      if (!check.ok) {
        print.error(values["dry-run"] ? "dry run: nothing sent, nothing written; the platform check FAILED (see above)" : "refused: nothing sent, nothing written");
        return 1;
      }
    }
    if (values["dry-run"]) {
      print.line(`dry run: nothing sent, nothing written${plan.incomplete ? `; ${plan.incomplete} role(s) INCOMPLETE (see above)` : ""}`);
      return plan.incomplete ? 1 : 0;
    }
    if (!toDo) {
      print.line(plan.incomplete ? `nothing to create; ${plan.incomplete} role(s) INCOMPLETE (see above)` : "nothing to create: every role is set");
      return plan.incomplete ? 1 : 0;
    }
    const result = await runAccounts({
      envPath,
      ownerKeyPath,
      plan,
      print,
      deps: { lookup, tokensOf: deps.tokensOf ?? mirrorTokens(env), creator: deps.creator ?? (() => hieroAccountCreator(fileEnv)) },
    });
    print.line(`done: ${result.created.length} account(s) created, ${result.recorded.length} recorded, ${result.keys.length} key(s) written in ${envPath} (mode 0600)`);
    if (plan.items.some((i) => i.role.id === "demo-owner" && (i.action === "create" || i.action === "resume"))) {
      print.line(`the demo owner's key is in ${ownerKeyPath} (0600): copy it to the demo workstation for "wallet import-owner --key-type ecdsa --account <API_DEMO_OWNER> < ${ownerKeyPath}", then delete it here`);
    }
    print.line("next: node ops/scripts/associate-usdc.ts --dotenv <file>, then preflight (runbook step 1)");
    return plan.incomplete ? 1 : 0;
  } catch (error) {
    print.error(`create-accounts: ${error instanceof OpsError ? error.message : error instanceof Error ? `failed (${error.name})` : "failed"}`);
    return 1;
  }
}
