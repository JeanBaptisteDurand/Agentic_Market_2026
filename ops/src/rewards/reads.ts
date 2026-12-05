/**
 * What an epoch reads from Hedera (read-only): the mirror node and the JSON-RPC relay. Behind one
 * interface (`RewardsChain`) so the gathering is tested offline with fakes; `hederaRewardsChain`
 * is the real one.
 */
import {
  HEDERA_TESTNET,
  JournalMessageSchema,
  assembleChunks,
  createJsonRpcClient,
  createMirrorNodeClient,
  decodeHcsMessage,
  fromLongZeroAddress,
  isConsensusTimestamp,
  isEntityId,
  isTransactionId,
  toDashTransactionId,
  type RelayEndpoint,
} from "@am/sdk";
import { decodeEventLog, decodeFunctionResult, encodeFunctionData, type Abi, type Hex } from "viem";
import { z } from "zod";
import agentVaultAbiJson from "../../../contracts/abi/AgentVault.json" with { type: "json" };
import agentVaultFactoryAbiJson from "../../../contracts/abi/AgentVaultFactory.json" with { type: "json" };
import enclaveRegistryAbiJson from "../../../contracts/abi/EnclaveRegistry.json" with { type: "json" };
import receiptVotesAbiJson from "../../../contracts/abi/ReceiptVotes.json" with { type: "json" };
import { mirrorNodeUrl, setting, type Env } from "../env.ts";
import { SKILL_REGISTRY_ABI, SKILL_STATUS } from "../skills.ts";
import { countPaidCalls, revenueLines, settledLines, type RevenueLine, type Settlement } from "./calls.ts";
import type { SkillFacts, SkillStatusName } from "./epoch.ts";
import type { TopicMessage } from "./message.ts";
import { templateFacts, type RegisteredAgent, type TemplateCreator, type TemplateEvidence, type TemplateFacts } from "./templates.ts";

const ENCLAVE_REGISTRY_ABI = enclaveRegistryAbiJson as unknown as Abi;
const RECEIPT_VOTES_ABI = receiptVotesAbiJson as unknown as Abi;
const AGENT_VAULT_ABI = agentVaultAbiJson as unknown as Abi;
const AGENT_VAULT_FACTORY_ABI = agentVaultFactoryAbiJson as unknown as Abi;
const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

export type Tally = { votes: bigint; totalWeight: bigint; weightedRatingSum: bigint };

/** The reads of an epoch. Every method is read-only. */
export interface RewardsChain {
  chainId(): Promise<number>;
  /** An account's balance of a token, base units (0 when not associated). */
  tokenBalance(account: string, tokenId: string): Promise<bigint>;
  /** True when the account can receive the token now (associated, or automatic associations left). */
  canReceive(account: string, tokenId: string): Promise<boolean>;
  /** Every skill id ever published on `SkillRegistry` (its `SkillPublished` events). */
  skillIds(): Promise<string[]>;
  /** `SkillRegistry.latest(id)`: the latest version, its status and the version's creator. */
  latest(id: string): Promise<{ version: string; status: SkillStatusName }>;
  /** `SkillRegistry.creatorOf(keyOf(id))`, lowercase (the current owner of the id). */
  creatorOf(id: string): Promise<string>;
  /** `ReceiptVotes.tallyOf(id)`, summed over the deployment and every `previous` one. */
  tally(id: string): Promise<Tally>;
  /** The `0.0.x` of an EVM address (alias or long-zero), null when none. */
  accountOf(address: string): Promise<string | null>;
  /** The machine keys `EnclaveRegistry` ever admitted for `role` (`skill:<id>`), lowercase. */
  admittedKeys(role: string): Promise<string[]>;
  /** The machine's ledger topic: the first topic its account created and paid for; null when none. */
  ledgerTopicOf(account: string): Promise<string | null>;
  /** Every message of a topic from `from` (inclusive) on, chunks joined, in order. */
  topicMessages(topicId: string, from?: string): Promise<TopicMessage[]>;
  /** One transaction's Circle USDC movements; null when the mirror node does not have it. */
  settlement(txId: string, tokenId: string): Promise<Settlement | null>;
  /** The id of a successful transaction the account paid for with exactly this memo, since `from`; null when none. */
  transferWithMemo(account: string, memo: string, from: string): Promise<string | null>;
  /** Every vault `AgentVaultFactory` created (`VaultCreated`), addresses lowercase. */
  vaults(): Promise<Array<{ vault: string; owner: string }>>;
  /** A vault's `AgentRegistered` events (agent, host, template hash), lowercase. */
  agentRegistrations(vault: string): Promise<Array<{ agent: string; host: string; templateHash: string }>>;
  /** `EnclaveRegistry.isAdmitted(key, role)` now. */
  isAdmitted(key: string, role: string): Promise<boolean>;
}

