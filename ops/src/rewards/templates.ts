/**
 * The creators' pool, rule v2 (docs/tokenomics.md § 2 and § 3): rule v1 for the skills, unchanged,
 * on the skills' part of the pool; the agent templates on the rest. Pure functions, no I/O.
 *
 * - **Split**: templates' part = pool × templateShareBps / 10 000 (rounded down); skills' part =
 *   pool − templates' part. A part nobody earns stays in the platform account: it is never handed to
 *   the other group.
 * - **A template is validated** when an agent of it was registered on its `AgentVault` by a fleet
 *   host key that `EnclaveRegistry` admits now for `fleet-host` (`AgentRegistered.host`, checked by
 *   the vault at registration and again now): the recipe ships in an admitted host image today.
 * - **A template is used** by its agents' paid AI decisions in the window: a `decision` in the
 *   agent's journal with an AI model and a gateway receipt, whose receipt the gateway's ledger shows
 *   as a settled `revenue` line paid by that agent. Agents whose vault owner is the template's
 *   creator do not count (a creator's own use, like a skill creator's own calls).
 * - **Weight**: paid AI decisions in the window. **Share**: templates' part × weight / total weight.
 * - **Creator**: the account the public list (`deployments/template-creators.hedera-testnet.json`,
 *   reviewed by our admins) gives for the template; none when it is not listed. Ours, none, or an
 *   account that cannot hold Circle USDC: share shown, kept in the pool, never paid.
 */
import { readFileSync } from "node:fs";
import { isEntityId, templateHash } from "@am/sdk";
import { keccak256, type Hex } from "viem";
import {
  BPS,
  RewardsRuleError,
  compareEntityIds,
  payeeExclusion,
  planSkills,
  poolAmount,
  sumPayouts,
  type EpochPlan,
  type PoolSettings,
  type SkillFacts,
  type SkillLine,
} from "./epoch.ts";
import type { RevenueLine } from "./calls.ts";

export const REWARDS_RULE_V2 = "v2";

/** The public list of template creators, next to the deployment. */
export const DEFAULT_TEMPLATE_CREATORS_FILE = "deployments/template-creators.hedera-testnet.json";

/** Why a template is not paid this epoch (the order of the checks is the order of this list). */
export const TEMPLATE_EXCLUSION_REASONS = ["not-validated", "no-paid-decision", "ours", "no-creator-account", "usdc-not-receivable"] as const;
export type TemplateExclusionReason = (typeof TEMPLATE_EXCLUSION_REASONS)[number];

/** What an epoch knows of one agent template (read from Hedera and the public list). */
export type TemplateFacts = {
  /** The template id (`smart-dca-plus`); null when no list entry nor journal names its hash. */
  id: string | null;
  /** keccak256 of the id, as `AgentRegistered.templateHash`, lowercase. */
  templateHash: string;
  /** The creator's `0.0.x` from the public list; null when the template is not listed. */
  creatorAccount: string | null;
  creatorCanReceive: boolean;
  /** A fleet host key admitted now that registered an agent of it (lowercase); null: not validated. */
  validatedBy: string | null;
  /** Its agents registered on a vault (any host). */
  agents: number;
  /** Paid AI decisions of its agents in the window, the creator's own agents left out. */
  paidDecisions: number;
};

export type TemplateLine = TemplateFacts & {
  weight: bigint;
  share: bigint;
  recipient: string | null;
  excluded: TemplateExclusionReason | null;
  note: string | null;
};

export type PoolSettingsV2 = PoolSettings & {
  /** The templates' part of the pool, basis points (3000 = 0.3); the rest is the skills'. */
  templateShareBps: number;
};

export type EpochInputV2 = {
  platformBalance: bigint;
  settings: PoolSettingsV2;
  skills: readonly SkillFacts[];
  templates: readonly TemplateFacts[];
  ours: ReadonlyMap<string, string>;
};

export type EpochPlanV2 = {
  pool: EpochPlan["pool"] & { templateShareBps: number; skillsAmount: bigint; templatesAmount: bigint };
  skills: SkillLine[];
  templates: TemplateLine[];
  /** Skills and templates summed per account, ascending: exactly the credits of the transfer. */
  payouts: EpochPlan["payouts"];
};

/** Splits a pool: the templates' part rounded down, the skills' part the rest. */
export function splitPool(amount: bigint, templateShareBps: number): { skillsAmount: bigint; templatesAmount: bigint } {
  if (!Number.isInteger(templateShareBps) || templateShareBps < 0 || templateShareBps > BPS) throw new RewardsRuleError("template share out of range");
  const templatesAmount = (amount * BigInt(templateShareBps)) / BigInt(BPS);
  return { skillsAmount: amount - templatesAmount, templatesAmount };
}

const sortKey = (t: TemplateFacts): string => t.id ?? `~${t.templateHash}`;

