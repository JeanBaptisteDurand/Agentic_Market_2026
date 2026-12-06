// The data of the Sealed skills and Trapped skill tabs of the Proofs page: the indexer's `/api/skills` and
// `/api/skills/<id>` (services/api/src/schemas.ts, `SkillsResponseSchema` and `SkillDetailSchema`), and the fake
// attacker's feed (`/attacker/feed`, services/attacker). Same origin, read and checked without zod (the front stays
// light, like src/data/indexer.ts): an answer that does not have the expected shape is an error, never shown half read
// (the explorer's rule, web/src/api/client.ts). Only the fields the tabs show are kept.
import { ShapeError } from "@/data/indexer";
import { BRAND } from "@/lib/brand";
import { sortSkills } from "@/lib/skillOrder";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
const defaultFetch: FetchLike = (u, i) => fetch(u, i);

/**
 * - `ok`: the data;
 * - `not-deployed`: our contracts are not on Hedera yet (`missing` says which);
 * - `pending`: the indexer is starting, or cannot read the mirror node right now;
 * - `not-found`: no such skill;
 * - `failed`: the indexer cannot be reached, or answered something unexpected.
 */
export type Loaded<T> =
  | { kind: "ok"; data: T }
  | { kind: "not-deployed"; message: string; missing: string[] }
  | { kind: "pending"; message: string }
  | { kind: "not-found"; message: string }
  | { kind: "failed"; message: string };

// ---------------------------------------------------------------- checks

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
function obj(v: unknown, at: string): Obj {
  if (!isObj(v)) throw new ShapeError(`${at}: expected an object`);
  return v;
}
function arr(v: unknown, at: string): unknown[] {
  if (!Array.isArray(v)) throw new ShapeError(`${at}: expected a list`);
  return v;
}
function str(v: unknown, at: string): string {
  if (typeof v !== "string") throw new ShapeError(`${at}: expected a string`);
  return v;
}
const orNull = <T,>(v: unknown, f: (v: unknown, at: string) => T, at: string): T | null => (v === null || v === undefined ? null : f(v, at));
function bool(v: unknown, at: string): boolean {
  if (typeof v !== "boolean") throw new ShapeError(`${at}: expected true or false`);
  return v;
}
function int(v: unknown, at: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new ShapeError(`${at}: expected a whole number`);
  return v;
}
function bps(v: unknown, at: string): number {
  const n = int(v, at);
  if (n > 10_000) throw new ShapeError(`${at}: expected basis points`);
  return n;
}
const AMOUNT = /^\d+(?:\.\d{1,18})?$/;
function amount(v: unknown, at: string): string {
  const s = str(v, at);
  if (!AMOUNT.test(s)) throw new ShapeError(`${at}: expected a decimal amount`);
  return s;
}
const ENTITY = /^0\.0\.\d{1,12}$/;
function entity(v: unknown, at: string): string {
  const s = str(v, at);
  if (!ENTITY.test(s)) throw new ShapeError(`${at}: expected a 0.0.x id`);
  return s;
}
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
function address(v: unknown, at: string): string {
  const s = str(v, at);
  if (!ADDRESS.test(s)) throw new ShapeError(`${at}: expected an address`);
  return s.toLowerCase();
}
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
function bytes32(v: unknown, at: string): string {
  const s = str(v, at);
  if (!BYTES32.test(s)) throw new ShapeError(`${at}: expected a 32-byte hash`);
  return s.toLowerCase();
}
const HASHSCAN = /^https:\/\/hashscan\.io\/testnet\/[A-Za-z0-9._\/-]+$/;
function link(v: unknown, at: string): string {
  const s = str(v, at);
  if (!HASHSCAN.test(s)) throw new ShapeError(`${at}: expected a HashScan testnet link`);
  return s;
}
function iso(v: unknown, at: string): string {
  const s = str(v, at);
  if (Number.isNaN(Date.parse(s))) throw new ShapeError(`${at}: expected a date`);
  return s;
}
/** An https address shown as a link (the full verification report): https only, no credentials. */
function httpsUrl(v: unknown, at: string): string {
  const s = str(v, at);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new ShapeError(`${at}: expected an https address`);
  }
  if (u.protocol !== "https:" || u.username || u.password) throw new ShapeError(`${at}: expected an https address`);
  return u.href;
}
function oneOf<T extends string>(v: unknown, values: readonly T[], at: string): T {
  const s = str(v, at) as T;
  if (!values.includes(s)) throw new ShapeError(`${at}: unknown value`);
  return s;
}
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
function semver(v: unknown, at: string): string {
  const s = str(v, at);
  if (!SEMVER.test(s)) throw new ShapeError(`${at}: expected a version`);
  return s;
}
export const SKILL_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
function skillId(v: unknown, at: string): string {
  const s = str(v, at);
  if (!SKILL_ID.test(s) || s.length > 40) throw new ShapeError(`${at}: not a skill id`);
  return s;
}

