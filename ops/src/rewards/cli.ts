/**
 * `node ops/scripts/rewards-epoch.ts [--dotenv .env] [--dry-run | --send] [--deployments <file>] [--accounts <file>]`
 *
 * One epoch of the creators' pool, rule v1 (docs/tokenomics.md): reads the platform account's
 * Circle USDC, `SkillRegistry`, `ReceiptVotes`, the skill machines' ledger topics and their
 * settlements (mirror node and JSON-RPC relay, read-only), and prints the plan. The dry run is the
 * default and needs no key. With `--send`: one HTS transfer from the platform account paying every
 * share (memo `sealcell rewards-epoch <n> from <ts>`), then one `rewards-epoch` message on the
 * platform's `skills` topic; with nothing to pay, the message only (empty payouts, no transfer).
 *
 * Refuses: any network but Hedera testnet (`assertTestnet`, no local mode); a window an earlier
 * epoch already covers; a window whose transfer is already on the mirror node; a topic that moved
 * between the plan and the send; a `PLATFORM_PRIVATE_KEY` that is also another key setting.
 *
 * Settings: `PLATFORM_ACCOUNT_ID`, `PLATFORM_PRIVATE_KEY` (`--send` only; never printed),
 * `REWARDS_RESERVE_USDC` (default 0), `REWARDS_POOL_SHARE` (default 0.5), `REWARDS_MAX_USDC`
 * (default 5), `MIRROR_NODE_URL`, `HEDERA_JSON_RPC_URL`. Exit: 0 done (or a plan), 1 refused or
 * failed, 2 bad usage.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { AccountId, Client, PrivateKey, PublicKey, Status, TokenId, TransferTransaction } from "@hiero-ledger/sdk";
import { USDC_DECIMALS, canonicalJson, formatConsensusTimestamp, formatUnits, hashscanTopicUrl, hashscanTransactionUrl, isEntityId, parseUnits, toDashTransactionId } from "@am/sdk";
import { DEFAULT_DEPLOYMENTS_FILE, readDeployments } from "../deploymentsFile.ts";
import { OpsError, Redactor, assertTestnet, assertTestnetChainId, isSecretName, loadEnv, redactingPrinter, setting, type Env, type Printer } from "../env.ts";
import { HederaStepError, safeReason, submitTopicMessage, testnetClient } from "../hiero.ts";
import { readAccountId, readPrivateKey, type LoadedKey } from "../keys.ts";
import { parseShareBps, planEpoch, type EpochPlan, type Payout, type PoolSettings } from "./epoch.ts";
import { encodeRewardsEpoch, nextWindow, payoutMemo, rewardsEpochDraft, rewardsEpochMessage, type EpochWindow } from "./message.ts";
import { gatherSkillFacts, hederaRewardsChain, type RewardsChain, type SkillEvidence } from "./reads.ts";

export const DEFAULT_ACCOUNTS_FILE = "services/api/config/accounts.hedera-testnet.json";
export const DEFAULT_REWARDS = { reserve: "0", share: "0.5", max: "5" } as const;

export type CliIo = { env?: Env; out?: (text: string) => void; err?: (text: string) => void };

/** The writes of `--send` (the platform account's key). */
export interface RewardsWriter {
  transfer(input: { tokenId: string; from: string; payouts: readonly Payout[]; memo: string }): Promise<{ txId: string }>;
  submit(topicId: string, bytes: Uint8Array): Promise<{ txId: string; sequenceNumber: number }>;
  close(): void;
}

export type RewardsEpochDeps = {
  chain?: (env: Env, contracts: { skillRegistry: string; receiptVotes: string; enclaveRegistry: string }) => RewardsChain;
  writer?: (env: Env, platform: string, key: LoadedKey) => RewardsWriter;
  /** Unix milliseconds (the end of the window). */
  now?: () => number;
};

const USAGE = "usage: rewards-epoch [--dotenv <file>] [--dry-run | --send] [--deployments <file>] [--accounts <file>]\n";

class Refused extends OpsError {
  override name = "Refused";
}

