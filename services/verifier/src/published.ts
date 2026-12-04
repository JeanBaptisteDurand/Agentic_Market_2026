/**
 * The fingerprints a creator published in `SkillRegistry` (`get(id, version)`), read through the
 * server relays (Hashio, the keyed backup, thirdweb).
 */
import { createJsonRpcClient, serverRelays, type FetchLike } from "@am/sdk";
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { Published } from "./types.ts";

export const SKILL_REGISTRY_READ_ABI = parseAbi([
  "struct Skill { address creator; uint64 price; uint8 status; uint16 creatorBps; uint16 operatorBps; uint16 platformBps; uint64 publishedAt; uint64 updatedAt; bytes32 manifestHash; bytes32 packageHash; bytes32 imageId; bytes32 measuredImageId; bytes32 measuredPackageHash; bytes32 reportHash; }",
  "function get(string id, string version) view returns (Skill)",
]);

export type PublishedEntry = Published & { manifestHash: `0x${string}`; status: number };

/** Null when the version was never published (status None). */
export async function readPublished(options: { skillRegistry: string; id: string; version: string; backupRelayUrl?: string | null; fetch?: FetchLike }): Promise<PublishedEntry | null> {
  const rpc = createJsonRpcClient({ relays: serverRelays(options.backupRelayUrl ?? null), ...(options.fetch ? { fetch: options.fetch } : {}) });
  const data = encodeFunctionData({ abi: SKILL_REGISTRY_READ_ABI, functionName: "get", args: [options.id, options.version] });
  const skill = decodeFunctionResult({ abi: SKILL_REGISTRY_READ_ABI, functionName: "get", data: await rpc.ethCall({ to: options.skillRegistry, data }) });
  if (skill.status === 0) return null;
  return {
    imageId: skill.imageId.toLowerCase() as `0x${string}`,
    packageHash: skill.packageHash.toLowerCase() as `0x${string}`,
    manifestHash: skill.manifestHash.toLowerCase() as `0x${string}`,
    status: skill.status,
  };
}