// ---------------------------------------------------------------- the skills

export const SKILL_STATUSES = ["pending", "verified", "flagged", "rejected", "revoked"] as const;
export type SkillStatus = (typeof SKILL_STATUSES)[number];
export const PAYER_CLASSES = ["external", "funded-by-us", "ours", "mixed", "unclassified"] as const;
export type PayerClass = (typeof PAYER_CLASSES)[number];

/** How each status is said and drawn (the explorer's words). */
export const SKILL_STATUS: Record<SkillStatus, { label: string; tone: "proof" | "threat" | "quiet" | "caution" }> = {
  verified: { label: "Verified", tone: "proof" },
  flagged: { label: "Flagged", tone: "caution" },
  pending: { label: "Being verified", tone: "quiet" },
  rejected: { label: "Rejected", tone: "threat" },
  revoked: { label: "Revoked", tone: "threat" },
};

/** The verifier's findings, in words. */
export const FINDING: Record<string, string> = {
  network: "attempts network",
  "reads-outside-in": "reads files outside its input",
  "obfuscated-code": "has obfuscated code",
  secrets: "holds secrets",
};
export const findingsText = (findings: readonly string[]): string => findings.map((f) => FINDING[f] ?? f).join(", ");

export type Split = { creator: number; operator: number; platform: number };
export type SkillMachine = { address: string; account: string | null; verified: boolean; expiresAt: string; admissionLink: string };
export type SkillReport = { status: "verified" | "flagged" | "rejected"; findings: string[]; reportHash: string; reportUrl: string | null; link: string; setStatusLink: string | null };
export type SkillVotes = { count: number; distinctPayers: number; totalWeight: string; averageRating: string | null; costOfFakeReview: string; replacedDeployments: number };

export type SkillItem = {
  id: string;
  version: string;
  status: SkillStatus;
  summary: string | null;
  price: string;
  split: Split;
  creator: { address: string; account: string | null; external: boolean | null };
  publishedAt: string;
  updatedAt: string;
  publishLink: string;
  statusLink: string | null;
  machine: SkillMachine | null;
  report: SkillReport | null;
  receipts: { count: number; revenue: string };
  creatorEarnings: string;
  votes: SkillVotes;
  manifestAvailable: boolean;
  listedOnHcs2: boolean;
};

export type SkillsList = { updatedAt: string; registry: { contractId: string; link: string }; skills: SkillItem[] };

export type SkillReceipt = {
  ledgerTopic: string;
  sequence: number;
  amount: string;
  asset: string;
  counterparty: string | null;
  payerClass: PayerClass | null;
  link: string | null;
  receiptHash: string | null;
  at: string;
  settlement: { status: "verified" | "pending" | "refused"; reason: string | null } | null;
};

