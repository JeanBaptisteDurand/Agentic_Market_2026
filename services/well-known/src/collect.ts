/**
 * Reads the inputs at deploy time: the published skills from our API (`GET /api/skills`, then the
 * exact manifest bytes of each), each checked against `SkillRegistry` on Hedera when the
 * deployments name it (I5: the manifest's keccak256 must be the one on chain; the status is the
 * chain's). Only `verified` and `flagged` skills are listed.
 */
import { keccak256 } from "viem";
import { readPublished } from "@am/verifier";
import { publicMachineUrl, type Deployments, type FetchLike } from "@am/sdk";
import type { PublishedSkill } from "./generate.ts";

const MANIFEST_MAX_BYTES = 64 * 1024;
const STATUS = { 2: "verified", 3: "flagged" } as const;

export type CollectResult = { skills: PublishedSkill[] | null; problems: string[] };

export async function collectSkills(options: { apiBaseUrl: string; deployments: Deployments | null; fetch?: FetchLike; backupRelayUrl?: string | null; chainCheck?: boolean }): Promise<CollectResult> {
  const fetchFn: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const api = options.apiBaseUrl.replace(/\/+$/, "");
  const problems: string[] = [];
  let list: Array<{ id: string; version: string; status: string }>;
  try {
    const response = await fetchFn(`${api}/api/skills`, { headers: { accept: "application/json" } });
    if (!response.ok) return { skills: null, problems: [`the API answered HTTP ${response.status} on /api/skills`] };
    const body = (await response.json()) as { skills?: unknown };
    list = (Array.isArray(body.skills) ? body.skills : []).flatMap((s) => {
      const item = s as { id?: unknown; version?: unknown; status?: unknown };
      return typeof item.id === "string" && typeof item.version === "string" && typeof item.status === "string" ? [{ id: item.id, version: item.version, status: item.status }] : [];
    });
  } catch {
    return { skills: null, problems: ["the API did not answer on /api/skills"] };
  }
  const skills: PublishedSkill[] = [];
  for (const item of list) {
    if (item.status !== "verified" && item.status !== "flagged") continue;
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(item.id) || !/^\d+\.\d+\.\d+$/.test(item.version)) continue;
    let bytes: Uint8Array;
    try {
      const response = await fetchFn(`${api}/api/skills/${item.id}/manifest?version=${item.version}`, {});
      if (!response.ok) {
        problems.push(`no manifest bytes for ${item.id} ${item.version}`);
        continue;
      }
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      problems.push(`no manifest bytes for ${item.id} ${item.version}`);
      continue;
    }
    if (bytes.length > MANIFEST_MAX_BYTES) {
      problems.push(`the manifest of ${item.id} is too large`);
      continue;
    }
    let status: "verified" | "flagged" = item.status;
    const registry = options.deployments?.contracts.SkillRegistry;
    if (options.chainCheck !== false && registry) {
      const onChain = await readPublished({ skillRegistry: registry.address, id: item.id, version: item.version, backupRelayUrl: options.backupRelayUrl ?? null, ...(options.fetch ? { fetch: options.fetch } : {}) }).catch(() => null);
      if (onChain === null) {
        problems.push(`${item.id} ${item.version} could not be read in SkillRegistry`);
        continue;
      }
      if (onChain.manifestHash !== keccak256(bytes).toLowerCase()) {
        problems.push(`the manifest served for ${item.id} is not the one registered on Hedera (I5): left out`);
        continue;
      }
      const chainStatus = STATUS[onChain.status as 2 | 3];
      if (chainStatus === undefined) continue;
      status = chainStatus;
    }
    skills.push({ manifestBytes: bytes, status });
  }
  return { skills, problems };
}

/**
 * The data seller's public URL, as our API serves it (`GET /api/machines`: the URL its newest
 * machine-proof message published): the first verified `data-seller` machine whose URL is a public
 * https URL. Null when there is none or the API does not answer. The URL itself is never fetched.
 */
export async function collectDataSellerUrl(options: { apiBaseUrl: string; fetch?: FetchLike }): Promise<{ url: string | null; problems: string[] }> {
  const fetchFn: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const api = options.apiBaseUrl.replace(/\/+$/, "");
  try {
    const response = await fetchFn(`${api}/api/machines`, { headers: { accept: "application/json" } });
    if (!response.ok) return { url: null, problems: [`the API answered HTTP ${response.status} on /api/machines`] };
    const body = (await response.json()) as { machines?: unknown };
    for (const m of Array.isArray(body.machines) ? body.machines : []) {
      const machine = m as { role?: unknown; verified?: unknown; publicUrl?: unknown };
      if (machine.role !== "data-seller" || machine.verified !== true) continue;
      const url = publicMachineUrl(machine.publicUrl);
      if (url !== null) return { url, problems: [] };
    }
    return { url: null, problems: [] };
  } catch {
    return { url: null, problems: ["the API did not answer on /api/machines"] };
  }
}