/** What the plan shows besides the rule's inputs: the machines and lines behind each skill's count. */
export type SkillEvidence = { id: string; machines: Array<{ key: string; account: string | null; ledgerTopic: string | null }>; revenueLines: number; unsettled: number; selfPaid: number };

/** Reads every skill's facts for the window (rule v1's inputs). */
export async function gatherSkillFacts(chain: RewardsChain, window: { from: string; to: string }, tokenId: string): Promise<{ skills: SkillFacts[]; evidence: SkillEvidence[] }> {
  const ids = [...new Set(await chain.skillIds())].sort();
  const skills: SkillFacts[] = [];
  const evidence: SkillEvidence[] = [];
  for (const id of ids) {
    const latest = await chain.latest(id);
    const creator = (await chain.creatorOf(id)).toLowerCase();
    const creatorAccount = creator === ZERO_ADDRESS ? null : await chain.accountOf(creator);
    const tally = await chain.tally(id);
    const machines: SkillEvidence["machines"] = [];
    const lines: RevenueLine[] = [];
    for (const key of await chain.admittedKeys(`skill:${id}`)) {
      const account = await chain.accountOf(key);
      const ledgerTopic = account ? await chain.ledgerTopicOf(account) : null;
      machines.push({ key, account, ledgerTopic });
      if (!account || !ledgerTopic) continue;
      lines.push(...revenueLines(await chain.topicMessages(ledgerTopic, window.from), account, window));
    }
    const settlements = new Map<string, Settlement | null>();
    for (const txId of new Set(lines.map((l) => l.txId))) settlements.set(txId, await chain.settlement(txId, tokenId));
    const count = countPaidCalls(lines, settlements, creatorAccount);
    skills.push({
      id,
      version: latest.version,
      status: latest.status,
      creator,
      creatorAccount,
      creatorCanReceive: creatorAccount !== null ? await chain.canReceive(creatorAccount, tokenId) : false,
      votes: tally.votes,
      averageRatingX100: tally.totalWeight === 0n ? 0n : (tally.weightedRatingSum * 100n) / tally.totalWeight,
      paidCalls: count.paidCalls,
    });
    evidence.push({ id, machines, revenueLines: lines.length, unsettled: count.unsettled, selfPaid: count.selfPaid });
  }
  return { skills, evidence };
}

/** What the plan shows of the gateway's books: its machines and its revenue lines in the window. */
export type GatewayEvidence = { machines: Array<{ key: string; account: string | null; ledgerTopic: string | null }>; revenueLines: number; unsettled: number };

/**
 * Reads every agent template's facts for the window (rule v2's inputs): the vaults of the factory,
 * their registered agents (template hash, host), the hosts admitted now for `fleet-host`, each
 * agent's journal (its AI decisions' receipts), and the gateway's settled revenue lines.
 */