/** The template lines for the templates' part (pure, sorted by id, unnamed hashes last). */
export function planTemplates(amount: bigint, templates: readonly TemplateFacts[], ours: ReadonlyMap<string, string>): TemplateLine[] {
  const seen = new Set<string>();
  for (const t of templates) {
    if (!/^0x[0-9a-f]{64}$/.test(t.templateHash)) throw new RewardsRuleError(`template ${t.id ?? t.templateHash}: bad template hash`);
    if (seen.has(t.templateHash)) throw new RewardsRuleError(`template ${t.id ?? t.templateHash} listed twice`);
    seen.add(t.templateHash);
    if (t.id !== null && templateHash(t.id).toLowerCase() !== t.templateHash) throw new RewardsRuleError(`template ${t.id}: its hash is not keccak256 of its id`);
    if (!Number.isInteger(t.paidDecisions) || t.paidDecisions < 0 || !Number.isInteger(t.agents) || t.agents < 0) throw new RewardsRuleError(`template ${t.id ?? t.templateHash}: bad count`);
    if (t.creatorAccount !== null && !isEntityId(t.creatorAccount)) throw new RewardsRuleError(`template ${t.id ?? t.templateHash}: bad creator account`);
  }
  const sorted = [...templates].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  const weighted = sorted.map((t) => {
    const excluded: TemplateExclusionReason | null = t.validatedBy === null ? "not-validated" : t.paidDecisions <= 0 ? "no-paid-decision" : null;
    return { t, excluded, weight: excluded === null ? BigInt(t.paidDecisions) : 0n };
  });
  const total = weighted.reduce((sum, w) => sum + w.weight, 0n);
  return weighted.map(({ t, excluded, weight }) => {
    const share = total > 0n && weight > 0n ? (amount * weight) / total : 0n;
    const payee = excluded === null ? payeeExclusion(t.creatorAccount, t.creatorCanReceive, ours) : { reason: excluded, note: null };
    return { ...t, weight, share, recipient: payee.reason === null && share > 0n ? t.creatorAccount : null, excluded: payee.reason, note: payee.note };
  });
}

/** Rule v2: the plan of one epoch (pure, deterministic). */
export function planEpochV2(input: EpochInputV2): EpochPlanV2 {
  const amount = poolAmount(input.platformBalance, input.settings);
  const { skillsAmount, templatesAmount } = splitPool(amount, input.settings.templateShareBps);
  const skills = planSkills(skillsAmount, input.skills, input.ours);
  const templates = planTemplates(templatesAmount, input.templates, input.ours);
  if (skills.reduce((s, l) => s + (l.recipient ? l.share : 0n), 0n) > skillsAmount) throw new RewardsRuleError("internal: skills paid more than their part");
  if (templates.reduce((s, l) => s + (l.recipient ? l.share : 0n), 0n) > templatesAmount) throw new RewardsRuleError("internal: templates paid more than their part");
  const payouts = sumPayouts([...skills, ...templates]);
  const paid = payouts.reduce((sum, p) => sum + p.amount, 0n);
  if (paid > amount) throw new RewardsRuleError("internal: paid more than the pool");
  const s = input.settings;
  return {
    pool: { balance: input.platformBalance, reserve: s.reserve, shareBps: s.shareBps, cap: s.cap, templateShareBps: s.templateShareBps, amount, skillsAmount, templatesAmount, paid, remainder: amount - paid },
    skills,
    templates,
    payouts,
  };
}

// ------------------------------------------------------------------ the public list

export type TemplateCreator = { id: string; creator: string | null; recipe: string; reviewed: string };

export type TemplateCreatorsList = {
  templates: TemplateCreator[];
  /** keccak256 of the file's exact bytes (recorded in the epoch message). */
  hash: Hex;
};

/** Reads and checks the public list of template creators (refuses a malformed or duplicate entry). */
export function readTemplateCreators(path: string): TemplateCreatorsList {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new RewardsRuleError(`cannot read the template creators list ${path}`);
  }
  return parseTemplateCreators(new Uint8Array(bytes), path);
}

export function parseTemplateCreators(bytes: Uint8Array, label = "the template creators list"): TemplateCreatorsList {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new RewardsRuleError(`${label} is not JSON`);
  }
  const doc = raw as { network?: unknown; templates?: unknown };
  if (typeof raw !== "object" || raw === null || doc.network !== "hedera-testnet" || !Array.isArray(doc.templates)) {
    throw new RewardsRuleError(`${label}: expected { "network": "hedera-testnet", "templates": [...] }`);
  }
  const ids = new Set<string>();
  const templates: TemplateCreator[] = doc.templates.map((e: unknown, i: number) => {
    const entry = e as Record<string, unknown>;
    const where = `${label}, entry ${i + 1}`;
    if (typeof e !== "object" || e === null) throw new RewardsRuleError(`${where}: not an object`);
    const id = entry["id"];
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(id)) throw new RewardsRuleError(`${where}: bad template id`);
    if (ids.has(id)) throw new RewardsRuleError(`${where}: ${id} listed twice`);
    ids.add(id);
    const creator = entry["creator"];
    if (creator !== null && !(typeof creator === "string" && isEntityId(creator))) throw new RewardsRuleError(`${where}: creator must be a 0.0.x account or null`);
    const recipe = entry["recipe"];
    const reviewed = entry["reviewed"];
    if (typeof recipe !== "string" || recipe.length === 0) throw new RewardsRuleError(`${where}: recipe must name the recipe's file`);
    if (typeof reviewed !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(reviewed)) throw new RewardsRuleError(`${where}: reviewed must be a date (YYYY-MM-DD)`);
    return { id, creator: creator as string | null, recipe, reviewed };
  });
  return { templates, hash: keccak256(bytes) };
}