/** Our own accounts, from the indexer's accounts file: every role listed there (`team`, `platform`, `operators`…). */
export function readOurAccounts(path: string): Map<string, string> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new OpsError(`cannot read our accounts file ${path}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new OpsError(`${path} is not a JSON object`);
  const ours = new Map<string, string>();
  for (const [role, list] of Object.entries(raw as Record<string, unknown>)) {
    if (role.startsWith("$") || !Array.isArray(list)) continue;
    for (const id of list) if (isEntityId(id) && !ours.has(id)) ours.set(id, role);
  }
  return ours;
}

/** The pool settings from the environment (USDC amounts as decimals: `REWARDS_MAX_USDC=5`). */
export function poolSettings(env: Env): PoolSettings {
  const usdc = (name: string, fallback: string): bigint => {
    const text = setting(env, name) ?? fallback;
    let v: bigint;
    try {
      v = parseUnits(text, USDC_DECIMALS);
    } catch {
      throw new OpsError(`${name} must be a USDC amount (like 5 or 0.25)`);
    }
    if (v < 0n) throw new OpsError(`${name} must not be negative`);
    return v;
  };
  return { reserve: usdc("REWARDS_RESERVE_USDC", DEFAULT_REWARDS.reserve), shareBps: parseShareBps(setting(env, "REWARDS_POOL_SHARE") ?? DEFAULT_REWARDS.share), cap: usdc("REWARDS_MAX_USDC", DEFAULT_REWARDS.max) };
}

/** The public key (compressed hex) of a key setting read as a private or a public key; null when neither. */
function publicKeyOf(raw: string): string | null {
  const bare = raw.trim().replace(/^0x/i, "");
  try {
    return PrivateKey.fromStringECDSA(bare).publicKey.toStringRaw().toLowerCase();
  } catch {
    // not an ECDSA private key: maybe a public key
  }
  try {
    return PublicKey.fromStringECDSA(bare).toStringRaw().toLowerCase();
  } catch {
    return null;
  }
}

/** The other key setting that holds the platform's key, in any written form; null when none (the ops pattern of register-hol). */
export function otherSettingWithKey(env: Env, key: LoadedKey): string | null {
  const own = (setting(env, key.name) ?? "").replace(/^0x/i, "").toLowerCase();
  for (const [name, value] of Object.entries(env)) {
    if (name === key.name || !value || !isSecretName(name) || !/KEY$/.test(name)) continue;
    if (value.trim().replace(/^0x/i, "").toLowerCase() === own || publicKeyOf(value) === key.publicKey) return name;
  }
  return null;
}

const usdc = (v: bigint): string => `${formatUnits(v, USDC_DECIMALS, { minFractionDigits: 2 })} USDC`;

function printPlan(print: Printer, window: EpochWindow, plan: EpochPlan, evidence: readonly SkillEvidence[], platform: string): void {
  const p = plan.pool;
  print.line(`epoch ${window.epoch}, rule v1, window ${window.from} to ${window.to}`);
  print.line(`pool: platform ${platform} holds ${usdc(p.balance)}; reserve ${usdc(p.reserve)}; share ${p.shareBps / 100} %; cap ${usdc(p.cap)} => pool ${usdc(p.amount)}`);
  if (plan.skills.length === 0) print.line("  no skill on SkillRegistry");
  for (const s of plan.skills) {
    const ev = evidence.find((e) => e.id === s.id);
    const rating = s.votes > 0n ? (Number(s.averageRatingX100) / 100).toFixed(2) : "-";
    const verdict = s.recipient !== null ? `paid ${usdc(s.share)} to ${s.recipient}` : s.excluded === "ours" ? `excluded (ours: ${s.note ?? "listed"})${s.share > 0n ? `, its ${usdc(s.share)} stays in the pool` : ""}` : s.excluded !== null ? `excluded (${s.excluded})${s.share > 0n ? `, its ${usdc(s.share)} stays in the pool` : ""}` : "share rounds to 0";
    print.line(`  ${s.id} ${s.version || "-"}: ${s.status}; votes ${s.votes}, average rating ${rating}; paid calls ${s.paidCalls}; weight ${s.weight}; creator ${s.creatorAccount ?? s.creator} => ${verdict}`);
    if (ev) {
      const machines = ev.machines.length ? ev.machines.map((m) => `${m.account ?? m.key}${m.ledgerTopic ? ` (ledger ${m.ledgerTopic})` : " (no ledger topic)"}`).join(", ") : "none admitted";
      print.line(`      machines: ${machines}; revenue lines in the window ${ev.revenueLines}, not settled ${ev.unsettled}, paid by the creator ${ev.selfPaid}`);
    }
  }
  print.line(`payouts: ${plan.payouts.length ? plan.payouts.map((x) => `${x.account} ${usdc(x.amount)}`).join(", ") : "none"}; paid ${usdc(p.paid)}, stays in the pool ${usdc(p.remainder)}`);
}

export async function rewardsEpochCli(argv: string[], io: CliIo = {}, deps: RewardsEpochDeps = {}): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        "dry-run": { type: "boolean", default: false },
        send: { type: "boolean", default: false },
        deployments: { type: "string" },
        accounts: { type: "string" },
        dotenv: { type: "string" },
      },
    }));
  } catch {
    (io.err ?? ((t) => process.stderr.write(t)))(USAGE);
    return 2;
  }
  if (values.send && values["dry-run"]) {
    (io.err ?? ((t) => process.stderr.write(t)))(USAGE);
    return 2;
  }
  const send = values.send === true;
  let env: Env;
  try {
    ({ env } = loadEnv({ envFile: values.dotenv, ...(io.env ? { shell: io.env } : {}) }));
  } catch (error) {
    (io.err ?? ((t) => process.stderr.write(t)))(`rewards-epoch: ${error instanceof Error ? error.message : "cannot read the settings"}\n`);
    return 1;
  }
  const print = redactingPrinter(new Redactor(env), io.out, io.err);
  let writer: RewardsWriter | null = null;
  try {
    assertTestnet(env);
    const deploymentsPath = values.deployments ?? DEFAULT_DEPLOYMENTS_FILE;
    const { raw, deployments } = readDeployments(deploymentsPath, env);
    assertTestnet(env, raw);
    const c = deployments.contracts as Record<string, { address: string } | undefined>;
    const skillsTopic = (deployments.topics as Record<string, string | undefined> | undefined)?.["skills"];
    const contracts = { skillRegistry: c["SkillRegistry"]?.address, receiptVotes: c["ReceiptVotes"]?.address, enclaveRegistry: c["EnclaveRegistry"]?.address };
    const missing = [...Object.entries(contracts).filter(([, v]) => !v).map(([k]) => `contracts.${k}`), ...(skillsTopic && isEntityId(skillsTopic) ? [] : ["topics.skills"])];
    if (missing.length) throw new Refused(`the deployments file lacks ${missing.join(", ")}`);
    const tokenId = deployments.external.usdc.tokenId;
    const ours = readOurAccounts(values.accounts ?? DEFAULT_ACCOUNTS_FILE);
    const settings = poolSettings(env);

    let platform = readAccountId(env, "PLATFORM_ACCOUNT_ID");
    let key: LoadedKey | null = null;
    if (send) {
      if (!platform) throw new Refused("--send needs PLATFORM_ACCOUNT_ID");
      key = readPrivateKey(env, "PLATFORM_PRIVATE_KEY");
      if (!key) throw new Refused("--send needs PLATFORM_PRIVATE_KEY");
      const reused = otherSettingWithKey(env, key);
      if (reused) throw new Refused(`PLATFORM_PRIVATE_KEY is the same key as ${reused}: the platform's key must be a key of its own`);
    } else if (!platform) {
      platform = [...ours.entries()].find(([, role]) => role === "platform")?.[0] ?? null;
      if (!platform) throw new Refused("set PLATFORM_ACCOUNT_ID (no platform account in the accounts file either)");
      print.line(`  info PLATFORM_ACCOUNT_ID is not set: the dry run reads ${platform}, the first platform account of the accounts file`);
    }
    ours.set(platform, ours.get(platform) ?? "platform");

    const chain = (deps.chain ?? ((e, k) => hederaRewardsChain(e, k)))(env, contracts as { skillRegistry: string; receiptVotes: string; enclaveRegistry: string });
    assertTestnetChainId(await chain.chainId());
    const nowMs = (deps.now ?? Date.now)();
    const now = formatConsensusTimestamp(Math.floor(nowMs / 1000));
    print.line(`Hedera testnet, deployments file ${deploymentsPath}, skills topic ${skillsTopic}, ${send ? "SEND" : "dry run (nothing is sent)"}`);

    const window = nextWindow({ messages: await chain.topicMessages(skillsTopic as string), platform, now });
    const balance = await chain.tokenBalance(platform, tokenId);
    const { skills, evidence } = await gatherSkillFacts(chain, window, tokenId);
    const plan = planEpoch({ platformBalance: balance, settings, skills, ours });
    printPlan(print, window, plan, evidence, platform);
    const memo = payoutMemo(window);
    const input = { window, plan, token: tokenId, platform };

    if (!send) {
      print.line(`message (${plan.payouts.length ? "transferTxId: the transfer's id, known after it" : "nothing to pay: no transfer"}):`);
      print.line(canonicalJson(rewardsEpochDraft(input, plan.payouts.length ? "<the transfer's id>" : null)));
      print.line(`dry run: nothing sent. With --send: ${plan.payouts.length ? `one transfer (memo "${memo}") and ` : ""}one message on ${hashscanTopicUrl(skillsTopic as string)}`);
      return 0;
    }

    // --send: the last checks against paying a window twice, then the transfer, then the message
    const paidAlready = await chain.transferWithMemo(platform, memo, window.from);
    if (paidAlready) throw new Refused(`epoch ${window.epoch} was already paid (${hashscanTransactionUrl(paidAlready)}) but its message is not on the topic: nothing sent; post the message by hand from that transfer`);
    const again = nextWindow({ messages: await chain.topicMessages(skillsTopic as string), platform, now });
    if (again.epoch !== window.epoch || again.from !== window.from) throw new Refused("the skills topic moved while planning (another epoch was written): nothing sent; run again");
    if (plan.payouts.length > 0 && balance < plan.pool.paid) throw new Refused("internal: the payouts exceed the balance");

    writer = (deps.writer ?? hieroRewardsWriter)(env, platform, key as LoadedKey);
    let transferTxId: string | null = null;
    if (plan.payouts.length > 0) {
      ({ txId: transferTxId } = await writer.transfer({ tokenId, from: platform, payouts: plan.payouts, memo }));
      print.line(`transfer: ${hashscanTransactionUrl(transferTxId)}`);
    } else print.line("nothing to pay: no transfer");
    const bytes = encodeRewardsEpoch(rewardsEpochMessage({ ...input, transferTxId }));
    const posted = await writer.submit(skillsTopic as string, bytes);
    print.line(`rewards-epoch ${window.epoch}: sequence ${posted.sequenceNumber} on ${hashscanTopicUrl(skillsTopic as string)} (${hashscanTransactionUrl(posted.txId)})`);
    return 0;
  } catch (error) {
    print.error(`rewards-epoch: ${error instanceof Error ? error.message : "failed"}`);
    return 1;
  } finally {
    writer?.close();
  }
}

