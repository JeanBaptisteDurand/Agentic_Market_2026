/**
 * The platform's HCS topics (spec S1 § 5, docs/contracts/hcs-messages.md):
 *
 * | Topic | Admin key | Submit key (any one of) | Memo |
 * |---|---|---|---|
 * | `machines` | platform | platform, the machine verifier (route C, `VERIFIER_KEY`) | `<brand>:machines` |
 * | `skills` (HCS-2) | platform | platform | `hcs-2:0:86400` (`SKILLS_TOPIC_MEMO`) |
 * | `verify` | platform | the skill verifier (`services/verifier`, `VERIFIER_PRIVATE_KEY`) | `<brand>:verify` |
 *
 * The platform account pays and is the admin key of all three (it can delete or change them).
 * A topic already in the deployments file is kept: never a second one by mistake.
 */
import { BRAND, SKILLS_TOPIC_MEMO, hashscanTopicUrl } from "@am/sdk";
import type { Deployments } from "@am/sdk";
import { type PublicKeyRef } from "./keys.ts";
import { TOPIC_NAMES, type TopicName } from "./deploymentsFile.ts";

export function topicMemo(name: TopicName): string {
  return name === "skills" ? SKILLS_TOPIC_MEMO : `${BRAND.name}:${name}`;
}

export type TopicKeys = {
  platform: PublicKeyRef | null;
  machineVerifier: PublicKeyRef | null;
  skillVerifier: PublicKeyRef | null;
};

export type TopicPlanItem = {
  name: TopicName;
  memo: string;
  /** `create`, or `keep` when the file already has an id for it. */
  action: "create" | "keep";
  existing: string | null;
  admin: PublicKeyRef | null;
  /** Threshold 1: any one of these keys may submit. */
  submit: PublicKeyRef[];
  /** What is missing to create it (setting names). */
  missing: string[];
};

export type TopicPlan = { items: TopicPlanItem[]; ok: boolean };

export function planTopics(deployments: Deployments, keys: TopicKeys, options: { only?: readonly TopicName[] } = {}): TopicPlan {
  const names = options.only && options.only.length > 0 ? TOPIC_NAMES.filter((n) => options.only!.includes(n)) : TOPIC_NAMES;
  const items = names.map((name): TopicPlanItem => {
    const existing = deployments.topics[name] || null;
    const submit: PublicKeyRef[] = [];
    const missing: string[] = [];
    if (!keys.platform) missing.push("PLATFORM_PRIVATE_KEY");
    if (name === "machines") {
      if (keys.platform) submit.push(keys.platform);
      // optional: without it only the platform key can write the machine proofs and verdicts
      if (keys.machineVerifier) submit.push(keys.machineVerifier);
    } else if (name === "skills") {
      if (keys.platform) submit.push(keys.platform);
    } else {
      if (keys.skillVerifier) submit.push(keys.skillVerifier);
      else missing.push("SKILL_VERIFIER_PUBLIC_KEY or VERIFIER_PRIVATE_KEY");
    }
    return { name, memo: topicMemo(name), action: existing ? "keep" : "create", existing, admin: keys.platform, submit: dedupe(submit), missing: existing ? [] : missing };
  });
  return { items, ok: items.every((i) => i.missing.length === 0) };
}

function dedupe(keys: PublicKeyRef[]): PublicKeyRef[] {
  const seen = new Set<string>();
  return keys.filter((k) => (seen.has(k.publicKey) ? false : (seen.add(k.publicKey), true)));
}

/** Lines that describe the plan: setting names and public keys only (public data). */
export function describeTopicPlan(plan: TopicPlan): string[] {
  const lines: string[] = [];
  for (const item of plan.items) {
    if (item.action === "keep") {
      lines.push(`${item.name}: keep ${item.existing} (already in the deployments file)`);
      continue;
    }
    lines.push(`${item.name}: create, memo "${item.memo}"`);
    lines.push(`  admin key: ${item.admin ? `${item.admin.label} (from ${item.admin.source})` : "missing"}`);
    lines.push(`  submit key (any one of): ${item.submit.length ? item.submit.map((k) => `${k.label} (from ${k.source})`).join(", ") : "missing"}`);
    if (item.missing.length) lines.push(`  missing: ${item.missing.join(", ")}`);
  }
  return lines;
}