export async function gatherTemplateFacts(
  chain: RewardsChain,
  window: { from: string; to: string },
  tokenId: string,
  list: readonly TemplateCreator[],
): Promise<{ templates: TemplateFacts[]; evidence: TemplateEvidence[]; gateway: GatewayEvidence }> {
  // the gateway's revenue lines in the window, settled (every machine ever admitted for inference)
  const gateway: GatewayEvidence = { machines: [], revenueLines: 0, unsettled: 0 };
  const lines: RevenueLine[] = [];
  for (const key of await chain.admittedKeys("inference")) {
    const account = await chain.accountOf(key);
    const ledgerTopic = account ? await chain.ledgerTopicOf(account) : null;
    gateway.machines.push({ key, account, ledgerTopic });
    if (!account || !ledgerTopic) continue;
    lines.push(...revenueLines(await chain.topicMessages(ledgerTopic, window.from), account, window));
  }
  const settlements = new Map<string, Settlement | null>();
  for (const txId of new Set(lines.map((l) => l.txId))) settlements.set(txId, await chain.settlement(txId, tokenId));
  const { settled, unsettled } = settledLines(lines, settlements);
  gateway.revenueLines = lines.length;
  gateway.unsettled = unsettled;

  // the agents registered on the factory's vaults, with their journals
  const agents: RegisteredAgent[] = [];
  const hosts = new Set<string>();
  for (const { vault, owner } of await chain.vaults()) {
    const registrations = await chain.agentRegistrations(vault);
    if (registrations.length === 0) continue;
    const ownerAccount = await chain.accountOf(owner);
    for (const r of registrations) {
      hosts.add(r.host);
      const account = await chain.accountOf(r.agent);
      const journal = account ? await chain.ledgerTopicOf(account) : null; // its first topic is its journal
      const aiReceipts = new Set<string>();
      let bornTemplate: string | null = null;
      if (account && journal) {
        for (const m of await chain.topicMessages(journal)) {
          if (m.payerAccountId !== account) continue;
          const d = decodeHcsMessage(JournalMessageSchema, m.bytes);
          if (!d.ok) continue;
          if (d.message.type === "born" && bornTemplate === null) bornTemplate = d.message.template;
          if (d.message.type === "decision" && d.message.aiModel && d.message.aiReceiptHash) aiReceipts.add(d.message.aiReceiptHash.toLowerCase());
        }
      }
      agents.push({ agent: r.agent, account, host: r.host, templateHash: r.templateHash, ownerAccount, aiReceipts, bornTemplate });
    }
  }
  const admittedNow = new Set<string>();
  for (const h of hosts) if (await chain.isAdmitted(h, "fleet-host")) admittedNow.add(h);
  const canReceive = new Map<string, boolean>();
  for (const e of list) if (e.creator !== null && !canReceive.has(e.creator)) canReceive.set(e.creator, await chain.canReceive(e.creator, tokenId));
  const { templates, evidence } = templateFacts({ list, agents, admittedNow, settledGatewayLines: settled, canReceive });
  return { templates, evidence, gateway };
}

// ------------------------------------------------------------------ the real reads

function relaysOf(env: Env): RelayEndpoint[] {
  const relays: RelayEndpoint[] = [{ url: setting(env, "HEDERA_JSON_RPC_URL") ?? HEDERA_TESTNET.hashioUrl, label: "primary relay" }];
  const backup = setting(env, "HEDERA_JSON_RPC_BACKUP_URL");
  if (backup) relays.push({ url: backup, label: "backup relay" });
  relays.push({ url: setting(env, "HEDERA_JSON_RPC_LAST_RESORT_URL") ?? HEDERA_TESTNET.thirdwebUrl, label: "last-resort relay" });
  return relays;
}

const TransactionsSchema = z.object({
  transactions: z.array(
    z.object({
      transaction_id: z.string(),
      result: z.string(),
      name: z.string().optional(),
      entity_id: z.string().nullable().optional(),
      consensus_timestamp: z.string().optional(),
      memo_base64: z.string().nullable().optional(),
      token_transfers: z
        .array(z.object({ token_id: z.string(), account: z.string(), amount: z.union([z.number(), z.string()]) }))
        .nullable()
        .optional(),
    }),
  ),
  links: z.object({ next: z.string().nullable().optional() }).optional(),
});

const AccountSchema = z.object({ max_automatic_token_associations: z.number().int().optional() });

const RawMessagesSchema = z.object({
  messages: z.array(
    z.object({
      consensus_timestamp: z.string(),
      sequence_number: z.number(),
      message: z.string(),
      payer_account_id: z.string(),
      chunk_info: z
        .object({
          number: z.number(),
          total: z.number(),
          initial_transaction_id: z.object({ account_id: z.string(), transaction_valid_start: z.string(), nonce: z.number().optional(), scheduled: z.boolean().optional() }),
        })
        .nullable()
        .optional(),
    }),
  ),
  links: z.object({ next: z.string().nullable().optional() }).optional(),
});

/** The contracts an epoch reads. */
export type RewardsContracts = { skillRegistry: string; receiptVotes: string; enclaveRegistry: string; agentVaultFactory: string };

/** How many mirror node pages one read may follow (100 rows each). */
const MAX_PAGES = 50;

