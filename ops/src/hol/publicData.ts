/**
 * The public data a listing is built from: our indexer's answers (`GET /api/machines`,
 * `/api/skills`, `/api/ledger?agent=data-seller`, `/api/agents/<name>?owner=`), or the same JSON
 * bodies saved in one file (`--public-data`, for an offline dry run). Only the fields we use are
 * read; each is checked. A machine is listed only while the indexer says it is verified; a skill
 * only while its status is `verified` (a `flagged` skill is never pushed to an outside directory);
 * an agent only while it is not stopped.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { AI_PACK_UNITS, AI_UNIT_PRICES, AgentDetailSchema, aiModelLabel, formatUsdc, isEntityId, publicMachineUrl, type AgentDetail, type FetchLike } from "@am/sdk";
import { AGENT_TEMPLATE_TEXT, CAPABILITY, filteredSummary, type AgentListing, type Listing, type ServiceListing } from "./profiles.ts";

const Id = z.string().refine(isEntityId, "expected 0.0.x");
const Address = z.string().regex(/^0x[0-9a-f]{40}$/);
const Amount = z.string().regex(/^\d+(\.\d+)?$/);

const MachineSchema = z.object({
  address: Address,
  role: z.string().max(80),
  account: Id.nullable(),
  verified: z.boolean(),
  admittedAt: z.string().optional(),
  erc8004: z.object({ agentId: z.string().regex(/^\d{1,78}$/) }).passthrough().nullable(),
  publicUrl: z.string().nullable().optional(),
}).passthrough();
const MachinesBodySchema = z.object({ machines: z.array(MachineSchema).max(500) }).passthrough();

const SkillSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  status: z.string(),
  summary: z.string().max(400).nullable(),
  price: Amount,
  machine: z.object({ address: Address, account: Id.nullable(), verified: z.boolean() }).passthrough().nullable(),
}).passthrough();
const SkillsBodySchema = z.object({ skills: z.array(SkillSchema).max(500) }).passthrough();

const LedgerBodySchema = z.object({
  agents: z.array(z.object({ role: z.string(), address: Address, service: z.object({ price: Amount, since: z.string(), stopped: z.boolean() }).passthrough().nullable() }).passthrough()).max(200),
}).passthrough();

export type PublicMachine = z.infer<typeof MachineSchema>;
export type PublicData = {
  machines: PublicMachine[];
  skills: Array<z.infer<typeof SkillSchema>>;
  ledgerAgents: z.infer<typeof LedgerBodySchema>["agents"];
  /** By `<owner>/<name>`. */
  agents: Record<string, AgentDetail>;
};

export type Selection = { skills: string[]; dataSeller: boolean; gateway: boolean; agents: Array<{ owner: string; name: string }> };

/** Values the indexer may not have yet, given on the command line (public values only). */
export type Overrides = {
  /** Listing key (`skill:video-cut`, `data-seller`, `gateway`) → the machine's public https URL. */
  machineUrls: Record<string, string>;
  /** Listing key → the machine's ERC-8004 agent id (as its `GET /attestation` gives it). */
  agentIds: Record<string, string>;
};

export function agentKey(owner: string, name: string): string {
  return `${owner}/${name}`;
}

/** The public data file: `{ machines: <body of /api/machines>, skills: <…/api/skills>, ledger: <…/api/ledger>, agents: { "<owner>/<name>": <…/api/agents/<name>> } }`. */
export function parsePublicData(raw: unknown): PublicData {
  const doc = z.object({ machines: z.unknown(), skills: z.unknown(), ledger: z.unknown().optional(), agents: z.record(z.string(), z.unknown()).optional() }).parse(raw);
  const agents: Record<string, AgentDetail> = {};
  for (const [key, value] of Object.entries(doc.agents ?? {})) agents[key] = AgentDetailSchema.parse(value);
  return {
    machines: MachinesBodySchema.parse(doc.machines).machines,
    skills: SkillsBodySchema.parse(doc.skills).skills,
    ledgerAgents: doc.ledger === undefined ? [] : LedgerBodySchema.parse(doc.ledger).agents,
    agents,
  };
}

export function readPublicDataFile(path: string): PublicData {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`cannot read the public data file ${path}`);
  }
  try {
    return parsePublicData(raw);
  } catch (error) {
    const issue = error instanceof z.ZodError ? error.issues[0] : undefined;
    throw new Error(`the public data file ${path} does not fit: ${issue ? `${issue.path.join(".")}: ${issue.message}` : "invalid"}`);
  }
}

