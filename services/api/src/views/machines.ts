/**
 * The machines and their proofs (spec S4 § 1, "Proofs"), from `EnclaveRegistry`'s events and
 * the `machines` topic: one entry per (key, role), its latest admission, and whether it is
 * verified now, as `EnclaveRegistry.isAdmittedRoleId` decides it: admitted, not expired, not
 * revoked, its image and its system image still allowed, and neither disallowed since the
 * admission (the contract's image and OS epochs: a disallow then a re-allow ends an admission).
 *
 * The operator is the one the platform or the key named (`OperatorSet`); the account that sent an
 * admission (`EnclaveAdmitted.sender`) gets no right over the key and is not shown. A verdict
 * withdrawn (`ValidationWithdrawn`) after its last answer is not shown.
 */
import { MachinesTopicMessageSchema, hashscanContractUrl, hashscanTransactionUrl, isEntityId, publicMachineUrl } from "@am/sdk";
import { tsIso, type AccountInfo, type TopicMessage } from "../chain.ts";
import type { ReadyContract } from "../deployments.ts";
import { argAddress, argBigint, argBytes32, argNumber, argObject, argString, byChainOrder, type ChainEvent } from "../events.ts";
import { HBAR_DECIMALS, fmtAmount, unixToIso } from "../format.ts";
import type { Machine, MachinesResponse, MachineStatus } from "../schemas.ts";

/** `EnclaveRegistry.ROUTE_DCAP`: the quote was verified on chain. Every other route is our verifier's (C). */
const ROUTE_DCAP = 1;

export type MachinesInput = {
  now: number;
  updatedAt: string;
  registry: ReadyContract;
  events: readonly ChainEvent[];
  machinesTopic: string | null;
  machinesMessages: readonly TopicMessage[];
  /** EVM address → its account (null while the mirror node does not know it). */
  accounts: ReadonlyMap<string, AccountInfo | null>;
  /** EVM address → its ledger topic. */
  ledgerTopics: ReadonlyMap<string, string>;
  /** Account → HBAR balance, tinybars. */
  balances: ReadonlyMap<string, bigint>;
  /**
   * `<skill id>|<imageId>` of every image a `verified` or `flagged` version of the skill names
   * (`SkillRegistry.approvedImageCount` ≠ 0, I13 live); null when `SkillRegistry` is not read.
   */
  skillImages: ReadonlySet<string> | null;
};

/** `SkillRegistry.Status`: `Verified` and `Flagged` keep an image approved (I13). */
const APPROVED_SKILL_STATUSES = new Set([2, 3]);

/** The skill images approved now, from `SkillRegistry`'s events (see `MachinesInput.skillImages`). */
export function approvedSkillImages(events: readonly ChainEvent[]): Set<string> {
  const versions = new Map<string, { imageId: `0x${string}`; status: number }>();
  for (const e of events) {
    try {
      if (e.name === "SkillPublished") {
        const p = argObject(e, "publication");
        versions.set(`${argString(p, "id")}@${argString(p, "version")}`, { imageId: argBytes32(p, "imageId"), status: 1 });
      } else if (e.name === "SkillStatusChanged") {
        const v = versions.get(`${argString(e, "id")}@${argString(e, "version")}`);
        if (v) v.status = argNumber(e, "status");
      }
    } catch {
      // skipped
    }
  }
  const approved = new Set<string>();
  for (const [key, v] of versions) if (APPROVED_SKILL_STATUSES.has(v.status)) approved.add(`${key.slice(0, key.indexOf("@"))}|${v.imageId}`);
  return approved;
}

type Admission = {
  event: ChainEvent;
  key: `0x${string}`;
  role: string;
  imageId: `0x${string}`;
  expiresAt: number;
  route: number;
  /** How many times its image (for its role) and its image's system image had been disallowed. */
  imageEpoch: number;
  osEpoch: number;
};

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** The gateway, the fleet host, the data seller, the skills, the verifier. */
const ROLE_ORDER = (role: string): number =>
  role === "inference" ? 0 : role === "fleet-host" ? 1 : role === "data-seller" ? 2 : role === "verifier" ? 4 : 3;