/** Creates one topic on Hedera testnet; the real one is `hieroTopicCreator`. */
export interface TopicCreator {
  create(input: { memo: string; adminKey: string; submitKeys: string[] }): Promise<{ topicId: string; txId: string }>;
}

/** A key as the mirror node shows it: `ECDSA_SECP256K1` + the compressed key, or `ProtobufEncoded` + the key list's bytes in hex. */
export type MirrorKey = { type: string; key: string };

/** What the mirror node says about a topic, the fields we check. */
export type MirrorTopic = { memo: string; adminKey: MirrorKey | null; submitKey: MirrorKey | null; deleted: boolean };

/**
 * Whether a mirror node key is exactly our key (one key) or holds each of our keys (a key list,
 * shown protobuf-encoded: each compressed key appears in its bytes).
 */
export function mirrorKeyMatches(actual: MirrorKey, expected: readonly string[]): boolean {
  const key = actual.key.toLowerCase();
  if (expected.length === 1) return actual.type === "ECDSA_SECP256K1" && key === expected[0];
  return actual.type === "ProtobufEncoded" && expected.every((k) => key.includes(k));
}

export interface TopicReader {
  /** null while the mirror node does not know it. */
  get(topicId: string): Promise<MirrorTopic | null>;
}

export type TopicCheck = { name: TopicName; topicId: string; ok: boolean; problems: string[]; link: string };

/** The check after each step: the topic exists on the mirror node, with our memo and keys. */
export async function checkTopic(reader: TopicReader, item: TopicPlanItem, topicId: string, options: { attempts?: number; delayMs?: number } = {}): Promise<TopicCheck> {
  const attempts = options.attempts ?? 12;
  let topic: MirrorTopic | null = null;
  for (let i = 0; i < attempts && topic === null; i++) {
    topic = await reader.get(topicId);
    if (topic === null && i < attempts - 1) await new Promise((r) => setTimeout(r, options.delayMs ?? 5000));
  }
  const problems: string[] = [];
  if (topic === null) problems.push("the mirror node does not know it");
  else {
    if (topic.deleted) problems.push("deleted");
    if (topic.memo !== item.memo) problems.push(`memo is "${topic.memo}", expected "${item.memo}"`);
    if (topic.submitKey === null) problems.push("no submit key: anybody could write");
    else if (item.action === "create" && !mirrorKeyMatches(topic.submitKey, item.submit.map((k) => k.publicKey))) problems.push("the submit key differs from the plan");
    if (topic.adminKey === null) problems.push("no admin key");
    else if (item.action === "create" && item.admin && !mirrorKeyMatches(topic.adminKey, [item.admin.publicKey])) problems.push("the admin key differs from the plan");
  }
  return { name: item.name, topicId, ok: problems.length === 0, problems, link: hashscanTopicUrl(topicId) };
}

export type TopicRunResult = { created: Array<{ name: TopicName; topicId: string; txId: string }>; checks: TopicCheck[] };

/**
 * Creates the planned topics one by one; after each one, writes its id in the deployments file
 * (so a failure later never loses it), then checks it on the mirror node.
 */
export async function runTopics(plan: TopicPlan, deps: { creator: TopicCreator; reader: TopicReader; record: (name: TopicName, topicId: string) => void; onStep?: (text: string) => void; checkOptions?: { attempts?: number; delayMs?: number } }): Promise<TopicRunResult> {
  if (!plan.ok) throw new Error("the plan is incomplete: run with --dry-run to see what is missing");
  const result: TopicRunResult = { created: [], checks: [] };
  for (const item of plan.items) {
    let topicId: string;
    if (item.action === "keep") topicId = item.existing as string;
    else {
      const { topicId: id, txId } = await deps.creator.create({ memo: item.memo, adminKey: item.admin!.publicKey, submitKeys: item.submit.map((k) => k.publicKey) });
      deps.record(item.name, id);
      result.created.push({ name: item.name, topicId: id, txId });
      deps.onStep?.(`${item.name}: created ${id} (transaction ${txId}), written in topics.${item.name}`);
      topicId = id;
    }
    const check = await checkTopic(deps.reader, item, topicId, deps.checkOptions);
    result.checks.push(check);
    deps.onStep?.(`${item.name}: check ${check.ok ? "ok" : `FAILED (${check.problems.join("; ")})`} ${check.link}`);
  }
  return result;
}