/** Reads what the selection needs from our indexer (read-only GETs). */
export async function fetchPublicData(apiBaseUrl: string, selection: Selection, fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<PublicData> {
  const api = apiBaseUrl.replace(/\/+$/, "");
  const get = async (path: string): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetchFn(`${api}${path}`, { headers: { accept: "application/json" } });
    } catch {
      throw new Error(`our API did not answer on ${path.split("?")[0]}`);
    }
    if (!response.ok) throw new Error(`our API answered HTTP ${response.status} on ${path.split("?")[0]}`);
    return response.json();
  };
  const raw: Record<string, unknown> = { machines: await get("/api/machines"), skills: selection.skills.length > 0 ? await get("/api/skills") : { skills: [] } };
  if (selection.dataSeller) raw["ledger"] = await get("/api/ledger?agent=data-seller&limit=1");
  const agents: Record<string, unknown> = {};
  for (const a of selection.agents) agents[agentKey(a.owner, a.name)] = await get(`/api/agents/${encodeURIComponent(a.name)}?owner=${encodeURIComponent(a.owner)}`);
  raw["agents"] = agents;
  return parsePublicData(raw);
}

/** The verified machine of a role: the newest admission when there are several. */
function machineOf(data: PublicData, role: string, address?: string): PublicMachine | null {
  const candidates = data.machines.filter((m) => m.role === role && m.verified && m.account !== null && (address === undefined || m.address === address));
  candidates.sort((a, b) => (b.admittedAt ?? "").localeCompare(a.admittedAt ?? ""));
  return candidates[0] ?? null;
}

type Built<T> = { listing: T | null; problems: string[] };

function machineFacts(key: string, machine: PublicMachine | null, overrides: Overrides): Built<{ address: string; account: string; url: string; agentId: string }> {
  if (machine === null || machine.account === null) return { listing: null, problems: [`${key}: no verified machine with an account in the indexer`] };
  const url = publicMachineUrl(overrides.machineUrls[key] ?? machine.publicUrl ?? null);
  const agentId = overrides.agentIds[key] ?? machine.erc8004?.agentId ?? null;
  const problems: string[] = [];
  if (url === null) problems.push(`${key}: no public https URL for its machine (give --machine ${key}=https://…)`);
  if (agentId === null || !/^\d{1,78}$/.test(agentId)) problems.push(`${key}: no ERC-8004 agent id for its machine (give --agent-id ${key}=<n>, from its GET /attestation)`);
  if (problems.length > 0 || url === null || agentId === null) return { listing: null, problems };
  return { listing: { address: machine.address, account: machine.account, url, agentId }, problems: [] };
}

export function skillListing(data: PublicData, id: string, site: string, overrides: Overrides): Built<ServiceListing> {
  const key = `skill:${id}`;
  const skill = data.skills.find((s) => s.id === id && s.status === "verified");
  if (!skill) return { listing: null, problems: [`${key}: not a verified skill in the indexer (a flagged or rejected skill is never listed)`] };
  if (skill.machine === null || !skill.machine.verified) return { listing: null, problems: [`${key}: its machine is not verified now`] };
  const facts = machineFacts(key, machineOf(data, key, skill.machine.address), overrides);
  if (!facts.listing) return { listing: null, problems: facts.problems };
  const f = facts.listing;
  return {
    listing: {
      kind: "skill",
      key,
      name: id,
      version: skill.version,
      role: key,
      summary: filteredSummary(skill.summary),
      machine: { address: f.address, account: f.account },
      erc8004AgentId: f.agentId,
      publicUrl: f.url,
      offers: [{ resource: `${f.url}/sealed/v1`, price: skill.price, per: "call (sealed HTTP, inner path /run)" }],
      page: `${site}/skills/${id}`,
      capabilities: id === "video-cut" ? [CAPABILITY.VIDEO_GENERATION, CAPABILITY.WORKFLOW_AUTOMATION] : [CAPABILITY.WORKFLOW_AUTOMATION],
      model: "none (a sealed program, no AI model)",
    },
    problems: [],
  };
}