/** The real writer: a Hedera testnet client paid by the platform account (fee cap of the ops clients). */
export function hieroRewardsWriter(_env: Env, platform: string, key: LoadedKey): RewardsWriter {
  let client: Client | null = null;
  const get = (): Client => (client ??= testnetClient(platform, key));
  return {
    async transfer({ tokenId, from, payouts, memo }) {
      const total = payouts.reduce((s, p) => s + p.amount, 0n);
      if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new HederaStepError("payout transfer: amount too large");
      const tx = new TransferTransaction().setTransactionMemo(memo).addTokenTransfer(TokenId.fromString(tokenId), AccountId.fromString(from), -Number(total));
      for (const p of payouts) tx.addTokenTransfer(TokenId.fromString(tokenId), AccountId.fromString(p.account), Number(p.amount));
      try {
        const response = await tx.execute(get());
        const receipt = await response.getReceipt(get());
        if (receipt.status !== Status.Success) throw new HederaStepError(`payout transfer: ${receipt.status.toString()}`);
        return { txId: toDashTransactionId(response.transactionId.toString()) };
      } catch (error) {
        if (error instanceof HederaStepError) throw error;
        throw new HederaStepError(`payout transfer failed: ${safeReason(error)}`);
      }
    },
    submit: (topicId, bytes) => submitTopicMessage(get(), topicId, bytes),
    close: () => client?.close(),
  };
}
