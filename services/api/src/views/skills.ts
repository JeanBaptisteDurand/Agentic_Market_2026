/**
 * The store (spec S4 § 1, "Store" and "Skill"): each skill's latest version from
 * `SkillRegistry`, its verification report (`verify` topic), the machine that runs it, its
 * receipts and its creator's earnings (its ledger), and its votes (`ReceiptVotes`).
 *
 * The manifest bytes are served only when their keccak256 is the hash on chain (I5).
 */
import {
  SkillsTopicMessageSchema,
  VerifyReportMessageSchema,
  checkSummary,
  hashscanContractUrl,
  hashscanTransactionUrl,
  isDashTransactionId,
  publicMachineUrl,
  type SkillStatus,
} from "@am/sdk";
import { tsIso, type TopicMessage } from "../chain.ts";
import type { ReadyContract } from "../deployments.ts";
import { argAddress, argBigint, argBytes32, argNumber, argObject, argString, type ChainEvent } from "../events.ts";
import { USDC_DECIMALS, fmtAmount } from "../format.ts";
import type { ManifestStore } from "../manifests.ts";
import type { LedgerRow, Machine, SkillDetail, SkillListItem, SkillsResponse } from "../schemas.ts";

/** `SkillRegistry.Status`, in order. */
const STATUSES: readonly (SkillStatus | null)[] = [null, "pending", "verified", "flagged", "rejected", "revoked"];
const ZERO_HASH = `0x${"0".repeat(64)}`;
const ZERO_ADDRESS: string = `0x${"0".repeat(40)}`;

export type SkillsInput = {
  updatedAt: string;
  registry: ReadyContract;
  registryEvents: readonly ChainEvent[];
  voteEvents: readonly ChainEvent[];
  verifyMessages: readonly TopicMessage[];
  skillsMessages: readonly TopicMessage[];
  machines: readonly Machine[];
  /** Ledger rows by ledger topic (newest first). */
  rowsByTopic: ReadonlyMap<string, readonly LedgerRow[]>;
  /** Creator EVM address → account. */
  creatorAccounts: ReadonlyMap<string, string | null>;
  /** Our accounts (team, platform…): a creator among them is not external. */
  ours: ReadonlyMap<string, string>;
  /** Our list of our accounts is complete (I12): until it is, no creator is called external. */
  classificationComplete: boolean;
  manifests: ManifestStore;
  /** The earlier `ReceiptVotes` deployments whose votes are in `voteEvents` (0 without a redeploy). */
  replacedVoteDeployments?: number;
};

type Version = {
  id: string;
  version: string;
  creator: `0x${string}`;
  manifestHash: `0x${string}`;
  packageHash: `0x${string}`;
  imageId: `0x${string}`;
  price: bigint;
  split: { creator: number; operator: number; platform: number };
  published: ChainEvent;
  status: SkillStatus;
  statusEvent: ChainEvent | null;
  reportHash: `0x${string}` | null;
  measuredImageId: `0x${string}` | null;
};

export type SkillsBuild = { list: SkillsResponse; details: Map<string, SkillDetail>; manifests: Map<string, { version: string; hash: string; bytes: Uint8Array }> };