export function dataSellerListing(data: PublicData, site: string, overrides: Overrides): Built<ServiceListing> {
  const key = "data-seller";
  const machine = machineOf(data, "data-seller");
  const facts = machineFacts(key, machine, overrides);
  if (!facts.listing) return { listing: null, problems: facts.problems };
  const f = facts.listing;
  const service = data.ledgerAgents.find((a) => a.role === "data-seller" && a.address === f.address)?.service ?? null;
  if (service?.stopped) return { listing: null, problems: [`${key}: it has stopped selling (its newest service change): not listed now`] };
  const price = service?.price ?? null;
  const note = "the price adapts to its books: the 402 answer names the price of now";
  return {
    listing: {
      kind: "data-seller",
      key,
      name: "data-seller",
      version: "1",
      role: "data-seller",
      summary: null,
      machine: { address: f.address, account: f.account },
      erc8004AgentId: f.agentId,
      publicUrl: f.url,
      offers: [
        { resource: `${f.url}/v1/snapshot`, price, per: "signed Hedera DeFi snapshot", priceNote: service ? `${note} (this one as of ${service.since})` : note },
        { resource: `${f.url}/sealed/v1`, price, per: "the same snapshot, sealed (inner path /v1/snapshot)", priceNote: note },
      ],
      page: `${site}/data-seller`,
      capabilities: [CAPABILITY.MARKET_INTELLIGENCE, CAPABILITY.DATA_INTEGRATION],
      model: "none (reads Hedera; buys its summaries from our gateway)",
    },
    problems: [],
  };
}

export function gatewayListing(data: PublicData, site: string, overrides: Overrides): Built<ServiceListing> {
  const key = "gateway";
  const facts = machineFacts(key, machineOf(data, "inference"), overrides);
  if (!facts.listing) return { listing: null, problems: facts.problems };
  const f = facts.listing;
  const offers = Object.entries(AI_UNIT_PRICES).flatMap(([model, unit]) => [
    { resource: `${f.url}/v1/credits`, price: formatUsdc(unit * BigInt(AI_PACK_UNITS)), per: `credit pack of ${AI_PACK_UNITS} calls of 1 MB or less, ${aiModelLabel(model)} (${model})` },
    { resource: `${f.url}/sealed/v1`, price: formatUsdc(unit), per: `one sealed call of 1 MB or less, ${aiModelLabel(model)} (${model}); a larger call costs this per started MB` },
  ]);
  return {
    listing: {
      kind: "gateway",
      key,
      name: "gateway",
      version: "1",
      role: "inference",
      summary: null,
      machine: { address: f.address, account: f.account },
      erc8004AgentId: f.agentId,
      publicUrl: f.url,
      offers,
      page: `${site}/inference`,
      capabilities: [CAPABILITY.TEXT_GENERATION, CAPABILITY.API_INTEGRATION],
      model: Object.keys(AI_UNIT_PRICES).map(aiModelLabel).join(", "),
    },
    problems: [],
  };
}

export function agentListing(data: PublicData, owner: string, name: string, site: string): Built<AgentListing> {
  const key = `agent:${agentKey(owner, name)}`;
  const a = data.agents[agentKey(owner, name)];
  if (!a) return { listing: null, problems: [`${key}: not found in the indexer`] };
  if (a.owner !== owner || a.name !== name) return { listing: null, problems: [`${key}: the indexer answered for another agent`] };
  if (a.state === "stopped") return { listing: null, problems: [`${key}: stopped: not listed`] };
  const text = AGENT_TEMPLATE_TEXT[a.template];
  if (!text) return { listing: null, problems: [`${key}: template "${a.template}" has no fixed description of ours: not listed`] };
  const vault = a.vault === null ? null : a.vault;
  return {
    listing: {
      kind: "agent",
      key,
      name,
      owner,
      template: a.template,
      aiModel: a.aiModel,
      account: a.account,
      vault,
      rulesHash: a.rulesHash,
      hostAccount: a.host?.account ?? null,
      journalTopic: a.journalTopic,
      ordersTopic: a.ordersTopic,
      erc8004AgentId: a.erc8004AgentId,
      page: `${site}/agents/${name}?owner=${owner}`,
      capabilities: text.capabilities,
      plain: text.plain,
    },
    problems: [],
  };
}

/** The listings of a selection, in the order of the spec: skills (video-cut first), data seller, gateway, agents. */
export function buildListings(data: PublicData, selection: Selection, site: string, overrides: Overrides): { listings: Listing[]; problems: string[] } {
  const results: Array<Built<Listing>> = [
    ...[...selection.skills].sort((a, b) => (a === "video-cut" ? -1 : b === "video-cut" ? 1 : 0)).map((id) => skillListing(data, id, site, overrides)),
    ...(selection.dataSeller ? [dataSellerListing(data, site, overrides)] : []),
    ...(selection.gateway ? [gatewayListing(data, site, overrides)] : []),
    ...selection.agents.map((a) => agentListing(data, a.owner, a.name, site)),
  ];
  return { listings: results.flatMap((r) => (r.listing ? [r.listing] : [])), problems: results.flatMap((r) => r.problems) };
}
