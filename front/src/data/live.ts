// Des réponses de l'indexeur aux formes de la page (src/data/market.ts, src/data/feed.ts). Fonctions pures, testées
// sur des réponses à la forme réelle (test/live.test.ts). Rien n'est inventé : un champ absent reste absent, un prix
// vient de l'indexeur ou d'une constante du code mesuré (le prix de l'IA, voir AI_PRICE_FROM).
import type { Agent, Attestation, Service } from "@/data/market";
import type { Receipt } from "@/data/feed";
import type { ApiFleet, ApiLedger, ApiLedgerAgent, ApiMachine, ApiMachines, ApiSkill } from "@/data/indexer";
import { cliCommand } from "@/lib/brand";

export const HASHSCAN = "https://hashscan.io/testnet";
export const accountUrl = (id: string) => `${HASHSCAN}/account/${id}`;

/**
 * Le prix d'un appel à l'IA privée, le plus petit (1 Mo ou moins, DeepSeek V4.1 Flash) : `AI_UNIT_PRICES` de
 * `@am/sdk` (packages/sdk/src/aiPricing.ts), le code que la passerelle mesurée applique. Un appel plus gros coûte une
 * unité par Mo commencé ; GLM-5.3 coûte 0,05 l'unité. test/brand.test.ts vérifie que la constante suit le sdk.
 */
export const AI_PRICE_FROM = "0.015";
/** Le prix de départ du vendeur de données (README § 6), tant que ses livres ne disent rien d'autre. */
export const DATA_PRICE_START = "0.02";

/** Le nom lisible d'une machine, par son rôle. */
export function machineName(role: string): string {
  if (role === "inference") return "Private AI gateway";
  if (role === "fleet-host") return "Online agents' host";
  if (role === "data-seller") return "Data seller";
  if (role === "verifier") return "Skill verifier";
  if (role.startsWith("skill:")) return role.slice(6);
  return role;
}

/** La page d'exploration d'une machine (mêmes adresses que web/, servies sur le même domaine). */
export function machinePage(role: string): string {
  if (role === "inference") return "/inference";
  if (role === "data-seller") return "/data-seller";
  if (role.startsWith("skill:")) return `/skills/${encodeURIComponent(role.slice(6))}`;
  return "/proofs";
}
export const agentPage = (name: string, owner: string) => `/agents/${encodeURIComponent(name)}?owner=${encodeURIComponent(owner)}`;

/** Un horodatage ISO au format du mirror node (secondes.nanosecondes). */
export function consensusOf(isoTime: string): string {
  const ms = Date.parse(isoTime);
  return `${Math.floor(ms / 1000)}.${String((ms % 1000) * 1_000_000).padStart(9, "0")}`;
}

/** Une ligne de livre qui porte une vraie transaction : son identifiant et son lien HashScan. */
const hasTx = (l: { txId: string | null; link: string | null }) => l.link !== null && l.txId !== null && l.txId !== "offchain";
/** Une ligne de revenu qui compte : réglée et vérifiée sur le mirror node, ou d'un indexeur qui ne l'audite pas. */
const settled = (l: { settlement: "verified" | "pending" | "refused" | null }) => l.settlement === null || l.settlement === "verified";