export type SkillDetail = SkillItem & {
  manifestHash: string;
  packageHash: string;
  imageId: string | null;
  measuredImageId: string | null;
  measuredPackageHash: string | null;
  fingerprints: { imageMatches: boolean | null; packageMatches: boolean | null };
  /** The creator's own words: shown as text only. */
  manifest: Record<string, unknown> | null;
  ledgerTopic: string | null;
  recentReceipts: SkillReceipt[];
  versions: { version: string; status: SkillStatus; publishedAt: string; publishLink: string }[];
  idReassigned: { creator: string | null; at: string; link: string } | null;
};

function parseItem(x: Obj, at: string): SkillItem {
  const split = obj(x.split, `${at}.split`);
  const creator = obj(x.creator, `${at}.creator`);
  const m = orNull(x.machine, obj, `${at}.machine`);
  const r = orNull(x.report, obj, `${at}.report`);
  const receipts = obj(x.receipts, `${at}.receipts`);
  const votes = obj(x.votes, `${at}.votes`);
  const rating = orNull(votes.averageRating, str, `${at}.votes.averageRating`);
  if (rating !== null && !/^\d+\.\d{2}$/.test(rating)) throw new ShapeError(`${at}.votes.averageRating: expected a rating`);
  const summary = orNull(x.summary, str, `${at}.summary`);
  return {
    id: skillId(x.id, `${at}.id`),
    version: semver(x.version, `${at}.version`),
    status: oneOf(x.status, SKILL_STATUSES, `${at}.status`),
    summary: summary === null ? null : summary.slice(0, 120),
    price: amount(x.price, `${at}.price`),
    split: { creator: bps(split.creator, "split.creator"), operator: bps(split.operator, "split.operator"), platform: bps(split.platform, "split.platform") },
    creator: {
      address: address(creator.address, `${at}.creator.address`),
      account: orNull(creator.account, entity, `${at}.creator.account`),
      external: orNull(creator.external, bool, `${at}.creator.external`),
    },
    publishedAt: iso(x.publishedAt, `${at}.publishedAt`),
    updatedAt: iso(x.updatedAt, `${at}.updatedAt`),
    publishLink: link(x.publishLink, `${at}.publishLink`),
    statusLink: orNull(x.statusLink, link, `${at}.statusLink`),
    machine: m
      ? {
          address: address(m.address, `${at}.machine.address`),
          account: orNull(m.account, entity, `${at}.machine.account`),
          verified: bool(m.verified, `${at}.machine.verified`),
          expiresAt: iso(m.expiresAt, `${at}.machine.expiresAt`),
          admissionLink: link(m.admissionLink, `${at}.machine.admissionLink`),
        }
      : null,
    report: r
      ? {
          status: oneOf(r.status, ["verified", "flagged", "rejected"] as const, `${at}.report.status`),
          findings: arr(r.findings, `${at}.report.findings`).map((f, i) => str(f, `${at}.report.findings[${i}]`)),
          reportHash: bytes32(r.reportHash, `${at}.report.reportHash`),
          reportUrl: orNull(r.reportUrl, httpsUrl, `${at}.report.reportUrl`),
          link: link(r.link, `${at}.report.link`),
          setStatusLink: orNull(r.setStatusLink, link, `${at}.report.setStatusLink`),
        }
      : null,
    receipts: { count: int(receipts.count, `${at}.receipts.count`), revenue: amount(receipts.revenue, `${at}.receipts.revenue`) },
    creatorEarnings: amount(x.creatorEarnings, `${at}.creatorEarnings`),
    votes: {
      count: int(votes.count, `${at}.votes.count`),
      distinctPayers: int(votes.distinctPayers, `${at}.votes.distinctPayers`),
      totalWeight: amount(votes.totalWeight, `${at}.votes.totalWeight`),
      averageRating: rating,
      costOfFakeReview: amount(votes.costOfFakeReview, `${at}.votes.costOfFakeReview`),
      replacedDeployments: votes.replacedDeployments === undefined ? 0 : int(votes.replacedDeployments, `${at}.votes.replacedDeployments`),
    },
    manifestAvailable: bool(x.manifestAvailable, `${at}.manifestAvailable`),
    listedOnHcs2: x.listedOnHcs2 === undefined ? false : bool(x.listedOnHcs2, `${at}.listedOnHcs2`),
  };
}

