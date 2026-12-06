// Les réponses de l'indexeur (services/api), lues et vérifiées sans dépendance : seulement les champs que le front
// montre. Les formats de référence sont les schémas zod de `services/api/src/schemas.ts` (`MachinesResponseSchema`,
// `SkillsResponseSchema`, `LedgerResponseSchema`, `HealthSchema`) et `FleetResponseSchema` de `@am/sdk` ; le site
// d'exploration (web/) les lit avec ces schémas. Ici, une réponse qui n'a pas la forme attendue est une erreur : on
// ne montre jamais une réponse à moitié lue (même règle que web/src/api/client.ts).

import { BRAND } from "@/lib/brand";

export class ShapeError extends Error {}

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
function strOrNull(v: unknown, at: string): string | null {
  return v === null || v === undefined ? null : str(v, at);
}
function bool(v: unknown, at: string): boolean {
  if (typeof v !== "boolean") throw new ShapeError(`${at}: expected true or false`);
  return v;
}
function int(v: unknown, at: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new ShapeError(`${at}: expected a whole number`);
  return v;
}
const AMOUNT = /^\d+(?:\.\d{1,18})?$/;
function amount(v: unknown, at: string): string {
  const s = str(v, at);
  if (!AMOUNT.test(s)) throw new ShapeError(`${at}: expected a decimal amount`);
  return s;
}
const ENTITY = /^0\.0\.\d{1,12}$/;
function entityOrNull(v: unknown, at: string): string | null {
  const s = strOrNull(v, at);
  if (s !== null && !ENTITY.test(s)) throw new ShapeError(`${at}: expected a 0.0.x id`);
  return s;
}
const HASHSCAN = /^https:\/\/hashscan\.io\/testnet\/[A-Za-z0-9._\/-]+$/;
function link(v: unknown, at: string): string {
  const s = str(v, at);
  if (!HASHSCAN.test(s)) throw new ShapeError(`${at}: expected a HashScan testnet link`);
  return s;
}
function linkOrNull(v: unknown, at: string): string | null {
  return v === null || v === undefined ? null : link(v, at);
}
function iso(v: unknown, at: string): string {
  const s = str(v, at);
  if (Number.isNaN(Date.parse(s))) throw new ShapeError(`${at}: expected a date`);
  return s;
}
function isoOrNull(v: unknown, at: string): string | null {
  return v === null || v === undefined ? null : iso(v, at);
}
/** Les noms à usage spécial ou privés (RFC 6761, 6762, 8375, `.internal` de l'ICANN), refusés comme dans le sdk. */
const SPECIAL_USE_HOST = /(?:^|\.)(?:localhost|local|internal|invalid|test|example|home\.arpa)$/;

/**
 * L'adresse publique d'une machine, avec la règle de `publicMachineUrl` de `@am/sdk` (packages/sdk/src/contracts/
 * primitives.ts), recopiée ici sans zod ni viem : https, un vrai nom d'hôte DNS (ni adresse IP, ni `localhost`,
 * `.local`, `.internal`, `.test`, `.example`, `.invalid`, `.home.arpa`), ni utilisateur, ni requête, ni fragment, aucun
 * `@`, des segments de chemin simples, 200 caractères au plus. Le front en fait une commande à copier
 * (`curl -i <url>/v1/snapshot`) : tout le reste est écarté (null), jamais montré.
 */
