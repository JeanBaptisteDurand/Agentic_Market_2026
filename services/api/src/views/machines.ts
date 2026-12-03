/**
 * The machines and their proofs (spec S4 § 1, "Proofs"), from `EnclaveRegistry`'s events and
 * the `machines` topic: one entry per (key, role), its latest admission, and whether it is
 * verified now (admitted, not expired, not revoked, its image still allowed).
 */
import { MachinesTopicMessageSchema, hashscanContractUrl, hashscanTransactionUrl, isEntityId } from "@am/sdk";
import { tsIso, type AccountInfo, type TopicMessage } from "../chain.ts";
import type { ReadyContract } from "../deployments.ts";
import { argAddress, argBigint, argBytes32, argNumber, argString, byChainOrder, type ChainEvent } from "../events.ts";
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
};

type Admission = { event: ChainEvent; key: `0x${string}`; role: string; imageId: `0x${string}`; expiresAt: number; route: number; operator: `0x${string}` };

const ROLE_ORDER = (role: string): number => (role === "inference" ? 0 : role === "fleet-host" ? 1 : role === "verifier" ? 3 : 2);

export function buildMachines(input: MachinesInput): MachinesResponse {
  const images = new Map<string, { allowed: boolean; composeHash: `0x${string}` | null; osId: `0x${string}` | null }>();
  const revokedAt = new Map<string, ChainEvent>();
  const admissions = new Map<string, Admission[]>();
  const verdicts = new Map<string, ChainEvent>();

  for (const e of input.events) {
    try {
      switch (e.name) {
        case "ImageAllowed": {
          images.set(`${argString(e, "role")}|${argBytes32(e, "imageId")}`, {
            allowed: true,
            composeHash: argBytes32(e, "composeHash"),
            osId: argBytes32(e, "osId"),
          });
          break;
        }
        case "ImageDisallowed": {
          const k = `${argString(e, "role")}|${argBytes32(e, "imageId")}`;
          const prev = images.get(k);
          images.set(k, { allowed: false, composeHash: prev?.composeHash ?? null, osId: prev?.osId ?? null });
          break;
        }
        case "EnclaveRevoked":
          revokedAt.set(argAddress(e, "key"), e);
          break;
        case "EnclaveAdmitted": {
          const a: Admission = {
            event: e,
            key: argAddress(e, "key"),
            role: argString(e, "role"),
            imageId: argBytes32(e, "imageId"),
            expiresAt: argNumber(e, "expiresAt"),
            route: argNumber(e, "route"),
            operator: argAddress(e, "operator"),
          };
          const k = `${a.key}|${a.role}`;
          admissions.set(k, [...(admissions.get(k) ?? []), a]);
          break;
        }
        case "ValidationAnswered":
          verdicts.set(`${argAddress(e, "key")}|${argString(e, "role")}`, e);
          break;
        default:
          break;
      }
    } catch {
      // An event with an unexpected shape is skipped (a newer contract version).
    }
  }

  // The newest proof published on the machines topic for each (address, role).
  const proofs = new Map<string, { sequence: number; timestamp: string; osImage: string; vmSize: string }>();
  for (const m of input.machinesMessages) {
    const parsed = MachinesTopicMessageSchema.safeParse(m.json);
    if (!parsed.success || parsed.data.type !== "machine-proof") continue;
    proofs.set(`${parsed.data.address}|${parsed.data.role}`, {
      sequence: m.sequenceNumber,
      timestamp: m.consensusTimestamp,
      osImage: parsed.data.osImage,
      vmSize: parsed.data.vmSize,
    });
  }

  const machines: Machine[] = [];
  for (const list of admissions.values()) {
    const latest = list[list.length - 1]!;
    const image = images.get(`${latest.role}|${latest.imageId}`);
    const revoked = revokedAt.get(latest.key);
    let status: MachineStatus;
    if (revoked && byChainOrder(revoked, latest.event) > 0) status = "revoked";
    else if (image && !image.allowed) status = "image-withdrawn";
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
      operator: latest.operator === "0x0000000000000000000000000000000000000000" ? null : latest.operator,
      proof:
        proof && input.machinesTopic && isEntityId(input.machinesTopic)
          ? { topic: input.machinesTopic, sequence: proof.sequence, link: hashscanTransactionUrl(proof.timestamp) }
          : null,
      erc8004,
      ledgerTopic: input.ledgerTopics.get(latest.key) ?? null,
      hbarBalance: balance === undefined ? null : fmtAmount(balance, HBAR_DECIMALS),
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