/** The real reads: the mirror node of the environment and the relays (testnet; nothing is signed). */
export function hederaRewardsChain(env: Env, contracts: RewardsContracts, fetchFn?: (url: string, init?: RequestInit) => Promise<Response>): RewardsChain {
  const mirror = createMirrorNodeClient({ baseUrl: mirrorNodeUrl(env), ...(fetchFn ? { fetch: fetchFn } : {}) });
  const rpc = createJsonRpcClient({ relays: relaysOf(env), ...(fetchFn ? { fetch: fetchFn } : {}) });
  const call = async (abi: Abi, to: string, functionName: string, args: readonly unknown[]): Promise<unknown> => {
    const data = encodeFunctionData({ abi, functionName, args } as Parameters<typeof encodeFunctionData>[0]);
    const result = await rpc.ethCall({ to, data });
    return decodeFunctionResult({ abi, functionName, data: result } as Parameters<typeof decodeFunctionResult>[0]);
  };
  /** Follows `links.next` (a path on the mirror node). */
  const pages = async function* <T extends { links?: { next?: string | null | undefined } | undefined }>(first: string, schema: z.ZodType<T>): AsyncGenerator<T> {
    let path: string | null = first;
    for (let i = 0; path !== null && i < MAX_PAGES; i++) {
      const json = await mirror.getJson(path);
      if (json === null) return;
      const page = schema.parse(json);
      yield page;
      path = page.links?.next ?? null;
    }
  };
  const decodeLogs = async (contract: string, abi: Abi, name: string): Promise<Array<Record<string, unknown>>> => {
    // every log, decoded and filtered here: the mirror node refuses a topic0 filter without a bounded timestamp range (HTTP 400)
    const logs = await mirror.getContractLogs(contract, { maxPages: MAX_PAGES });
    const out: Array<Record<string, unknown>> = [];
    for (const l of logs) {
      try {
        const d = decodeEventLog({ abi, data: l.data as Hex, topics: l.topics as [Hex, ...Hex[]] });
        if (d.eventName === name) out.push(d.args as unknown as Record<string, unknown>);
      } catch {
        // a log the ABI does not read: skipped
      }
    }
    return out;
  };

  return {
    chainId: () => rpc.chainId(),
    tokenBalance: async (account, tokenId) => (await mirror.getTokenBalance(account, tokenId)) ?? 0n,
    canReceive: async (account, tokenId) => {
      if ((await mirror.getTokenBalance(account, tokenId)) !== null) return true;
      const json = await mirror.getJson(`/api/v1/accounts/${account}?transactions=false`);
      const max = json === null ? undefined : AccountSchema.parse(json).max_automatic_token_associations;
      // -1: unlimited automatic associations; above 0: some may be left (the transfer fails as a whole otherwise, nothing paid)
      return max !== undefined && (max === -1 || max > 0);
    },
    skillIds: async () => {
      const args = await decodeLogs(contracts.skillRegistry, SKILL_REGISTRY_ABI, "SkillPublished");
      return args.map((a) => String((a["publication"] as { id?: unknown } | undefined)?.id ?? "")).filter((id) => id !== "");
    },
    latest: async (id) => {
      const [version, skill] = (await call(SKILL_REGISTRY_ABI, contracts.skillRegistry, "latest", [id])) as [string, { status: number }];
      return { version, status: (SKILL_STATUS[Number(skill.status)] ?? "none") as SkillStatusName };
    },
    creatorOf: async (id) => {
      const key = await call(SKILL_REGISTRY_ABI, contracts.skillRegistry, "keyOf", [id]);
      return String(await call(SKILL_REGISTRY_ABI, contracts.skillRegistry, "creatorOf", [key])).toLowerCase();
    },
    tally: async (id) => {
      const sum: Tally = { votes: 0n, totalWeight: 0n, weightedRatingSum: 0n };
      let at = contracts.receiptVotes;
      for (let hops = 0; hops < 16 && at.toLowerCase() !== ZERO_ADDRESS; hops++) {
        const t = (await call(RECEIPT_VOTES_ABI, at, "tallyOf", [id])) as { votes: bigint; totalWeight: bigint; weightedRatingSum: bigint };
        sum.votes += BigInt(t.votes);
        sum.totalWeight += BigInt(t.totalWeight);
        sum.weightedRatingSum += BigInt(t.weightedRatingSum);
        at = String(await call(RECEIPT_VOTES_ABI, at, "previous", []));
      }
      return sum;
    },
    accountOf: async (address) => {
      const longZero = fromLongZeroAddress(address);
      if (longZero !== null) return longZero;
      const a = await mirror.getAccount(address.toLowerCase());
      return a && !a.deleted ? a.account : null;
    },
    admittedKeys: async (role) => {
      const args = await decodeLogs(contracts.enclaveRegistry, ENCLAVE_REGISTRY_ABI, "EnclaveAdmitted");
      return [...new Set(args.filter((a) => a["role"] === role).map((a) => String(a["key"]).toLowerCase()))];
    },
    ledgerTopicOf: async (account) => {
      if (!isEntityId(account)) return null;
      for await (const page of pages(`/api/v1/transactions?account.id=${account}&transactiontype=CONSENSUSCREATETOPIC&result=success&order=asc&limit=25`, TransactionsSchema)) {
        for (const t of page.transactions) {
          // paid by the account itself: its transaction id starts with it
          if (t.result === "SUCCESS" && t.transaction_id.startsWith(`${account}-`) && t.entity_id && isEntityId(t.entity_id)) return t.entity_id;
        }
      }
      return null;
    },
    topicMessages: async (topicId, from) => {
      const raw: z.output<typeof RawMessagesSchema>["messages"] = [];
      const start = from && isConsensusTimestamp(from) ? `&timestamp=gte:${from}` : "";
      for await (const page of pages(`/api/v1/topics/${topicId}/messages?order=asc&limit=100${start}`, RawMessagesSchema)) raw.push(...page.messages);
      return assembleChunks(raw).messages.map((m) => ({ sequenceNumber: m.sequenceNumber, consensusTimestamp: m.consensusTimestamp, payerAccountId: m.payerAccountId, bytes: m.bytes }));
    },
    settlement: async (txId, tokenId) => {
      if (!isTransactionId(txId)) return null;
      const json = await mirror.getJson(`/api/v1/transactions/${toDashTransactionId(txId)}`);
      if (json === null) return null;
      const parsed = TransactionsSchema.parse(json);
      if (parsed.transactions.length === 0) return null;
      const credited = new Map<string, bigint>();
      const debited = new Map<string, bigint>();
      let success = false;
      for (const t of parsed.transactions) {
        if (t.result !== "SUCCESS") continue;
        success = true;
        for (const tr of t.token_transfers ?? []) {
          if (tr.token_id !== tokenId) continue;
          const amount = BigInt(tr.amount);
          if (amount > 0n) credited.set(tr.account, (credited.get(tr.account) ?? 0n) + amount);
          else if (amount < 0n) debited.set(tr.account, (debited.get(tr.account) ?? 0n) - amount);
        }
      }
      return { success, credited, debited };
    },
    transferWithMemo: async (account, memo, from) => {
      const start = isConsensusTimestamp(from) ? `&timestamp=gte:${from}` : "";
      for await (const page of pages(`/api/v1/transactions?account.id=${account}&transactiontype=CRYPTOTRANSFER&result=success&order=asc&limit=100${start}`, TransactionsSchema)) {
        for (const t of page.transactions) {
          if (!t.transaction_id.startsWith(`${account}-`) || !t.memo_base64) continue;
          if (Buffer.from(t.memo_base64, "base64").toString("utf8") === memo) return t.transaction_id;
        }
      }
      return null;
    },
    vaults: async () => {
      const args = await decodeLogs(contracts.agentVaultFactory, AGENT_VAULT_FACTORY_ABI, "VaultCreated");
      return args.map((a) => ({ vault: String(a["vault"]).toLowerCase(), owner: String(a["owner"]).toLowerCase() }));
    },
    agentRegistrations: async (vault) => {
      const args = await decodeLogs(vault, AGENT_VAULT_ABI, "AgentRegistered");
      return args.map((a) => ({ agent: String(a["agent"]).toLowerCase(), host: String(a["host"]).toLowerCase(), templateHash: String(a["templateHash"]).toLowerCase() }));
    },
    isAdmitted: async (key, role) => Boolean(await call(ENCLAVE_REGISTRY_ABI, contracts.enclaveRegistry, "isAdmitted", [key, role])),
  };
}