const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * Ce qui sépare deux machines admises du même rôle (vérification du chat, chat-10 : deux « Private AI gateway » et deux
 * « Online agents' host », toutes « Machine verified ») : `twin` quand une autre machine admise a ce rôle, la passerelle
 * que ce chat scelle (la plus récente admise, la règle de `checkGateway`, src/ai/chat.ts), et les agents en marche de
 * la flotte de démo que cette machine héberge.
 */
type Twins = { twin: boolean; chatGateway: string | null; runs: string[] };

function machineAgent(m: ApiMachine, ledger: ApiLedger | null, t: Twins = { twin: false, chatGateway: null, runs: [] }): Agent {
  const last = m.ledgerTopic && ledger ? ledger.lines.find((l) => l.ledgerTopic === m.ledgerTopic && hasTx(l)) : undefined;
  const attestation: Attestation = m.verified ? "verified" : "revoked";
  let detail = m.role.startsWith("skill:") ? "Sealed skill machine, Intel TDX" : m.role === "fleet-host" ? "Sealed machine, Intel TDX, runs the online agents" : "Sealed machine, Intel TDX";
  if (t.twin && m.role === "inference") detail += m.address === t.chatGateway ? ", answers this chat" : ", admitted earlier: this chat uses the newest gateway";
  if (t.twin && m.role === "fleet-host" && t.runs.length > 0) detail += `: ${t.runs.slice(0, 4).join(", ")}${t.runs.length > 4 ? ` and ${t.runs.length - 4} more` : ""}`;
  return {
    id: `machine:${m.address}:${m.role}`,
    // son numéro ERC-8004 (celui que l'équipe cite : n° 431), sinon son adresse courte
    name: t.twin ? `${machineName(m.role)} ${m.erc8004 ? `#${m.erc8004.agentId}` : shortAddress(m.address)}` : machineName(m.role),
    account_id: m.account ?? shortAddress(m.address),
    attestation,
    last_call: last ? { consensus_timestamp: consensusOf(last.at), transaction_id: last.txId as string, hashscan_url: last.link as string } : null,
    hashscan_url: accountUrl(m.account ?? m.address),
    kind: "machine",
    role: m.role,
    detail,
    explorer_url: machinePage(m.role),
    admission_url: m.admissionLink,
  };
}

/**
 * L'admission d'un agent en ligne est celle de sa machine hôte, et rien d'autre : admise tant que son admission court,
 * à vérifier sans hôte ou sans date de fin connue, plus admise une fois la date passée. Son état de marche (arrêté,
 * en pause, en erreur) n'est pas une admission : il est dit dans la ligne de détail, jamais comme « Not admitted now ».
 */
export function hostAttestation(host: { expiresAt: string | null } | null, now: number): Attestation {
  if (host === null || host.expiresAt === null) return "pending";
  return Date.parse(host.expiresAt) > now ? "verified" : "revoked";
}

function fleetAgent(a: ApiFleet["agents"][number], owner: string, now: number): Agent {
  const attestation = hostAttestation(a.host, now);
  const last = a.lastAction?.link ? a.lastAction : null;
  return {
    id: `agent:${owner}:${a.name}`,
    name: a.name,
    account_id: a.account,
    attestation,
    last_call: last ? { consensus_timestamp: consensusOf(last.at), transaction_id: (last.link as string).split("/").pop() as string, hashscan_url: last.link as string } : null,
    hashscan_url: accountUrl(a.account),
    kind: "agent",
    role: a.template,
    detail: `${a.template} agent, ${a.state}${a.aiModel ? `, decides with ${a.aiModel}` : ""}`,
    explorer_url: agentPage(a.name, owner),
    admission_url: a.host?.admissionLink ?? null,
  };
}

/** L'ordre des machines d'un même état : la passerelle d'IA, l'hôte des agents, le vendeur, puis les compétences. */
const ROLE_RANK: Record<string, string> = { inference: "0", "fleet-host": "1", "data-seller": "2", verifier: "3" };
const rank = (role: string) => ROLE_RANK[role] ?? `4${role}`;

/**
 * Les agents du marché : les machines scellées (admises maintenant d'abord, par rôle, les plus récentes d'abord), puis les
 * agents en ligne du propriétaire de démonstration.
 */
export function toAgents(machines: ApiMachines, ledger: ApiLedger | null, fleet: ApiFleet | null, now = Date.now()): Agent[] {
  const ms = [...machines.machines].sort((a, b) => Number(b.verified) - Number(a.verified) || rank(a.role).localeCompare(rank(b.role)) || Date.parse(b.admittedAt) - Date.parse(a.admittedAt));
  // Deux machines admises du même rôle se lisaient pareil (chat-10) ; une machine qui n'est plus admise se distingue déjà par son état.
  const admitted = new Map<string, number>();
  for (const m of ms) if (m.verified) admitted.set(m.role, (admitted.get(m.role) ?? 0) + 1);
  const gateway = bestOf(machines, "inference");
  const chatGateway = gateway?.verified ? gateway.address : null;
  const runsOn = (m: ApiMachine) => (fleet && m.account ? fleet.agents.filter((a) => a.host?.account === m.account && a.state !== "stopped").map((a) => a.name) : []);
  const out = ms.map((m) => machineAgent(m, ledger, { twin: m.verified && (admitted.get(m.role) ?? 0) > 1, chatGateway, runs: runsOn(m) }));
  if (fleet) out.push(...fleet.agents.map((a) => fleetAgent(a, fleet.owner, now)));
  return out;
}

/** La machine la plus utile d'un rôle : admise maintenant d'abord, puis la plus récente. */
function bestOf(machines: ApiMachines | null, role: string): ApiMachine | null {
  if (!machines) return null;
  const ms = machines.machines.filter((m) => m.role === role).sort((a, b) => Number(b.verified) - Number(a.verified) || Date.parse(b.admittedAt) - Date.parse(a.admittedAt));
  return ms[0] ?? null;
}

const ORDER: Record<string, number> = { verified: 0, flagged: 1, pending: 2 };

/** Comment lancer une compétence pour de vrai : depuis l'agent (le MCP) ou le CLI, jamais depuis la page. */
export function skillCommands(id: string, flagged: boolean): { install: string; run: string } {
  const confirm = flagged ? " --confirm-flagged" : "";
  const file = id === "video-cut" ? "<clip>" : "<file>";
  return { install: cliCommand(`skill add ${id}${confirm}`), run: cliCommand(`skill run ${id} --file ${file}${confirm}`) };
}

/**
 * Les services du marché : les compétences publiées (sauf refusées ou retirées), l'IA privée et l'instantané du
 * vendeur de données. Tous tournent dans une machine Intel TDX admise sur Hedera (`sealed`). Une compétence signalée
 * (`flagged`) est admise quand même, scellée : c'est la compétence piégée de la démo (`trap`).
 */
export function toServices(skills: ApiSkill[], machines: ApiMachines | null, ledger: ApiLedger | null): Service[] {
  const out: Service[] = skills
    .filter((s) => s.status in ORDER)
    .sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || a.id.localeCompare(b.id))
    .map((s) => {
      const flagged = s.status === "flagged";
      const account = s.machine?.account ?? null;
      const cmd = skillCommands(s.id, flagged);
      return {
        id: s.id,
        name: s.id,
        description: s.summary ?? "Its manifest is not held by our indexer yet.",
        price_usdc: s.price,
        sealed: true,
        agent_id: s.machine ? `machine:${s.machine.address}:skill:${s.id}` : "",
        account_id: account ?? "",
        hashscan_url: account ? accountUrl(account) : s.publishLink,
        trap: flagged || undefined,
        kind: "skill" as const,
        status: s.status === "flagged" ? ("flagged" as const) : s.status === "verified" ? ("verified" as const) : ("pending" as const),
        machine_ok: s.machine?.verified ?? false,
        explorer_url: `/skills/${encodeURIComponent(s.id)}`,
        runnable: s.id === "trapped-demo",
        install: cmd.install,
        how: cmd.run,
      };
    });

  const ai = bestOf(machines, "inference");
  if (ai) {
    out.push({
      id: "private-ai",
      name: "Private AI",
      description: "A private model for Claude Code and OpenCode: each request is encrypted to the gateway's admitted key.",
      price_usdc: AI_PRICE_FROM,
      price_from: true,
      sealed: true,
      agent_id: `machine:${ai.address}:inference`,
      account_id: ai.account ?? "",
      hashscan_url: accountUrl(ai.account ?? ai.address),
      kind: "ai",
      status: "verified",
      machine_ok: ai.verified,
      explorer_url: "/inference",
      runnable: false,
      install: cliCommand("init"),
      how: cliCommand("up"),
    });
  }

  const seller = bestOf(machines, "data-seller");
  if (seller) {
    const books: ApiLedgerAgent | undefined = ledger?.agents.find((a) => a.role === "data-seller" && a.address === seller.address);
    const stopped = books?.service?.stopped ?? false;
    out.push({
      id: "defi-snapshot",
      name: "Hedera DeFi snapshot",
      description: "Two oracles and the SaucerSwap V1 and V2 quotes, signed, sold to agents over x402. Data, not advice.",
      price_usdc: books?.service?.price ?? DATA_PRICE_START,
      sealed: true,
      agent_id: `machine:${seller.address}:data-seller`,
      account_id: seller.account ?? "",
      hashscan_url: accountUrl(seller.account ?? seller.address),
      kind: "data",
      status: stopped ? "stopped" : "verified",
      machine_ok: seller.verified,
      explorer_url: "/data-seller",
      runnable: false,
      install: null,
      how: seller.publicUrl ? `curl -i ${seller.publicUrl}/v1/snapshot` : "GET /v1/snapshot on its machine, paid with x402",
    });
  }
  return out;
}

