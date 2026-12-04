/**
 * The on-chain reads of the workstation (read-only, through the public relays): the machine
 * admissions (`EnclaveRegistry`), the skills (`SkillRegistry`), the votes (`ReceiptVotes`),
 * and what the I16 payTo check needs (`payToReadsFromChain` from the sdk).
 *
 * The ABIs below are the few functions we call, written by hand; a test checks each one
 * against the contracts' exported ABIs (`contracts/abi/*.json`), so they cannot drift.
 */
import {
  ENCLAVE_REGISTRY_READ_ABI,
  ERC8004_IDENTITY_READ_ABI,
  HEDERA_TESTNET_CHAIN_ID,
  SKILL_STATUSES,
  createJsonRpcClient,
  createMirrorNodeClient,
  payToReadsFromChain,
  type FetchLike,
  type JsonRpcClient,
  type MirrorNodeClient,
  type PayToReads,
  type SkillStatus,
} from "@am/sdk";
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import type { ResolvedConfig } from "./config.ts";

export const ENCLAVE_REGISTRY_ABI = parseAbi([
  "function isAdmitted(address key, string role) view returns (bool)",
  "struct Admission { bytes32 imageId; bytes32 hpkeKey; bytes32 quoteHash; uint64 admittedAt; uint64 expiresAt; uint64 hcsTopic; uint64 hcsSequence; uint8 route; }",
  "function admissionOf(address key, string role) view returns (Admission)",
]);

export const SKILL_REGISTRY_ABI = parseAbi([
  "struct Skill { address creator; uint64 price; uint8 status; uint16 creatorBps; uint16 operatorBps; uint16 platformBps; uint64 publishedAt; uint64 updatedAt; bytes32 manifestHash; bytes32 packageHash; bytes32 imageId; bytes32 measuredImageId; bytes32 measuredPackageHash; bytes32 reportHash; }",
  "function get(string id, string version) view returns (Skill)",
  "function latest(string id) view returns (string version, Skill skill)",
]);

export const RECEIPT_VOTES_ABI = parseAbi([
  "struct Receipt { uint16 version; string role; string skillVersion; address payer; uint256 amount; string payment; bytes32 requestHash; bytes32 responseHash; bytes32 gpuCheckHash; uint64 timestamp; bytes32 nonce; }",
  "function vote(Receipt receipt, bytes signature, uint8 rating) returns (bytes32 receiptHash)",
  // `isUsed` also asks the deployments this one replaces (`previous`), so a receipt votes once overall.
  "function isUsed(bytes32 receiptHash) view returns (bool)",
  "function averageRatingX100(string skillId) view returns (uint256)",
]);

/** `SkillRegistry.Status` in the contract's order (None = 0). */
const STATUS_BY_INDEX: Array<SkillStatus | "none"> = ["none", ...SKILL_STATUSES];

export type Admission = {
  hpkeKey: `0x${string}`;
  admittedAt: number;
  expiresAt: number;
};

export type SkillOnChain = {
  version: string;
  status: SkillStatus | "none";
  creator: `0x${string}`;
  /** Circle USDC base units (micro-USDC). */
  price: bigint;
  split: { creator: number; operator: number; platform: number };
  manifestHash: `0x${string}`;
  packageHash: `0x${string}`;
  imageId: `0x${string}`;
  reportHash: `0x${string}`;
};

/** Everything the bridge and the MCP read on chain. Tests replace it with a fake. */
export type ChainReads = PayToReads & {
  /** `eth_chainId`: 296 on Hedera testnet; anything else is refused (testnet only). */
  chainId(): Promise<number>;
  admissionOf(address: string, role: string): Promise<Admission | null>;
  /** The latest version of a skill; null when the id was never published. */
  skillLatest(id: string): Promise<SkillOnChain | null>;
  skillGet(id: string, version: string): Promise<SkillOnChain | null>;
  receiptUsed(receiptHash: `0x${string}`): Promise<boolean>;
  averageRatingX100(skillId: string): Promise<bigint>;
};

export class NotDeployedError extends Error {
  override name = "NotDeployedError";
}

const ZERO32 = `0x${"00".repeat(32)}`;

function need(address: string | null, name: string): Hex {
  if (address === null) throw new NotDeployedError(`${name} is not deployed yet (no address in deployments/hedera-testnet.json or config.json)`);
  return address as Hex;
}

type RawSkill = {
  creator: string;
  price: bigint;
  status: number;
  creatorBps: number;
  operatorBps: number;
  platformBps: number;
  manifestHash: string;
  packageHash: string;
  imageId: string;
  reportHash: string;
};

function toSkill(version: string, raw: RawSkill): SkillOnChain | null {
  const status = STATUS_BY_INDEX[raw.status] ?? "none";
  if (status === "none") return null;
  return {
    version,
    status,
    creator: raw.creator.toLowerCase() as `0x${string}`,
    price: raw.price,
    split: { creator: raw.creatorBps, operator: raw.operatorBps, platform: raw.platformBps },
    manifestHash: raw.manifestHash.toLowerCase() as `0x${string}`,
    packageHash: raw.packageHash.toLowerCase() as `0x${string}`,
    imageId: raw.imageId.toLowerCase() as `0x${string}`,
    reportHash: raw.reportHash.toLowerCase() as `0x${string}`,
  };
}