// ------------------------------------------------------------------ paid AI decisions

/** One agent registered on a vault (`AgentRegistered`), resolved to accounts. */
export type RegisteredAgent = {
  /** The agent key's address, lowercase. */
  agent: string;
  account: string | null;
  /** The fleet host key that signed its birth certificate, lowercase. */
  host: string;
  templateHash: string;
  /** The vault owner's account (its spending is the owner's, I12); null when unknown. */
  ownerAccount: string | null;
  /** The receipt hashes of the AI decisions in its journal (lowercase), the journal's `born` template id if any. */
  aiReceipts: ReadonlySet<string>;
  bornTemplate: string | null;
};

export type DecisionCount = { paidDecisions: number; selfUse: number; notInJournal: number };

/**
 * Paid AI decisions of one template's agents among the gateway's settled revenue lines (already in
 * the window): a line counts when its payer is one of the agents and its receipt is an AI decision
 * of that agent's journal, each receipt once; agents owned by the template's creator are `selfUse`.
 */
export function countPaidDecisions(agents: readonly RegisteredAgent[], settledGatewayLines: readonly RevenueLine[], creatorAccount: string | null): DecisionCount {
  const byAccount = new Map<string, RegisteredAgent>();
  for (const a of agents) if (a.account !== null) byAccount.set(a.account, a);
  const counted = new Set<string>();
  let paidDecisions = 0;
  let selfUse = 0;
  let notInJournal = 0;
  for (const l of settledGatewayLines) {
    const agent = byAccount.get(l.payer);
    if (!agent) continue;
    if (l.receiptHash === null || !agent.aiReceipts.has(l.receiptHash)) {
      notInJournal++;
      continue;
    }
    if (counted.has(l.receiptHash)) continue;
    counted.add(l.receiptHash);
    if (creatorAccount !== null && (agent.ownerAccount === creatorAccount || agent.account === creatorAccount)) selfUse++;
    else paidDecisions++;
  }
  return { paidDecisions, selfUse, notInJournal };
}

export type TemplateEvidence = { templateHash: string; id: string | null; agents: string[]; hosts: string[]; selfUse: number; notInJournal: number };

/**
 * Every template of the epoch: the listed ones and the ones some registered agent uses, with their
 * facts. `admittedNow` tells which host keys `EnclaveRegistry` admits now for `fleet-host`.
 */
export function templateFacts(input: {
  list: readonly TemplateCreator[];
  agents: readonly RegisteredAgent[];
  admittedNow: ReadonlySet<string>;
  settledGatewayLines: readonly RevenueLine[];
  canReceive: ReadonlyMap<string, boolean>;
}): { templates: TemplateFacts[]; evidence: TemplateEvidence[] } {
  const byHash = new Map<string, { id: string | null; creator: string | null }>();
  for (const e of input.list) byHash.set(templateHash(e.id).toLowerCase(), { id: e.id, creator: e.creator });
  for (const a of input.agents) {
    if (byHash.has(a.templateHash)) continue;
    // not listed: named by its journal's `born` when that name hashes to the registered hash
    const named = a.bornTemplate !== null && safeTemplateHash(a.bornTemplate) === a.templateHash ? a.bornTemplate : null;
    byHash.set(a.templateHash, { id: named, creator: null });
  }
  const templates: TemplateFacts[] = [];
  const evidence: TemplateEvidence[] = [];
  for (const [hash, { id, creator }] of byHash) {
    const mine = input.agents.filter((a) => a.templateHash === hash);
    const hosts = [...new Set(mine.map((a) => a.host))].sort();
    const validatedBy = hosts.find((h) => input.admittedNow.has(h)) ?? null;
    const count = countPaidDecisions(mine, input.settledGatewayLines, creator);
    templates.push({
      id,
      templateHash: hash,
      creatorAccount: creator,
      creatorCanReceive: creator !== null && (input.canReceive.get(creator) ?? false),
      validatedBy,
      agents: mine.length,
      paidDecisions: count.paidDecisions,
    });
    evidence.push({ templateHash: hash, id, agents: mine.map((a) => a.account ?? a.agent).sort(compareMaybeIds), hosts, selfUse: count.selfUse, notInJournal: count.notInJournal });
  }
  return { templates, evidence };
}

function safeTemplateHash(id: string): string | null {
  try {
    return templateHash(id).toLowerCase();
  } catch {
    return null;
  }
}

function compareMaybeIds(a: string, b: string): number {
  if (isEntityId(a) && isEntityId(b)) return compareEntityIds(a, b);
  return a < b ? -1 : a > b ? 1 : 0;
}