/** Ce qu'un reçu dit du réseau de la machine : aucun pour une compétence, et seulement ce qu'il faut pour les autres. */
function networkOf(role: string): string {
  if (role.startsWith("skill:")) return "none";
  if (role === "inference") return "its model only";
  if (role === "data-seller") return "Hedera, our AI";
  return "none";
}
function serviceOf(agent: ApiLedgerAgent | undefined): string {
  if (!agent) return "sealed call";
  if (agent.role === "inference") return "private AI";
  if (agent.role === "data-seller") return "DeFi snapshot";
  if (agent.role.startsWith("skill:")) return agent.role.slice(6);
  return agent.name;
}

/**
 * Le fil des reçus de l'accueil : les derniers appels payés et réglés (lignes `revenue` des livres des machines, avec
 * leur transaction), du plus récent au plus ancien.
 */
export function toReceipts(ledger: ApiLedger, max = 10): Receipt[] {
  const byTopic = new Map(ledger.agents.map((a) => [a.ledgerTopic, a]));
  return ledger.lines
    .filter((l) => l.kind === "revenue" && l.asset === "USDC" && hasTx(l) && settled(l))
    .slice(0, max)
    .map((l) => {
      const a = byTopic.get(l.ledgerTopic);
      return {
        consensus_timestamp: consensusOf(l.at),
        transaction_id: l.txId as string,
        skill: serviceOf(a),
        amount_usdc: l.amount,
        machine: a ? (a.account ?? shortAddress(a.address)) : l.ledgerTopic,
        network: networkOf(a?.role ?? ""),
        hashscan_url: l.link as string,
      };
    });
}

/** La lecture du panneau « Verify » : combien de machines sont admises maintenant, et où le vérifier. */
export type Reading = { verified: number; routeC: boolean; registryUrl: string; registryId: string; updatedAt: string };
export function toReading(m: ApiMachines): Reading {
  return {
    verified: m.verifiedCount,
    // la phrase de la route C (notre vérificateur a vérifié, Hedera publie) dès qu'une machine est entrée par elle
    routeC: m.routes.C > 0 || m.routes.A === 0,
    registryUrl: m.registry.link,
    registryId: m.registry.contractId,
    updatedAt: m.updatedAt,
  };
}