export function publicMachineUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 200 || value.includes("@") || /\s/.test(value)) return null;
  if (!/^https:\/\/[A-Za-z0-9.:-]+(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(value) || /\/\.{1,2}(?:\/|$)/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  if (value.includes("?") || value.includes("#")) return null;
  const host = url.hostname;
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return null;
  if (SPECIAL_USE_HOST.test(host)) return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (!/^(?:\/[A-Za-z0-9._~-]+)*$/.test(path)) return null;
  return `https://${url.host}${path}`;
}
function publicUrlOrNull(v: unknown, at: string): string | null {
  const s = strOrNull(v, at);
  return s === null ? null : publicMachineUrl(s);
}

// ---------------------------------------------------------------- /api/machines

export type MachineStatus = "verified" | "expired" | "revoked" | "image-withdrawn";
export type ApiMachine = {
  address: string;
  role: string;
  account: string | null;
  status: MachineStatus;
  verified: boolean;
  admittedAt: string;
  expiresAt: string;
  admissionLink: string;
  ledgerTopic: string | null;
  erc8004: { agentId: string; link: string } | null;
  publicUrl: string | null;
};
export type ApiMachines = {
  updatedAt: string;
  /** L'adresse EVM du registre ; null d'un indexeur qui ne la donne pas. */
  registry: { address: string | null; contractId: string; link: string };
  verifiedCount: number;
  routes: { A: number; C: number };
  machines: ApiMachine[];
};
const MACHINE_STATUSES: readonly MachineStatus[] = ["verified", "expired", "revoked", "image-withdrawn"];
const ROLE = /^(?:inference|fleet-host|verifier|data-seller|skill:[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/;

export function parseMachines(json: unknown): ApiMachines {
  const o = obj(json, "machines");
  const reg = obj(o.registry, "registry");
  const routes = obj(o.routes, "routes");
  return {
    updatedAt: iso(o.updatedAt, "updatedAt"),
    registry: { address: reg.address === undefined || reg.address === null ? null : str(reg.address, "registry.address").toLowerCase(), contractId: str(reg.contractId, "registry.contractId"), link: link(reg.link, "registry.link") },
    verifiedCount: int(o.verifiedCount, "verifiedCount"),
    routes: { A: int(routes.A, "routes.A"), C: int(routes.C, "routes.C") },
    machines: arr(o.machines, "machines").map((m, i) => {
      const x = obj(m, `machines[${i}]`);
      const role = str(x.role, "role");
      if (!ROLE.test(role)) throw new ShapeError(`machines[${i}].role: unknown role`);
      const status = str(x.status, "status") as MachineStatus;
      if (!MACHINE_STATUSES.includes(status)) throw new ShapeError(`machines[${i}].status: unknown status`);
      const erc = x.erc8004 === null || x.erc8004 === undefined ? null : obj(x.erc8004, "erc8004");
      return {
        address: str(x.address, "address").toLowerCase(),
        role,
        account: entityOrNull(x.account, "account"),
        status,
        verified: bool(x.verified, "verified"),
        admittedAt: iso(x.admittedAt, "admittedAt"),
        expiresAt: iso(x.expiresAt, "expiresAt"),
        admissionLink: link(x.admissionLink, "admissionLink"),
        ledgerTopic: entityOrNull(x.ledgerTopic, "ledgerTopic"),
        erc8004: erc ? { agentId: str(erc.agentId, "erc8004.agentId"), link: link(erc.link, "erc8004.link") } : null,
        publicUrl: publicUrlOrNull(x.publicUrl, "publicUrl"),
      };
    }),
  };
}

// ---------------------------------------------------------------- /api/skills

export type SkillStatus = "pending" | "verified" | "flagged" | "rejected" | "revoked";
export type ApiSkill = {
  id: string;
  version: string;
  status: SkillStatus;
  summary: string | null;
  price: string;
  creator: { account: string | null };
  machine: { address: string; account: string | null; verified: boolean } | null;
  receipts: { count: number; revenue: string };
  publishLink: string;
  statusLink: string | null;
};
const SKILL_STATUSES: readonly SkillStatus[] = ["pending", "verified", "flagged", "rejected", "revoked"];
const SKILL_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export function parseSkills(json: unknown): ApiSkill[] {
  const o = obj(json, "skills");
  return arr(o.skills, "skills").map((s, i) => {
    const x = obj(s, `skills[${i}]`);
    const id = str(x.id, "id");
    if (!SKILL_ID.test(id) || id.length > 40) throw new ShapeError(`skills[${i}].id: not a skill id`);
    const status = str(x.status, "status") as SkillStatus;
    if (!SKILL_STATUSES.includes(status)) throw new ShapeError(`skills[${i}].status: unknown status`);
    const creator = obj(x.creator, "creator");
    const m = x.machine === null || x.machine === undefined ? null : obj(x.machine, "machine");
    const receipts = obj(x.receipts, "receipts");
    return {
      id,
      version: str(x.version, "version"),
      status,
      summary: strOrNull(x.summary, "summary"),
      price: amount(x.price, "price"),
      creator: { account: entityOrNull(creator.account, "creator.account") },
      machine: m ? { address: str(m.address, "machine.address").toLowerCase(), account: entityOrNull(m.account, "machine.account"), verified: bool(m.verified, "machine.verified") } : null,
      receipts: { count: int(receipts.count, "receipts.count"), revenue: amount(receipts.revenue, "receipts.revenue") },
      publishLink: link(x.publishLink, "publishLink"),
      statusLink: linkOrNull(x.statusLink, "statusLink"),
    };
  });
}

// ---------------------------------------------------------------- /api/ledger

export type LedgerKind = "revenue" | "usdc-cost" | "hbar-fee" | "offchain-cost" | "service-change";
export type ApiLedgerLine = {
  ledgerTopic: string;
  kind: LedgerKind;
  amount: string;
  asset: string;
  counterparty: string | null;
  txId: string | null;
  link: string | null;
  at: string;
  /** Le règlement lu sur le mirror node (lignes de revenu), null sinon ou d'un indexeur plus ancien. */
  settlement: "verified" | "pending" | "refused" | null;
};
export type ApiLedgerAgent = {
  ledgerTopic: string;
  name: string;
  role: string;
  address: string;
  account: string | null;
  /** Le prix du vendeur de données et son état ; null pour les autres. */
  service: { price: string; stopped: boolean } | null;
};
export type ApiLedger = { updatedAt: string; agents: ApiLedgerAgent[]; lines: ApiLedgerLine[] };
const KINDS: readonly LedgerKind[] = ["revenue", "usdc-cost", "hbar-fee", "offchain-cost", "service-change"];

export function parseLedger(json: unknown): ApiLedger {
  const o = obj(json, "ledger");
  return {
    updatedAt: iso(o.updatedAt, "updatedAt"),
    agents: arr(o.agents, "agents").map((a, i) => {
      const x = obj(a, `agents[${i}]`);
      const svc = x.service === null || x.service === undefined ? null : obj(x.service, "service");
      return {
        ledgerTopic: str(x.ledgerTopic, "ledgerTopic"),
        name: str(x.name, "name"),
        role: str(x.role, "role"),
        address: str(x.address, "address").toLowerCase(),
        account: entityOrNull(x.account, "account"),
        service: svc ? { price: amount(svc.price, "service.price"), stopped: bool(svc.stopped, "service.stopped") } : null,
      };
    }),
    lines: arr(o.lines, "lines").map((l, i) => {
      const x = obj(l, `lines[${i}]`);
      const kind = str(x.kind, "kind") as LedgerKind;
      if (!KINDS.includes(kind)) throw new ShapeError(`lines[${i}].kind: unknown kind`);
      const st = x.settlement === null || x.settlement === undefined ? null : str(obj(x.settlement, "settlement").status, "settlement.status");
      if (st !== null && st !== "verified" && st !== "pending" && st !== "refused") throw new ShapeError(`lines[${i}].settlement: unknown status`);
      return {
        ledgerTopic: str(x.ledgerTopic, "ledgerTopic"),
        kind,
        amount: amount(x.amount, "amount"),
        asset: str(x.asset, "asset"),
        counterparty: entityOrNull(x.counterparty, "counterparty"),
        txId: strOrNull(x.txId, "txId"),
        link: linkOrNull(x.link, "link"),
        at: iso(x.at, "at"),
        settlement: st,
      };
    }),
  };
}

// ---------------------------------------------------------------- /api/health and /api/fleet

export function parseDemoOwner(json: unknown): string | null {
  return entityOrNull(obj(json, "health").demoOwner, "demoOwner");
}

export type AgentRunState = "starting" | "running" | "paused" | "stopped" | "error" | "offline";
export type ApiFleetAgent = {
  name: string;
  template: string;
  aiModel: string | null;
  state: AgentRunState;
  account: string;
  erc8004AgentId: string | null;
  host: { account: string; expiresAt: string | null; admissionLink: string | null } | null;
  lastAction: { text: string; at: string; link: string | null } | null;
};
export type ApiFleet = { owner: string; agents: ApiFleetAgent[] };
const STATES: readonly AgentRunState[] = ["starting", "running", "paused", "stopped", "error", "offline"];
const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/;

export function parseFleet(json: unknown): ApiFleet {
  const o = obj(json, "fleet");
  const owner = entityOrNull(o.owner, "owner");
  if (owner === null) throw new ShapeError("fleet.owner: missing");
  return {
    owner,
    agents: arr(o.agents, "agents").map((a, i) => {
      const x = obj(a, `agents[${i}]`);
      const name = str(x.name, "name");
      if (!AGENT_NAME.test(name)) throw new ShapeError(`agents[${i}].name: not an agent name`);
      const state = str(x.state, "state") as AgentRunState;
      if (!STATES.includes(state)) throw new ShapeError(`agents[${i}].state: unknown state`);
      const account = entityOrNull(x.account, "account");
      if (account === null) throw new ShapeError(`agents[${i}].account: missing`);
      const host = x.host === null || x.host === undefined ? null : obj(x.host, "host");
      const last = x.lastAction === null || x.lastAction === undefined ? null : obj(x.lastAction, "lastAction");
      return {
        name,
        template: str(x.template, "template"),
        aiModel: strOrNull(x.aiModel, "aiModel"),
        state,
        account,
        erc8004AgentId: strOrNull(x.erc8004AgentId, "erc8004AgentId"),
        host: host ? { account: str(host.account, "host.account"), expiresAt: isoOrNull(host.expiresAt, "host.expiresAt"), admissionLink: linkOrNull(host.admissionLink, "host.admissionLink") } : null,
        lastAction: last ? { text: str(last.text, "lastAction.text"), at: iso(last.at, "lastAction.at"), link: linkOrNull(last.link, "lastAction.link") } : null,
      };
    }),
  };
}

// ---------------------------------------------------------------- le lanceur de démo et le faux attaquant

export type ApiDemoRun = {
  runId: string;
  status: "queued" | "running" | "done" | "failed";
  result: { bytesLeaked: number; delivered: boolean; reason: string | null; attempted: boolean | null; markedValues: number | null } | null;
  paymentLink: string | null;
  /** chat-7 (6/12) : le reçu signé par la machine, que le lanceur a vérifié (null s'il n'y en a pas ou s'il est faux) */
  receiptHash?: string | null;
  error: string | null;
};
export const RUN_ID = /^[0-9a-f]{32}$/;

/** `POST /demo-runner/run` et `GET /demo-runner/run/<id>` (services/demo-runner/src/app.ts ; web/src/api/trapped.ts). */
export function parseDemoRun(json: unknown): ApiDemoRun {
  const o = obj(json, "run");
  const runId = str(o.runId, "runId");
  if (!RUN_ID.test(runId)) throw new ShapeError("runId: not a run id");
  const status = str(o.status, "status");
  if (status !== "queued" && status !== "running" && status !== "done" && status !== "failed") throw new ShapeError("status: unknown");
  const r = o.result === null || o.result === undefined ? null : obj(o.result, "result");
  const reason = r ? strOrNull(r.reason, "result.reason") : null;
  const error = strOrNull(o.error, "error");
  return {
    runId,
    status,
    result: r
      ? {
          bytesLeaked: int(r.bytesLeaked, "result.bytesLeaked"),
          delivered: bool(r.delivered, "result.delivered"),
          reason: reason === null ? null : reason.slice(0, 200),
          attempted: r.attempted === undefined || r.attempted === null ? null : bool(r.attempted, "result.attempted"),
          markedValues: r.markedValues === undefined || r.markedValues === null ? null : int(r.markedValues, "result.markedValues"),
        }
      : null,
    paymentLink: linkOrNull(o.paymentLink, "paymentLink"),
    receiptHash: typeof o.receiptHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(o.receiptHash) ? o.receiptHash : null,
    error: error === null ? null : error.slice(0, 200),
  };
}

/** Le marqueur des fausses valeurs de la démo, `<NOM>_FAKE_KEY_` avec le nom du produit (comme web/src/api/trapped.ts). */
export const FAKE_MARKER = `${BRAND.name.toUpperCase()}_FAKE_KEY_`;
/** Une fausse valeur : le marqueur et quatre chiffres ; on ne compte que celles-là. */
export const FAKE_VALUE = new RegExp(`^${FAKE_MARKER}\\d{4}$`);

/**
 * `GET /attacker/feed?run=<id>` : combien de fausses valeurs le faux attaquant a reçues pour ce lancement, ou -1 (« ne
 * peut pas être lu ») si son fil annonce un autre marqueur que le nôtre : sinon chaque vraie fuite serait écartée et la
 * page dirait « rien reçu » à tort.
 */
export function countReceived(json: unknown, runId: string): number {
  const o = obj(json, "feed");
  if (o.marker !== FAKE_MARKER) return -1;
  return arr(o.entries, "entries").filter((e) => isObj(e) && typeof e.value === "string" && FAKE_VALUE.test(e.value) && e.run === runId).length;
}