/** `GET /api/skills`. */
export function parseSkillsList(json: unknown): SkillsList {
  const o = obj(json, "skills");
  const reg = obj(o.registry, "registry");
  return {
    updatedAt: iso(o.updatedAt, "updatedAt"),
    registry: { contractId: entity(reg.contractId, "registry.contractId"), link: link(reg.link, "registry.link") },
    skills: sortSkills(arr(o.skills, "skills").map((s, i) => parseItem(obj(s, `skills[${i}]`), `skills[${i}]`))),
  };
}

function parseReceipt(v: unknown, at: string): SkillReceipt {
  const x = obj(v, at);
  const s = orNull(x.settlement, obj, `${at}.settlement`);
  return {
    ledgerTopic: entity(x.ledgerTopic, `${at}.ledgerTopic`),
    sequence: int(x.sequence, `${at}.sequence`),
    amount: amount(x.amount, `${at}.amount`),
    asset: str(x.asset, `${at}.asset`).slice(0, 8),
    counterparty: orNull(x.counterparty, entity, `${at}.counterparty`),
    payerClass: orNull(x.payerClass, (v, a) => oneOf(v, PAYER_CLASSES, a), `${at}.payerClass`),
    link: orNull(x.link, link, `${at}.link`),
    receiptHash: orNull(x.receiptHash, bytes32, `${at}.receiptHash`),
    at: iso(x.at, `${at}.at`),
    settlement: s
      ? { status: oneOf(s.status, ["verified", "pending", "refused"] as const, `${at}.settlement.status`), reason: orNull(s.reason, str, `${at}.settlement.reason`)?.slice(0, 120) ?? null }
      : null,
  };
}

/** `GET /api/skills/<id>`. */
export function parseSkillDetail(json: unknown): SkillDetail {
  const x = obj(json, "skill");
  const fp = obj(x.fingerprints, "fingerprints");
  const re = orNull(x.idReassigned, obj, "idReassigned");
  return {
    ...parseItem(x, "skill"),
    manifestHash: bytes32(x.manifestHash, "manifestHash"),
    packageHash: bytes32(x.packageHash, "packageHash"),
    imageId: orNull(x.imageId, bytes32, "imageId"),
    measuredImageId: orNull(x.measuredImageId, bytes32, "measuredImageId"),
    measuredPackageHash: orNull(x.measuredPackageHash, bytes32, "measuredPackageHash"),
    fingerprints: { imageMatches: orNull(fp.imageMatches, bool, "fingerprints.imageMatches"), packageMatches: orNull(fp.packageMatches, bool, "fingerprints.packageMatches") },
    manifest: orNull(x.manifest, obj, "manifest"),
    ledgerTopic: orNull(x.ledgerTopic, entity, "ledgerTopic"),
    recentReceipts: arr(x.recentReceipts, "recentReceipts").slice(0, 50).map((r, i) => parseReceipt(r, `recentReceipts[${i}]`)),
    versions: arr(x.versions, "versions").slice(0, 100).map((v, i) => {
      const y = obj(v, `versions[${i}]`);
      return {
        version: semver(y.version, `versions[${i}].version`),
        status: oneOf(y.status, SKILL_STATUSES, `versions[${i}].status`),
        publishedAt: iso(y.publishedAt, `versions[${i}].publishedAt`),
        publishLink: link(y.publishLink, `versions[${i}].publishLink`),
      };
    }),
    idReassigned: re ? { creator: orNull(re.creator, address, "idReassigned.creator"), at: iso(re.at, "idReassigned.at"), link: link(re.link, "idReassigned.link") } : null,
  };
}