export function chainReadsFrom(options: {
  rpc: JsonRpcClient;
  mirror: Pick<MirrorNodeClient, "getEvmAddress">;
  contracts: { enclaveRegistry: string | null; skillRegistry: string | null; receiptVotes: string | null };
  identityRegistry: string;
}): ChainReads {
  const { rpc, contracts } = options;
  const payTo = (): PayToReads =>
    payToReadsFromChain({
      rpc,
      mirror: options.mirror,
      enclaveRegistry: need(contracts.enclaveRegistry, "EnclaveRegistry"),
      identityRegistry: options.identityRegistry,
    });
  return {
    chainId: () => rpc.chainId(),
    evmAddressOf: (accountId) => options.mirror.getEvmAddress(accountId),
    async isAdmitted(address, role) {
      const to = need(contracts.enclaveRegistry, "EnclaveRegistry");
      const data = encodeFunctionData({ abi: ENCLAVE_REGISTRY_ABI, functionName: "isAdmitted", args: [address as Hex, role] });
      return decodeFunctionResult({ abi: ENCLAVE_REGISTRY_ABI, functionName: "isAdmitted", data: await rpc.ethCall({ to, data }) });
    },
    agentWalletOf: (agentId) => payTo().agentWalletOf(agentId),
    async admissionOf(address, role) {
      const to = need(contracts.enclaveRegistry, "EnclaveRegistry");
      const data = encodeFunctionData({ abi: ENCLAVE_REGISTRY_ABI, functionName: "admissionOf", args: [address as Hex, role] });
      const a = decodeFunctionResult({ abi: ENCLAVE_REGISTRY_ABI, functionName: "admissionOf", data: await rpc.ethCall({ to, data }) });
      if (a.admittedAt === 0n || a.hpkeKey.toLowerCase() === ZERO32) return null;
      return { hpkeKey: a.hpkeKey.toLowerCase() as `0x${string}`, admittedAt: Number(a.admittedAt), expiresAt: Number(a.expiresAt) };
    },
    async skillLatest(id) {
      const to = need(contracts.skillRegistry, "SkillRegistry");
      const data = encodeFunctionData({ abi: SKILL_REGISTRY_ABI, functionName: "latest", args: [id] });
      const [version, raw] = decodeFunctionResult({ abi: SKILL_REGISTRY_ABI, functionName: "latest", data: await rpc.ethCall({ to, data }) });
      return version === "" ? null : toSkill(version, raw);
    },
    async skillGet(id, version) {
      const to = need(contracts.skillRegistry, "SkillRegistry");
      const data = encodeFunctionData({ abi: SKILL_REGISTRY_ABI, functionName: "get", args: [id, version] });
      return toSkill(version, decodeFunctionResult({ abi: SKILL_REGISTRY_ABI, functionName: "get", data: await rpc.ethCall({ to, data }) }));
    },
    async receiptUsed(receiptHash) {
      const to = need(contracts.receiptVotes, "ReceiptVotes");
      const data = encodeFunctionData({ abi: RECEIPT_VOTES_ABI, functionName: "isUsed", args: [receiptHash] });
      return decodeFunctionResult({ abi: RECEIPT_VOTES_ABI, functionName: "isUsed", data: await rpc.ethCall({ to, data }) });
    },
    async averageRatingX100(skillId) {
      const to = need(contracts.receiptVotes, "ReceiptVotes");
      const data = encodeFunctionData({ abi: RECEIPT_VOTES_ABI, functionName: "averageRatingX100", args: [skillId] });
      return decodeFunctionResult({ abi: RECEIPT_VOTES_ABI, functionName: "averageRatingX100", data: await rpc.ethCall({ to, data }) });
    },
  };
}

/** The real reads, from the resolved config (public relays and the mirror node, no key). */
export function chainReadsFromConfig(config: ResolvedConfig, fetchFn?: FetchLike): { reads: ChainReads; rpc: JsonRpcClient; mirror: MirrorNodeClient } {
  const rpc = createJsonRpcClient({ relays: config.jsonRpcUrls, ...(fetchFn ? { fetch: fetchFn } : {}) });
  const mirror = createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl, ...(fetchFn ? { fetch: fetchFn } : {}) });
  return { reads: chainReadsFrom({ rpc, mirror, contracts: config.contracts, identityRegistry: config.identityRegistry }), rpc, mirror };
}

/** Refuses any network other than Hedera testnet (chain 296). */
export async function assertTestnet(reads: Pick<ChainReads, "chainId">): Promise<void> {
  const id = await reads.chainId();
  if (id !== HEDERA_TESTNET_CHAIN_ID) throw new Error(`the JSON-RPC relay answers chain ${id}, not Hedera testnet (${HEDERA_TESTNET_CHAIN_ID}): refused`);
}

/** The sdk's read ABIs, re-exported for the ABI check test. */
export const SDK_READ_ABIS = { enclaveRegistry: ENCLAVE_REGISTRY_READ_ABI, identity: ERC8004_IDENTITY_READ_ABI };
