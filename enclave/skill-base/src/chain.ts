/**
 * What the gate reads on Hedera (read-only, through the JSON-RPC relays and the mirror node):
 * - `SkillRegistry.get(id, version)`: the price, the split, the creator, the manifest hash, the status;
 * - `EnclaveRegistry.operatorOf(machine)` (the operator's part) and `SkillRegistry.owner()` (the platform's part);
 * - `EnclaveRegistry.isAdmitted` / `admissionOf` (the gateway's HPKE key for the plan purchase, I1, I16);
 * - the ERC-8004 agent wallet (I16), and the mirror node's account ↔ EVM address links;
 * - the machine's own Circle USDC balance (mirror node), before it buys a plan (B15).
 *
 * The ABIs are the few functions called, written by hand (the gate image holds no `contracts/`);
 * a test checks each one against `contracts/abi/*.json`.
 */
import {
  createJsonRpcClient,
  createMirrorNodeClient,
  fromLongZeroAddress,
  HEDERA_TESTNET_EXTERNAL,
  payToReadsFromChain,
  SKILL_STATUSES,
  type JsonRpcClient,
  type MirrorNodeClient,
  type PayToReads,
  type SkillStatus,
} from "@am/sdk";
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Abi, type Hex } from "viem";

export const SKILL_REGISTRY_ABI = parseAbi([
  "struct Skill { address creator; uint64 price; uint8 status; uint16 creatorBps; uint16 operatorBps; uint16 platformBps; uint64 publishedAt; uint64 updatedAt; bytes32 manifestHash; bytes32 packageHash; bytes32 imageId; bytes32 measuredImageId; bytes32 measuredPackageHash; bytes32 reportHash; }",
  "function get(string id, string version) view returns (Skill)",
  "function owner() view returns (address)",
]);

export const ENCLAVE_REGISTRY_ABI = parseAbi([
  "function isAdmitted(address key, string role) view returns (bool)",
  "struct Admission { bytes32 imageId; bytes32 hpkeKey; bytes32 quoteHash; uint64 admittedAt; uint64 expiresAt; uint64 hcsTopic; uint64 hcsSequence; uint8 route; }",
  "function admissionOf(address key, string role) view returns (Admission)",
  "function operatorOf(address key) view returns (address)",
]);

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const STATUS_BY_INDEX: Array<SkillStatus | "none"> = ["none", ...SKILL_STATUSES];

export type SkillRecord = {
  status: SkillStatus | "none";
  creator: `0x${string}`;
  /** Circle USDC base units. */
  price: bigint;
  split: { creator: number; operator: number; platform: number };
  manifestHash: Hex;
};

export type GateChainReads = PayToReads & {
  skill(id: string, version: string): Promise<SkillRecord | null>;
  /** The operator the machine named on `EnclaveRegistry`; null if none. */
  operatorOf(machine: string): Promise<`0x${string}` | null>;
  /** The platform: `SkillRegistry`'s owner. */
  platform(): Promise<`0x${string}`>;
  admissionOf(address: string, role: string): Promise<{ hpkeKey: Hex; expiresAt: number } | null>;
  /** The Hedera account of an EVM address (its long-zero form, or the mirror node's lookup); null if none. */
  accountIdOf(evmAddress: string): Promise<string | null>;
  /**
   * An account's Circle USDC balance (base units, mirror node); `0n` when it is not associated
   * with USDC. Optional: a gate without it never checks its balance before a plan purchase (and
   * never keeps a plan's price out of a split).
   */
  usdcBalanceOf?(accountId: string): Promise<bigint>;
};

export function gateChainReads(options: {
  rpc: JsonRpcClient;
  mirror: MirrorNodeClient;
  skillRegistry: string;
  enclaveRegistry: string;
  identityRegistry: string;
}): GateChainReads {
  const { rpc, mirror } = options;
  const call = async <T>(to: string, abi: Abi, functionName: string, args: readonly unknown[]): Promise<T> => {
    const data = encodeFunctionData({ abi, functionName, args } as Parameters<typeof encodeFunctionData>[0]);
    const result = await rpc.ethCall({ to, data });
    return decodeFunctionResult({ abi, functionName, data: result } as Parameters<typeof decodeFunctionResult>[0]) as T;
  };
  return {
    ...payToReadsFromChain({ rpc, mirror, enclaveRegistry: options.enclaveRegistry, identityRegistry: options.identityRegistry }),
    async skill(id, version) {
      const s = await call<{ creator: Hex; price: bigint; status: number; creatorBps: number; operatorBps: number; platformBps: number; manifestHash: Hex }>(
        options.skillRegistry,
        SKILL_REGISTRY_ABI,
        "get",
        [id, version],
      );
      const status = STATUS_BY_INDEX[s.status] ?? "none";
      if (status === "none") return null;
      return {
        status,
        creator: s.creator.toLowerCase() as `0x${string}`,
        price: s.price,
        split: { creator: s.creatorBps, operator: s.operatorBps, platform: s.platformBps },
        manifestHash: s.manifestHash.toLowerCase() as Hex,
      };
    },
    async operatorOf(machine) {
      const operator = await call<Hex>(options.enclaveRegistry, ENCLAVE_REGISTRY_ABI, "operatorOf", [machine]);
      return operator.toLowerCase() === ZERO_ADDRESS ? null : (operator.toLowerCase() as `0x${string}`);
    },
    async platform() {
      return (await call<Hex>(options.skillRegistry, SKILL_REGISTRY_ABI, "owner", [])).toLowerCase() as `0x${string}`;
    },
    async admissionOf(address, role) {
      const a = await call<{ hpkeKey: Hex; expiresAt: bigint }>(options.enclaveRegistry, ENCLAVE_REGISTRY_ABI, "admissionOf", [address, role]);
      if (/^0x0{64}$/.test(a.hpkeKey)) return null;
      return { hpkeKey: a.hpkeKey.toLowerCase() as Hex, expiresAt: Number(a.expiresAt) };
    },
    async accountIdOf(evmAddress) {
      const longZero = fromLongZeroAddress(evmAddress);
      if (longZero !== null) return longZero;
      return (await mirror.getAccount(evmAddress))?.account ?? null;
    },
    async usdcBalanceOf(accountId) {
      return (await mirror.getTokenBalance(accountId, HEDERA_TESTNET_EXTERNAL.usdc.tokenId)) ?? 0n;
    },
  };
}

/** The real reads, from the relays and the mirror node. */
export function createGateChainReads(options: { rpcUrls: string[]; mirrorUrl: string; skillRegistry: string; enclaveRegistry: string; identityRegistry: string }): GateChainReads {
  return gateChainReads({
    rpc: createJsonRpcClient({ relays: options.rpcUrls }),
    mirror: createMirrorNodeClient({ baseUrl: options.mirrorUrl }),
    skillRegistry: options.skillRegistry,
    enclaveRegistry: options.enclaveRegistry,
    identityRegistry: options.identityRegistry,
  });
}