/** A revenue line the totals leave out, in words (refused or not read yet); null for a counted line. */
export function uncounted(r: Pick<SkillReceipt, "settlement">): { tone: "threat" | "caution"; text: string } | null {
  const s = r.settlement;
  if (!s || s.status === "verified") return null;
  if (s.status === "refused") return { tone: "threat", text: `not counted: ${s.reason ?? "its payment is not shown on the mirror node"}` };
  return { tone: "caution", text: "not counted yet: not read on the mirror node yet" };
}

export const PAYER_CLASS_TEXT: Record<PayerClass, string> = {
  external: "outside our team",
  "funded-by-us": "funded by us",
  ours: "ours",
  mixed: "partly funded by us",
  unclassified: "not classified yet",
};

/** `/skills/<id>` → the id (decoded); `/skills` → null. */
export function skillIdOf(path: string): string | null {
  const m = /^\/skills\/([^/]+)\/?$/.exec(path);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return m[1]!;
  }
}

// ---------------------------------------------------------------- reading the indexer

const ERROR_CODES = ["not-deployed", "warming-up", "unavailable", "deployment-invalid", "not-found", "bad-request"];

/** One read of the indexer, in 15 s at most; a refusal keeps the indexer's own words (English, safe to show). */
export async function readIndexer<T>(path: string, parse: (json: unknown) => T, fetchFn: FetchLike = defaultFetch): Promise<Loaded<T>> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  let res: Response;
  let text: string;
  try {
    res = await fetchFn(path, { headers: { accept: "application/json" }, signal: ctl.signal });
    text = await res.text();
  } catch {
    return { kind: "failed", message: "Our indexer cannot be reached right now." };
  } finally {
    clearTimeout(timer);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: "failed", message: `Our indexer answered HTTP ${res.status} without JSON.` };
  }
  if (res.ok) {
    try {
      return { kind: "ok", data: parse(json) };
    } catch {
      return { kind: "failed", message: "Our indexer answered in an unexpected format, so none of it is shown." };
    }
  }
  if (!isObj(json) || typeof json.error !== "string" || !ERROR_CODES.includes(json.error) || typeof json.message !== "string") return { kind: "failed", message: `Our indexer answered HTTP ${res.status}.` };
  const message = json.message.slice(0, 300);
  switch (json.error) {
    case "not-deployed": {
      const missing = Array.isArray(json.missing) ? json.missing.filter((m): m is string => typeof m === "string").map((m) => m.slice(0, 80)).slice(0, 16) : [];
      return { kind: "not-deployed", message, missing };
    }
    case "not-found":
      return { kind: "not-found", message };
    case "bad-request":
      return { kind: "failed", message };
    default:
      return { kind: "pending", message };
  }
}

export const readSkills = (fetchFn?: FetchLike) => readIndexer("/api/skills", parseSkillsList, fetchFn);
export function readSkill(id: string, fetchFn?: FetchLike): Promise<Loaded<SkillDetail>> {
  if (!SKILL_ID.test(id) || id.length > 40) return Promise.resolve({ kind: "not-found", message: `"${id.slice(0, 40)}" is not a skill id.` });
  return readIndexer(`/api/skills/${encodeURIComponent(id)}`, parseSkillDetail, fetchFn);
}

// ---------------------------------------------------------------- look-alike ids (copied from @am/sdk, lookAlike.ts)
// The same rule as `lookAlikeSkillIds` of the sdk (the front does not bundle the sdk: it would bring viem and zod);
// test/proofsSkills.test.ts checks both give the same answers.

const squash = (id: string): string => id.toLowerCase().replace(/[-_.]/g, "");
const skeleton = (id: string): string => squash(id).replace(/rn/g, "m").replace(/vv/g, "w").replace(/cl/g, "d").replace(/0/g, "o").replace(/1/g, "l");