export function buildSkills(input: SkillsInput): SkillsBuild {
  const versions = new Map<string, Version[]>();
  const reassigned = new Map<string, NonNullable<SkillDetail["idReassigned"]>>();
  for (const e of input.registryEvents) {
    try {
      if (e.name === "CreatorSet") {
        const orNull = (a: `0x${string}`) => (a === ZERO_ADDRESS ? null : a);
        reassigned.set(argString(e, "id"), {
          creator: orNull(argAddress(e, "creator")),
          previous: orNull(argAddress(e, "previous")),
          at: tsIso(e.timestamp),
          link: hashscanTransactionUrl(e.timestamp),
        });
      } else if (e.name === "SkillPublished") {
        const p = argObject(e, "publication");
        const id = argString(p, "id");
        const v: Version = {
          id,
          version: argString(p, "version"),
          creator: argAddress(e, "creator"),
          manifestHash: argBytes32(p, "manifestHash"),
          packageHash: argBytes32(p, "packageHash"),
          imageId: argBytes32(p, "imageId"),
          price: argBigint(p, "price"),
          split: { creator: argNumber(p, "creatorBps"), operator: argNumber(p, "operatorBps"), platform: argNumber(p, "platformBps") },
          published: e,
          status: "pending",
          statusEvent: null,
          reportHash: null,
          measuredImageId: null,
        };
        versions.set(id, [...(versions.get(id) ?? []), v]);
      } else if (e.name === "SkillStatusChanged") {
        const v = versions.get(argString(e, "id"))?.find((x) => x.version === argString(e, "version"));
        const status = STATUSES[argNumber(e, "status")] ?? null;
        if (!v || status === null) continue;
        v.status = status;
        v.statusEvent = e;
        const report = argBytes32(e, "reportHash");
        const measured = argBytes32(e, "measuredImageId");
        v.reportHash = report === ZERO_HASH ? v.reportHash : report;
        v.measuredImageId = measured === ZERO_HASH ? v.measuredImageId : measured;
      }
    } catch {
      // unexpected shape: skipped
    }
  }

  // The reports, by version, then by their hash: only the one whose hash `SkillRegistry` holds is shown.
  const reports = new Map<string, { message: TopicMessage; report: ReturnType<typeof VerifyReportMessageSchema.parse> }>();
  for (const m of input.verifyMessages) {
    const p = VerifyReportMessageSchema.safeParse(m.json);
    if (p.success) reports.set(`${p.data.skill}@${p.data.version}#${p.data.reportHash}`, { message: m, report: p.data });
  }

  // Versions listed in the HCS-2 directory (`skills` topic): a register or update record.
  const listed = new Set<string>();
  for (const m of input.skillsMessages) {
    const p = SkillsTopicMessageSchema.safeParse(m.json);
    if (p.success && p.data.op !== "delete") listed.add(`${p.data.skill.id}@${p.data.skill.version}`);
  }

  const items: SkillListItem[] = [];
  const details = new Map<string, SkillDetail>();
  const manifests = new Map<string, { version: string; hash: string; bytes: Uint8Array }>();

  for (const [id, list] of versions) {
    const latest = list[list.length - 1]!;
    const report = latest.reportHash ? (reports.get(`${id}@${latest.version}#${latest.reportHash}`) ?? null) : null;
    const machine = pickMachine(input.machines, id);
    const rows = machine?.ledgerTopic ? (input.rowsByTopic.get(machine.ledgerTopic) ?? []) : [];
    const receiptRows = rows.filter((r) => r.kind === "revenue");
    // the receipts counted: a line the settlement audit refused, or has not read yet, is listed, never counted
    const counted = receiptRows.filter((r) => (r.settlement?.status ?? "verified") === "verified");
    const creatorAccount = input.creatorAccounts.get(latest.creator) ?? null;
    // A split's line carries the split's whole amount, with the creator as its counterparty
    // (enclave/skill-base/src/split.ts): the creator's part is its share of it, rounded down as the
    // machine rounds it (5/12: 0.035 shown where HashScan shows 0.02975 to the creator).
    const earnings = creatorAccount
      ? rows
          .filter((r) => r.kind === "usdc-cost" && r.counterparty === creatorAccount)
          .reduce((n, r) => n + (units(r.amount) * BigInt(latest.split.creator)) / 10_000n, 0n)
      : 0n;
    const bytes = input.manifests.get(latest.manifestHash);
    const manifest = bytes ? parseManifest(bytes) : null;
    const summary = manifest && typeof manifest.summary === "string" && checkSummary(manifest.summary).length === 0 ? manifest.summary : null;
    if (bytes) manifests.set(id, { version: latest.version, hash: latest.manifestHash, bytes });

    const item: SkillListItem = {
      id,
      version: latest.version,
      status: latest.status,
      summary,
      price: fmtAmount(latest.price, USDC_DECIMALS),
      priceBaseUnits: latest.price.toString(),
      split: latest.split,
      creator: {
        address: latest.creator,
        account: creatorAccount,
        external: creatorAccount === null ? null : input.ours.has(creatorAccount) ? false : input.classificationComplete ? true : null,
      },
      publishedAt: tsIso(latest.published.timestamp),
      updatedAt: tsIso((latest.statusEvent ?? latest.published).timestamp),
      publishLink: hashscanTransactionUrl(latest.published.timestamp),
      statusLink: latest.statusEvent ? hashscanTransactionUrl(latest.statusEvent.timestamp) : null,
      machine: machine ? skillMachine(machine) : null,
      report: report
        ? {
            status: report.report.status,
            findings: report.report.findings,
            reportHash: report.report.reportHash,
            reportUrl: report.report.reportUrl,
            link: hashscanTransactionUrl(report.message.consensusTimestamp),
            setStatusLink:
              report.report.setStatusTxId && isDashTransactionId(report.report.setStatusTxId)
                ? hashscanTransactionUrl(report.report.setStatusTxId)
                : null,
          }
        : null,
      receipts: { count: counted.length, revenue: fmtAmount(counted.reduce((n, r) => n + units(r.amount), 0n), USDC_DECIMALS) },
      creatorEarnings: fmtAmount(earnings, USDC_DECIMALS),
      votes: { ...votesOf(input.voteEvents, id, latest), replacedDeployments: input.replacedVoteDeployments ?? 0 },
      manifestAvailable: bytes !== undefined,
      listedOnHcs2: listed.has(`${id}@${latest.version}`),
    };
    items.push(item);

    details.set(id, {
      ...item,
      updatedAt: input.updatedAt,
      source: "indexer",
      manifestHash: latest.manifestHash,
      packageHash: latest.packageHash,
      imageId: latest.imageId === ZERO_HASH ? null : latest.imageId,
      measuredImageId: latest.measuredImageId,
      measuredPackageHash: report?.report.measuredPackageHash ?? null,
      reportHash: latest.reportHash,
      fingerprints: {
        imageMatches: latest.measuredImageId === null || latest.imageId === ZERO_HASH ? null : latest.measuredImageId === latest.imageId,
        packageMatches: report ? report.report.measuredPackageHash === latest.packageHash : null,
      },
      manifest,
      ledgerTopic: machine?.ledgerTopic ?? null,
      recentReceipts: receiptRows.slice(0, 20),
      versions: [...list].reverse().map((v) => ({
        version: v.version,
        status: v.status,
        publishedAt: tsIso(v.published.timestamp),
        publishLink: hashscanTransactionUrl(v.published.timestamp),
      })),
      idReassigned: reassigned.get(id) ?? null,
    });
  }

  // Verified first, then flagged; the most paid first.
  const rank = (s: SkillStatus): number => ({ verified: 0, flagged: 1, pending: 2, rejected: 3, revoked: 4 })[s];
  items.sort((a, b) => rank(a.status) - rank(b.status) || b.receipts.count - a.receipts.count || a.id.localeCompare(b.id));

  return {
    list: {
      updatedAt: input.updatedAt,
      source: "indexer",
      registry: { address: input.registry.address, contractId: input.registry.contractId, link: hashscanContractUrl(input.registry.contractId) },
      skills: items,
    },
    details,
    manifests,
  };
}