export function buildMachines(input: MachinesInput): MachinesResponse {
  const images = new Map<string, { allowed: boolean; composeHash: `0x${string}` | null; osId: `0x${string}` | null }>();
  /** `EnclaveRegistry.osOfImage`: keyed by the image alone. */
  const osOfImage = new Map<string, `0x${string}`>();
  const osAllowed = new Map<string, boolean>();
  const imageEpochs = new Map<string, number>();
  const osEpochs = new Map<string, number>();
  const revokedAt = new Map<string, ChainEvent>();
  const admissions = new Map<string, Admission[]>();
  const operators = new Map<string, `0x${string}` | null>();
  /** requestHash → its last answer, or null once withdrawn after it. */
  const answers = new Map<string, ChainEvent | null>();

  for (const e of input.events) {
    try {
      switch (e.name) {
        case "OsAllowed":
          osAllowed.set(argBytes32(e, "osId"), true);
          break;
        case "OsDisallowed": {
          const osId = argBytes32(e, "osId");
          osAllowed.set(osId, false);
          osEpochs.set(osId, (osEpochs.get(osId) ?? 0) + 1);
          break;
        }
        case "ImageAllowed": {
          const imageId = argBytes32(e, "imageId");
          const osId = argBytes32(e, "osId");
          images.set(`${argString(e, "role")}|${imageId}`, { allowed: true, composeHash: argBytes32(e, "composeHash"), osId });
          osOfImage.set(imageId, osId);
          break;
        }
        case "ImageDisallowed": {
          const k = `${argString(e, "role")}|${argBytes32(e, "imageId")}`;
          const prev = images.get(k);
          images.set(k, { allowed: false, composeHash: prev?.composeHash ?? null, osId: prev?.osId ?? null });
          imageEpochs.set(k, (imageEpochs.get(k) ?? 0) + 1);
          break;
        }
        case "EnclaveRevoked":
          revokedAt.set(argAddress(e, "key"), e);
          break;
        case "OperatorSet": {
          const operator = argAddress(e, "operator");
          operators.set(argAddress(e, "key"), operator === ZERO_ADDRESS ? null : operator);
          break;
        }
        case "EnclaveAdmitted": {
          const role = argString(e, "role");
          const imageId = argBytes32(e, "imageId");
          const osId = osOfImage.get(imageId);
          const a: Admission = {
            event: e,
            key: argAddress(e, "key"),
            role,
            imageId,
            expiresAt: argNumber(e, "expiresAt"),
            route: argNumber(e, "route"),
            imageEpoch: imageEpochs.get(`${role}|${imageId}`) ?? 0,
            osEpoch: osId ? (osEpochs.get(osId) ?? 0) : 0,
          };
          const k = `${a.key}|${a.role}`;
          admissions.set(k, [...(admissions.get(k) ?? []), a]);
          break;
        }
        case "ValidationAnswered":
          answers.set(argBytes32(e, "requestHash"), e);
          break;
        case "ValidationWithdrawn":
          answers.set(argBytes32(e, "requestHash"), null);
          break;
        default:
          break;
      }
    } catch {
      // An event with an unexpected shape is skipped (a newer contract version).
    }
  }

  // The latest verdict still standing for each (key, role).
  const verdicts = new Map<string, ChainEvent>();
  for (const e of answers.values()) {
    if (!e) continue;
    try {
      const k = `${argAddress(e, "key")}|${argString(e, "role")}`;
      const prev = verdicts.get(k);
      if (!prev || byChainOrder(e, prev) > 0) verdicts.set(k, e);
    } catch {
      // skipped
    }
  }

  // The newest proof published on the machines topic for each (address, role).
  // Its public URL comes from that newest proof only (a later proof without one clears it): validated
  // again, shown, never fetched.
  const proofs = new Map<string, { sequence: number; timestamp: string; osImage: string; vmSize: string; publicUrl: string | null }>();
  for (const m of input.machinesMessages) {
    const parsed = MachinesTopicMessageSchema.safeParse(m.json);
    if (!parsed.success || parsed.data.type !== "machine-proof") continue;
    proofs.set(`${parsed.data.address}|${parsed.data.role}`, {
      sequence: m.sequenceNumber,
      timestamp: m.consensusTimestamp,
      osImage: parsed.data.osImage,
      vmSize: parsed.data.vmSize,
      publicUrl: publicMachineUrl(parsed.data.publicUrl) ?? null,
    });
  }

  const machines: Machine[] = [];
  for (const list of admissions.values()) {
    const latest = list[list.length - 1]!;
    const image = images.get(`${latest.role}|${latest.imageId}`);
    const revoked = revokedAt.get(latest.key);
    let status: MachineStatus;
    const osId = osOfImage.get(latest.imageId);
    const imageWithdrawn =
      !image ||
      !image.allowed ||
      osId === undefined ||
      osAllowed.get(osId) !== true ||
      (imageEpochs.get(`${latest.role}|${latest.imageId}`) ?? 0) !== latest.imageEpoch ||
      (osId ? (osEpochs.get(osId) ?? 0) : 0) !== latest.osEpoch ||
      (latest.role.startsWith("skill:") && input.skillImages !== null && !input.skillImages.has(`${latest.role.slice(6)}|${latest.imageId}`));
    // A revocation is for good (`isRevoked`), whatever came after it.
    if (revoked) status = "revoked";
    else if (imageWithdrawn) status = "image-withdrawn";
    else if (latest.expiresAt <= input.now) status = "expired";
    else status = "verified";
    const account = input.accounts.get(latest.key) ?? null;
    const proof = proofs.get(`${latest.key}|${latest.role}`);
    const verdict = verdicts.get(`${latest.key}|${latest.role}`);
    const balance = account ? input.balances.get(account.account) : undefined;
    let erc8004: Machine["erc8004"] = null;
    if (verdict) {
      try {
        erc8004 = { agentId: argBigint(verdict, "agentId").toString(), tag: argString(verdict, "tag").slice(0, 40), link: hashscanTransactionUrl(verdict.timestamp) };
      } catch {
        erc8004 = null;
      }
    }
    machines.push({
      address: latest.key,
      role: latest.role,
      account: account?.account ?? null,
      status,
      verified: status === "verified",
      route: latest.route === ROUTE_DCAP ? "A" : "C",
      admittedAt: tsIso(latest.event.timestamp),
      expiresAt: unixToIso(latest.expiresAt),
      admissionLink: hashscanTransactionUrl(latest.event.timestamp),
      admissions: list.length,
      imageId: latest.imageId,
      composeHash: image?.composeHash ?? null,
      osId: image?.osId ?? null,
      systemImage: proof?.osImage ?? null,
      vmSize: proof?.vmSize ?? null,
      operator: operators.get(latest.key) ?? null,
      proof:
        proof && input.machinesTopic && isEntityId(input.machinesTopic)
          ? { topic: input.machinesTopic, sequence: proof.sequence, link: hashscanTransactionUrl(proof.timestamp) }
          : null,
      erc8004,
      ledgerTopic: input.ledgerTopics.get(latest.key) ?? null,
      hbarBalance: balance === undefined ? null : fmtAmount(balance, HBAR_DECIMALS),
      publicUrl: proof?.publicUrl ?? null,
    });
  }

  machines.sort(
    (a, b) =>
      Number(b.verified) - Number(a.verified) ||
      ROLE_ORDER(a.role) - ROLE_ORDER(b.role) ||
      a.role.localeCompare(b.role) ||
      b.admittedAt.localeCompare(a.admittedAt),
  );

  const verified = machines.filter((m) => m.verified);
  return {
    updatedAt: input.updatedAt,
    source: "indexer",
    registry: { address: input.registry.address, contractId: input.registry.contractId, link: hashscanContractUrl(input.registry.contractId) },
    machinesTopic: input.machinesTopic,
    verifiedCount: verified.length,
    routes: { A: verified.filter((m) => m.route === "A").length, C: verified.filter((m) => m.route === "C").length },
    machines,
  };
}