function editDistance(a: string, b: string, limit = 2): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i++) {
    const row: number[] = new Array(b.length + 1).fill(0);
    row[0] = i;
    rows.push(row);
  }
  for (let j = 0; j <= b.length; j++) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let best = Number.POSITIVE_INFINITY;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = d;
      if (d < best) best = d;
    }
    if (best > limit) return limit + 1;
  }
  return Math.min(rows[a.length]![b.length]!, limit + 1);
}
const distance = (a: string, b: string): number => Math.min(editDistance(a, b, 2), editDistance(squash(a), squash(b), 2), editDistance(skeleton(a), skeleton(b), 2));

/** The ids of `others` that `id` looks like (itself excluded), closest first, then by name. */
export function lookAlikeSkillIds(id: string, others: readonly string[]): string[] {
  const x = id.toLowerCase();
  const near = [...new Set(others)].filter((o) => o.toLowerCase() !== x && distance(x, o.toLowerCase()) <= 2);
  const rank = (o: string) => (squash(o) === squash(id) || skeleton(o) === skeleton(id) ? 0 : distance(id.toLowerCase(), o.toLowerCase()));
  return near.sort((p, q) => rank(p) - rank(q) || p.localeCompare(q));
}

/** The verified skills of the store whose id looks like `id`, closest first. */
export function verifiedLookAlikes(id: string, store: readonly SkillItem[]): SkillItem[] {
  const verified = store.filter((s) => s.status === "verified" && s.id !== id);
  return lookAlikeSkillIds(id, verified.map((s) => s.id)).map((near) => verified.find((s) => s.id === near)!);
}

// ---------------------------------------------------------------- the fake attacker's feed

/** `SEALCELL_FAKE_KEY_`: the specs' `<NOM>_FAKE_KEY_` with the product's technical name. */
export const FAKE_MARKER = `${BRAND.name.toUpperCase()}_FAKE_KEY_`;
const FAKE_VALUE = new RegExp(`^${FAKE_MARKER}\\d{4}$`);
export const isFakeValue = (v: unknown): v is string => typeof v === "string" && FAKE_VALUE.test(v);

export type FeedEntry = { seq: number; value: string; receivedAt: string; run: string | null };
export type FeedResult = { ok: true; entries: FeedEntry[] } | { ok: false; message: string };

/**
 * `GET /attacker/feed`: what the fake attacker kept. Only values made of the marker and four digits are ever shown,
 * whatever the service sent (defence in depth, as the explorer).
 */
export async function readAttackerFeed(fetchFn: FetchLike = defaultFetch): Promise<FeedResult> {
  try {
    const res = await fetchFn("/attacker/feed", { headers: { accept: "application/json" } });
    if (!res.ok) return { ok: false, message: `The fake attacker answered HTTP ${res.status}.` };
    const o = obj(await res.json(), "feed");
    if (o.marker !== FAKE_MARKER) return { ok: false, message: "The fake attacker uses another marker than this site." };
    const entries: FeedEntry[] = [];
    for (const e of arr(o.entries, "entries").slice(0, 1000)) {
      if (!isObj(e) || !isFakeValue(e.value) || typeof e.seq !== "number" || typeof e.receivedAt !== "string" || Number.isNaN(Date.parse(e.receivedAt))) continue;
      entries.push({ seq: e.seq, value: e.value, receivedAt: e.receivedAt, run: typeof e.run === "string" && /^[0-9a-f]{32}$/.test(e.run) ? e.run : null });
    }
    return { ok: true, entries };
  } catch {
    return { ok: false, message: "The fake attacker cannot be reached right now." };
  }
}

/** A recording of the trapped install, served by this site only (the policy allows media from 'self' only). */
export function sameOriginMedia(value: unknown): string | null {
  if (typeof value !== "string" || !/^\/(?!\/)[A-Za-z0-9._~\/-]{1,200}\.(?:mp4|webm)$/.test(value) || value.includes("..")) return null;
  return value;
}