function units(decimal: string): bigint {
  const [w = "0", f = ""] = decimal.split(".");
  return BigInt(w) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
}

/**
 * A skill's machine as the store lists it, with its public URL (6/12: a CLI configured before the
 * machine was admitted takes it from `machine.url`, then checks its key on Hedera, I1). https only,
 * and omitted rather than null when its proof gives none: an older CLI drops a listing whose `url` is null.
 */
function skillMachine(m: Machine): NonNullable<SkillListItem["machine"]> {
  const url = publicMachineUrl(m.publicUrl ?? null);
  return { address: m.address, account: m.account, verified: m.verified, expiresAt: m.expiresAt, admissionLink: m.admissionLink, ...(url === null ? {} : { url }) };
}

function pickMachine(machines: readonly Machine[], skillId: string): Machine | null {
  const mine = machines.filter((m) => m.role === `skill:${skillId}`);
  mine.sort((a, b) => Number(b.verified) - Number(a.verified) || b.expiresAt.localeCompare(a.expiresAt));
  return mine[0] ?? null;
}

function parseManifest(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const json: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return json !== null && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function votesOf(events: readonly ChainEvent[], skillId: string, latest: Version): SkillListItem["votes"] {
  let count = 0;
  let weight = 0n;
  let weighted = 0n;
  const payers = new Set<string>();
  for (const e of events) {
    if (e.name !== "Voted") continue;
    try {
      if (argString(e, "skillId") !== skillId) continue;
      const w = argBigint(e, "weight");
      count++;
      weight += w;
      weighted += w * BigInt(argNumber(e, "rating"));
      payers.add(argAddress(e, "payer"));
    } catch {
      // skipped
    }
  }
  // Weighted average with 2 decimals, rounded down: Σ(rating × weight) × 100 / Σ weight.
  const average = weight > 0n ? (weighted * 100n) / weight : null;
  const fake = (latest.price * BigInt(latest.split.operator + latest.split.platform)) / 10_000n;
  return {
    count,
    distinctPayers: payers.size,
    totalWeight: fmtAmount(weight, USDC_DECIMALS),
    averageRating: average === null ? null : `${average / 100n}.${String(average % 100n).padStart(2, "0")}`,
    costOfFakeReview: fmtAmount(fake, USDC_DECIMALS),
  };
}
