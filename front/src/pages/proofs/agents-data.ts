// The data of the tabs "Online agents", "Agent templates" and "Data seller": the indexer's answers
// (`/api/health`, `/api/fleet`, `/api/owners`, `/api/agents/<name>`, `/api/templates`, `/api/ledger`,
// `/api/revenue`, `/api/machines`), read and checked without zod, as `src/data/indexer.ts` does: only the
// fields the tabs show. The reference shapes are `FleetResponseSchema`, `AgentDetailSchema` and
// `TemplatesResponseSchema` of `@am/sdk` and the schemas of `services/api/src/schemas.ts`; the explorer
// (web/src/api/client.ts) reads them with those schemas. An answer that does not fit is an error, never shown
// half read. Same origin (`/api/...`), never a host written in the code.
import { parseDemoOwner, parseMachines, type ApiMachines } from "@/data/indexer";

export class ShapeError extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const none = (v: unknown) => v === null || v === undefined;
function obj(v: unknown, at: string): Obj {
  if (!isObj(v)) throw new ShapeError(`${at}: expected an object`);
  return v;
}
function arr(v: unknown, at: string, max = 2000): unknown[] {
  if (!Array.isArray(v) || v.length > max) throw new ShapeError(`${at}: expected a list`);
  return v;
}
function str(v: unknown, at: string, max = 400): string {
  if (typeof v !== "string" || v.length > max) throw new ShapeError(`${at}: expected a string`);
  return v;
}
const strOrNull = (v: unknown, at: string, max?: number) => (none(v) ? null : str(v, at, max));
function bool(v: unknown, at: string): boolean {
  if (typeof v !== "boolean") throw new ShapeError(`${at}: expected true or false`);
  return v;
}
const boolOpt = (v: unknown, at: string) => (none(v) ? false : bool(v, at));
function int(v: unknown, at: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new ShapeError(`${at}: expected a whole number`);
  return v;
}
const AMOUNT = /^\d+(?:\.\d{1,18})?$/;
function amount(v: unknown, at: string): string {
  const s = str(v, at, 64);
  if (!AMOUNT.test(s)) throw new ShapeError(`${at}: expected a decimal amount`);
  return s;
}
const amountOrNull = (v: unknown, at: string) => (none(v) ? null : amount(v, at));
function signed(v: unknown, at: string): string {
  const s = str(v, at, 64);
  if (!/^-?\d+(?:\.\d{1,18})?$/.test(s)) throw new ShapeError(`${at}: expected a signed amount`);
  return s;
}
const ENTITY = /^0\.0\.\d{1,12}$/;
export const isEntity = (v: string) => ENTITY.test(v);
function entity(v: unknown, at: string): string {
  const s = str(v, at, 24);
  if (!ENTITY.test(s)) throw new ShapeError(`${at}: expected a 0.0.x id`);
  return s;
}
const entityOrNull = (v: unknown, at: string) => (none(v) ? null : entity(v, at));
const HASHSCAN = /^https:\/\/hashscan\.io\/testnet\/[A-Za-z0-9._\/-]+$/;
function link(v: unknown, at: string): string {
  const s = str(v, at);
  if (!HASHSCAN.test(s)) throw new ShapeError(`${at}: expected a HashScan testnet link`);
  return s;
}
const linkOrNull = (v: unknown, at: string) => (none(v) ? null : link(v, at));
/** An https link of our site or HashScan (an agent's page, an identity): no user, no `@`, no space. */
function https(v: unknown, at: string): string {
  const s = str(v, at, 300);
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[^\s@"'<>]*)?$/.test(s)) throw new ShapeError(`${at}: expected an https link`);
  return s;
}
const httpsOrNull = (v: unknown, at: string) => (none(v) ? null : https(v, at));
function iso(v: unknown, at: string): string {
  const s = str(v, at, 40);
  if (Number.isNaN(Date.parse(s))) throw new ShapeError(`${at}: expected a date`);
  return s;
}
const isoOrNull = (v: unknown, at: string) => (none(v) ? null : iso(v, at));
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
function address(v: unknown, at: string): string {
  const s = str(v, at, 42);
  if (!ADDRESS.test(s)) throw new ShapeError(`${at}: expected an EVM address`);
  return s.toLowerCase();
}
function bytes32OrNull(v: unknown, at: string): string | null {
  if (none(v)) return null;
  const s = str(v, at, 66);
  if (!/^0x[0-9a-fA-F]{64}$/.test(s)) throw new ShapeError(`${at}: expected a 32-byte hash`);
  return s.toLowerCase();
}
function oneOf<T extends string>(v: unknown, values: readonly T[], at: string): T {
  const s = str(v, at, 40) as T;
  if (!values.includes(s)) throw new ShapeError(`${at}: unknown value`);
  return s;
}
const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const isAgentName = (v: string) => AGENT_NAME.test(v);
function agentName(v: unknown, at: string): string {
  const s = str(v, at, 32);
  if (!AGENT_NAME.test(s)) throw new ShapeError(`${at}: not an agent name`);
  return s;
}

// ---------------------------------------------------------------- the fleet and an agent

export const AGENT_STATES = ["starting", "running", "paused", "stopped", "error", "offline"] as const;
export type AgentState = (typeof AGENT_STATES)[number];
export const ALERT_KINDS = ["low-hbar", "ai-budget-spent", "host-expiring", "silent", "refusal", "other"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export type Alert = { kind: AlertKind; text: string; at: string | null; link: string | null; isTest: boolean };
export type TokenBudget = { tokenId: string; symbol: string; spentToday: string; dailyCap: string; maxPerOperation: string; allowanceLeft: string | null };
export type Budget = { tokens: TokenBudget[]; aiSpentToday: string | null; topUpDailyCap: string | null; hbarBalance: string };
export type Host = { account: string; expiresAt: string | null; admissionLink: string | null };
export type LastAction = { text: string; at: string; link: string | null; isRefusal: boolean; isTest: boolean };

export type FleetAgent = {
  name: string;
  template: string;
  aiModel: string | null;
  state: AgentState;
  stateSince: string;
  account: string;
  vault: string | null;
  journalTopic: string;
  ordersTopic: string;
  erc8004AgentId: string | null;
  host: Host | null;
  budget: Budget | null;
  policyHash: string | null;
  isStopped: boolean;
  lastAction: LastAction | null;
  nextTurn: string | null;
  alerts: Alert[];
  pausedBy: "owner" | "sentinel" | null;
  /** Only for a Sentinel: the agents it watches. */
  watching: string[] | null;
};
export type Fleet = { updatedAt: string; source: string; owner: string; agents: FleetAgent[] };

function parseFleetAgent(json: unknown, at: string): FleetAgent {
  const x = obj(json, at);
  const host = none(x.host) ? null : obj(x.host, `${at}.host`);
  const b = none(x.budget) ? null : obj(x.budget, `${at}.budget`);
  const last = none(x.lastAction) ? null : obj(x.lastAction, `${at}.lastAction`);
  const vault = none(x.vault) ? null : str(x.vault, `${at}.vault`, 42);
  if (vault !== null && !ENTITY.test(vault) && !ADDRESS.test(vault)) throw new ShapeError(`${at}.vault: expected a 0.0.x id or an address`);
  const erc = strOrNull(x.erc8004AgentId, `${at}.erc8004AgentId`, 78);
  if (erc !== null && !/^(0|[1-9]\d{0,77})$/.test(erc)) throw new ShapeError(`${at}.erc8004AgentId: expected a token id`);
  const pausedBy = none(x.pausedBy) ? null : oneOf(x.pausedBy, ["owner", "sentinel"] as const, `${at}.pausedBy`);
  return {
    name: agentName(x.name, `${at}.name`),
    template: str(x.template, `${at}.template`, 40),
    aiModel: strOrNull(x.aiModel, `${at}.aiModel`, 40),
    state: oneOf(x.state, AGENT_STATES, `${at}.state`),
    stateSince: iso(x.stateSince, `${at}.stateSince`),
    account: entity(x.account, `${at}.account`),
    vault,
    journalTopic: entity(x.journalTopic, `${at}.journalTopic`),
    ordersTopic: entity(x.ordersTopic, `${at}.ordersTopic`),
    erc8004AgentId: erc,
    host: host ? { account: entity(host.account, `${at}.host.account`), expiresAt: isoOrNull(host.expiresAt, `${at}.host.expiresAt`), admissionLink: linkOrNull(host.admissionLink, `${at}.host.admissionLink`) } : null,
    budget: b
      ? {
          tokens: arr(b.tokens, `${at}.budget.tokens`, 8).map((t, i) => {
            const y = obj(t, `${at}.budget.tokens[${i}]`);
            const p = `${at}.budget.tokens[${i}]`;
            return {
              tokenId: entity(y.tokenId, `${p}.tokenId`),
              symbol: str(y.symbol, `${p}.symbol`, 24),
              spentToday: amount(y.spentToday, `${p}.spentToday`),
              dailyCap: amount(y.dailyCap, `${p}.dailyCap`),
              maxPerOperation: amount(y.maxPerOperation, `${p}.maxPerOperation`),
              allowanceLeft: amountOrNull(y.allowanceLeft, `${p}.allowanceLeft`),
            };
          }),
          aiSpentToday: amountOrNull(b.aiSpentToday, `${at}.budget.aiSpentToday`),
          topUpDailyCap: amountOrNull(b.topUpDailyCap, `${at}.budget.topUpDailyCap`),
          hbarBalance: amount(b.hbarBalance, `${at}.budget.hbarBalance`),
        }
      : null,
    policyHash: bytes32OrNull(x.policyHash, `${at}.policyHash`),
    isStopped: boolOpt(x.isStopped, `${at}.isStopped`),
    lastAction: last
      ? {
          text: str(last.text, `${at}.lastAction.text`, 60),
          at: iso(last.at, `${at}.lastAction.at`),
          link: linkOrNull(last.link, `${at}.lastAction.link`),
          isRefusal: boolOpt(last.isRefusal, `${at}.lastAction.isRefusal`),
          isTest: boolOpt(last.isTest, `${at}.lastAction.isTest`),
        }
      : null,
    nextTurn: isoOrNull(x.nextTurn, `${at}.nextTurn`),
    alerts: arr(x.alerts, `${at}.alerts`, 16).map((a, i) => {
      const y = obj(a, `${at}.alerts[${i}]`);
      return {
        kind: oneOf(y.kind, ALERT_KINDS, `${at}.alerts[${i}].kind`),
        text: str(y.text, `${at}.alerts[${i}].text`, 120),
        at: isoOrNull(y.at, `${at}.alerts[${i}].at`),
        link: linkOrNull(y.link, `${at}.alerts[${i}].link`),
        isTest: boolOpt(y.isTest, `${at}.alerts[${i}].isTest`),
      };
    }),
    pausedBy,
    watching: none(x.watching) ? null : arr(x.watching, `${at}.watching`, 16).map((n, i) => agentName(n, `${at}.watching[${i}]`)),
  };
}

export function parseFleet(json: unknown): Fleet {
  const o = obj(json, "fleet");
  return {
    updatedAt: iso(o.updatedAt, "updatedAt"),
    source: oneOf(o.source, ["indexer", "mirror node"] as const, "source"),
    owner: entity(o.owner, "owner"),
    agents: arr(o.agents, "agents", 64).map((a, i) => parseFleetAgent(a, `agents[${i}]`)),
  };
}

export type Owners = { owners: { owner: string; agents: string[] }[] };
export function parseOwners(json: unknown): Owners {
  const o = obj(json, "owners");
  return {
    owners: arr(o.owners, "owners").map((x, i) => {
      const y = obj(x, `owners[${i}]`);
      return { owner: entity(y.owner, `owners[${i}].owner`), agents: arr(y.agents, `owners[${i}].agents`, 64).map((n, j) => str(n, `owners[${i}].agents[${j}]`, 32)) };
    }),
  };
}

export type SwapVenue = "V2" | "V1";
export type VaultRules = {
  tokens: { token: string; dailyCap: number; maxPerOp: number; softLimit: number }[];
  topUpDailyCap: number;
  recipients: string[];
  swapRoutes: { venue: SwapVenue; path: string; minRate: number | string }[];
  endsAt: number;
  guardian: string;
};
function hexBytes(v: unknown, at: string): string {
  const s = str(v, at, 2 + 2 * 200);
  if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(s)) throw new ShapeError(`${at}: expected hex bytes`);
  return s.toLowerCase();
}
function parseRules(json: unknown): VaultRules {
  const r = obj(json, "rules");
  return {
    tokens: arr(r.tokens, "rules.tokens", 8).map((t, i) => {
      const y = obj(t, `rules.tokens[${i}]`);
      return { token: address(y.token, `rules.tokens[${i}].token`), dailyCap: int(y.dailyCap, "dailyCap"), maxPerOp: int(y.maxPerOp, "maxPerOp"), softLimit: none(y.softLimit) ? 0 : int(y.softLimit, "softLimit") };
    }),
    topUpDailyCap: int(r.topUpDailyCap, "rules.topUpDailyCap"),
    recipients: arr(r.recipients, "rules.recipients", 16).map((a, i) => address(a, `rules.recipients[${i}]`)),
    swapRoutes: arr(r.swapRoutes, "rules.swapRoutes", 8).map((s, i) => {
      const y = obj(s, `rules.swapRoutes[${i}]`);
      const minRate = none(y.minRate) ? 0 : typeof y.minRate === "number" ? int(y.minRate, "minRate") : str(y.minRate, "minRate", 78);
      return { venue: oneOf(y.venue, ["V2", "V1"] as const, `rules.swapRoutes[${i}].venue`), path: hexBytes(y.path, `rules.swapRoutes[${i}].path`), minRate };
    }),
    endsAt: int(r.endsAt, "rules.endsAt"),
    guardian: address(r.guardian, "rules.guardian"),
  };
}

export type JournalRow = { at: string; decision: string; reason: string | null; aiModel: string | null; link: string | null; isRefusal: boolean; isTest: boolean; sequence: number | null };
export type RefusalRow = { at: string; text: string; link: string | null; isTest: boolean };
export type ApprovalRow = {
  id: string;
  amount: string;
  symbol: string;
  expiresAt: string;
  status: "pending" | "approved" | "executed" | "expired";
  tokenId: string | null;
  action: "pay" | "top-up" | "swap" | null;
  swap: { venue: SwapVenue; path: string; tokenIn: string; tokenOut: string; symbolOut: string; minimumOut: string } | null;
};
export type AgentDetail = FleetAgent & {
  updatedAt: string;
  source: string;
  owner: string;
  rules: VaultRules | null;
  rulesHash: string | null;
  journal: JournalRow[];
  refusals: RefusalRow[];
  approvals: ApprovalRow[];
  links: { vault: string | null; identity: string | null; orders: string; journal: string | null };
  reference: { price: string; triggerPrice: string; source: "born" | "watch"; at: string; link: string } | null;
};

export function parseAgent(json: unknown): AgentDetail {
  const o = obj(json, "agent");
  const row = parseFleetAgent(o, "agent");
  const links = obj(o.links, "links");
  const ref = none(o.reference) ? null : obj(o.reference, "reference");
  return {
    ...row,
    updatedAt: iso(o.updatedAt, "updatedAt"),
    source: oneOf(o.source, ["indexer", "mirror node"] as const, "source"),
    owner: entity(o.owner, "owner"),
    rules: none(o.rules) ? null : parseRules(o.rules),
    rulesHash: bytes32OrNull(o.rulesHash, "rulesHash"),
    journal: arr(o.journal, "journal", 20).map((j, i) => {
      const y = obj(j, `journal[${i}]`);
      return {
        at: iso(y.at, `journal[${i}].at`),
        decision: str(y.decision, `journal[${i}].decision`, 60),
        reason: strOrNull(y.reason, `journal[${i}].reason`, 200),
        aiModel: strOrNull(y.aiModel, `journal[${i}].aiModel`, 40),
        link: linkOrNull(y.link, `journal[${i}].link`),
        isRefusal: boolOpt(y.isRefusal, `journal[${i}].isRefusal`),
        isTest: boolOpt(y.isTest, `journal[${i}].isTest`),
        sequence: none(y.sequence) ? null : int(y.sequence, `journal[${i}].sequence`),
      };
    }),
    refusals: arr(o.refusals, "refusals", 50).map((r, i) => {
      const y = obj(r, `refusals[${i}]`);
      return { at: iso(y.at, `refusals[${i}].at`), text: str(y.text, `refusals[${i}].text`, 80), link: linkOrNull(y.link, `refusals[${i}].link`), isTest: boolOpt(y.isTest, `refusals[${i}].isTest`) };
    }),
    approvals: arr(o.approvals, "approvals", 20).map((a, i) => {
      const y = obj(a, `approvals[${i}]`);
      const p = `approvals[${i}]`;
      const id = str(y.id, `${p}.id`, 20);
      if (!/^[0-9]{1,20}$/.test(id)) throw new ShapeError(`${p}.id: expected a request id`);
      const sw = none(y.swap) ? null : obj(y.swap, `${p}.swap`);
      return {
        id,
        amount: amount(y.amount, `${p}.amount`),
        symbol: str(y.symbol, `${p}.symbol`, 24),
        expiresAt: iso(y.expiresAt, `${p}.expiresAt`),
        status: none(y.status) ? "pending" : oneOf(y.status, ["pending", "approved", "executed", "expired"] as const, `${p}.status`),
        tokenId: entityOrNull(y.tokenId, `${p}.tokenId`),
        action: none(y.action) ? null : oneOf(y.action, ["pay", "top-up", "swap"] as const, `${p}.action`),
        swap: sw
          ? {
              venue: oneOf(sw.venue, ["V2", "V1"] as const, `${p}.swap.venue`),
              path: hexBytes(sw.path, `${p}.swap.path`),
              tokenIn: entity(sw.tokenIn, `${p}.swap.tokenIn`),
              tokenOut: entity(sw.tokenOut, `${p}.swap.tokenOut`),
              symbolOut: str(sw.symbolOut, `${p}.swap.symbolOut`, 24),
              minimumOut: amount(sw.minimumOut, `${p}.swap.minimumOut`),
            }
          : null,
      };
    }),
    links: { vault: linkOrNull(links.vault, "links.vault"), identity: httpsOrNull(links.identity, "links.identity"), orders: link(links.orders, "links.orders"), journal: linkOrNull(links.journal, "links.journal") },
    reference: ref
      ? {
          price: amount(ref.price, "reference.price"),
          triggerPrice: amount(ref.triggerPrice, "reference.triggerPrice"),
          source: oneOf(ref.source, ["born", "watch"] as const, "reference.source"),
          at: iso(ref.at, "reference.at"),
          link: link(ref.link, "reference.link"),
        }
      : null,
  };
}

// ---------------------------------------------------------------- the templates

export type Template = { id: string; name: string; sentence: string; paysFor: string; protections: string[]; pricePerAction: string | null; aiModel: string | null; liveAgentUrl: string | null };
export type Templates = { updatedAt: string; templates: Template[] };

export function parseTemplates(json: unknown): Templates {
  const o = obj(json, "templates");
  return {
    updatedAt: iso(o.updatedAt, "updatedAt"),
    templates: arr(o.templates, "templates", 16).map((t, i) => {
      const y = obj(t, `templates[${i}]`);
      const p = `templates[${i}]`;
      const id = str(y.id, `${p}.id`, 40);
      if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) throw new ShapeError(`${p}.id: not a template id`);
      return {
        id,
        name: str(y.name, `${p}.name`, 40),
        sentence: str(y.sentence, `${p}.sentence`, 160),
        paysFor: str(y.paysFor, `${p}.paysFor`, 120),
        protections: arr(y.protections, `${p}.protections`, 8).map((x, j) => str(x, `${p}.protections[${j}]`, 80)),
        pricePerAction: amountOrNull(y.pricePerAction, `${p}.pricePerAction`),
        aiModel: strOrNull(y.aiModel, `${p}.aiModel`, 40),
        liveAgentUrl: httpsOrNull(y.liveAgentUrl, `${p}.liveAgentUrl`),
      };
    }),
  };
}

// ---------------------------------------------------------------- the books (ledger and revenue)

export const PAYER_CLASSES = ["external", "funded-by-us", "ours", "mixed", "unclassified"] as const;
export type PayerClass = (typeof PAYER_CLASSES)[number];
export const LEDGER_KINDS = ["revenue", "usdc-cost", "hbar-fee", "offchain-cost", "service-change"] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];
export const CHANGE_EVENTS = ["price-raised", "price-lowered", "stopped", "resumed"] as const;
export type ChangeEvent = (typeof CHANGE_EVENTS)[number];

export type Split = { external: string | null; fundedByUs: string; ours: string; total: string };
export type BookAgent = {
  ledgerTopic: string;
  ledgerLink: string;
  name: string;
  role: string;
  /** The machine or agent key, and its Hedera account (null when the indexer does not send them). */
  address: string | null;
  account: string | null;
  machineVerified: boolean;
  revenue: Split;
  costs: { usdc: string; hbar: string; offchainUsd: string };
  netUsdc: string;
  sales: number;
  service: { price: string; since: string; stopped: boolean; changes: number } | null;
};
export type BookLine = {
  ledgerTopic: string;
  sequence: number;
  kind: LedgerKind;
  amount: string;
  asset: string;
  counterparty: string | null;
  payerClass: PayerClass | null;
  vendor: string | null;
  link: string | null;
  at: string;
  messageLink: string;
  change: { event: ChangeEvent; service: string; previousAmount: string; reason: string } | null;
  kept: { text: string } | null;
  settlement: { status: "verified" | "pending" | "refused"; reason: string | null } | null;
};
export type Books = { updatedAt: string; agents: BookAgent[]; lines: BookLine[]; total: number };

function split(v: unknown, at: string): Split {
  const s = obj(v, at);
  return { external: amountOrNull(s.external, `${at}.external`), fundedByUs: amount(s.fundedByUs, `${at}.fundedByUs`), ours: amount(s.ours, `${at}.ours`), total: amount(s.total, `${at}.total`) };
}

export function parseBooks(json: unknown): Books {
  const o = obj(json, "ledger");
  return {
    updatedAt: iso(o.updatedAt, "updatedAt"),
    total: int(o.total, "total"),
    agents: arr(o.agents, "agents", 200).map((a, i) => {
      const x = obj(a, `agents[${i}]`);
      const p = `agents[${i}]`;
      const costs = obj(x.costs, `${p}.costs`);
      const svc = none(x.service) ? null : obj(x.service, `${p}.service`);
      return {
        ledgerTopic: entity(x.ledgerTopic, `${p}.ledgerTopic`),
        ledgerLink: link(x.ledgerLink, `${p}.ledgerLink`),
        name: str(x.name, `${p}.name`, 46),
        role: str(x.role, `${p}.role`, 46),
        address: typeof x.address === "string" && ADDRESS.test(x.address) ? x.address.toLowerCase() : null,
        account: typeof x.account === "string" && ENTITY.test(x.account) ? x.account : null,
        machineVerified: bool(x.machineVerified, `${p}.machineVerified`),
        revenue: split(x.revenue, `${p}.revenue`),
        costs: { usdc: amount(costs.usdc, `${p}.costs.usdc`), hbar: amount(costs.hbar, `${p}.costs.hbar`), offchainUsd: amount(costs.offchainUsd, `${p}.costs.offchainUsd`) },
        netUsdc: signed(x.netUsdc, `${p}.netUsdc`),
        sales: int(x.sales, `${p}.sales`),
        service: svc ? { price: amount(svc.price, `${p}.service.price`), since: iso(svc.since, `${p}.service.since`), stopped: bool(svc.stopped, `${p}.service.stopped`), changes: int(svc.changes, `${p}.service.changes`) } : null,
      };
    }),
    lines: arr(o.lines, "lines", 500).map((l, i) => {
      const x = obj(l, `lines[${i}]`);
      const p = `lines[${i}]`;
      const ch = none(x.change) ? null : obj(x.change, `${p}.change`);
      const kept = none(x.kept) ? null : obj(x.kept, `${p}.kept`);
      const st = none(x.settlement) ? null : obj(x.settlement, `${p}.settlement`);
      return {
        ledgerTopic: entity(x.ledgerTopic, `${p}.ledgerTopic`),
        sequence: int(x.sequence, `${p}.sequence`),
        kind: oneOf(x.kind, LEDGER_KINDS, `${p}.kind`),
        amount: amount(x.amount, `${p}.amount`),
        asset: oneOf(x.asset, ["USDC", "HBAR", "USD"] as const, `${p}.asset`),
        counterparty: entityOrNull(x.counterparty, `${p}.counterparty`),
        payerClass: none(x.payerClass) ? null : oneOf(x.payerClass, PAYER_CLASSES, `${p}.payerClass`),
        vendor: strOrNull(x.vendor, `${p}.vendor`, 32),
        link: linkOrNull(x.link, `${p}.link`),
        at: iso(x.at, `${p}.at`),
        messageLink: link(x.messageLink, `${p}.messageLink`),
        change: ch
          ? {
              event: oneOf(ch.event, CHANGE_EVENTS, `${p}.change.event`),
              service: str(ch.service, `${p}.change.service`, 64),
              previousAmount: amount(ch.previousAmount, `${p}.change.previousAmount`),
              reason: str(ch.reason, `${p}.change.reason`, 64),
            }
          : null,
        kept: kept ? { text: str(kept.text, `${p}.kept.text`, 120) } : null,
        settlement: st ? { status: oneOf(st.status, ["verified", "pending", "refused"] as const, `${p}.settlement.status`), reason: strOrNull(st.reason, `${p}.settlement.reason`, 120) } : null,
      };
    }),
  };
}

export type Revenue = {
  updatedAt: string;
  totals: Split;
  /** confirmed: the outside buyers the team confirmed by hand (the accounts file's confirmedExternal), published even while the list of our own accounts is incomplete */
  classification: { complete: boolean; missing: string[]; faucetServed: number; confirmed: number };
};
export function parseRevenue(json: unknown): Revenue {
  const o = obj(json, "revenue");
  const c = obj(o.classification, "classification");
  return {
    updatedAt: iso(o.updatedAt, "updatedAt"),
    totals: split(o.totals, "totals"),
    classification: { complete: bool(c.complete, "classification.complete"), missing: arr(c.missing, "classification.missing", 16).map((m, i) => str(m, `classification.missing[${i}]`, 80)), faucetServed: int(c.faucetServed, "classification.faucetServed"), confirmed: c.confirmedExternal === undefined ? 0 : arr(c.confirmedExternal, "classification.confirmedExternal", 64).length },
  };
}

// ---------------------------------------------------------------- reading

/**
 * - `ok`: the data; `not-deployed`: our contracts are not on Hedera yet; `pending`: the indexer is starting or cannot
 *   read the mirror node now; `not-found`: no such agent; `failed`: unreachable, or an unexpected answer.
 */
export type Loaded<T> = { kind: "ok"; data: T } | { kind: "not-deployed" | "pending" | "not-found" | "failed"; message: string };

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** One read of the indexer, checked by `parse`, in 15 s at most. The indexer's own refusals keep its words. */
export async function readApi<T>(path: string, parse: (json: unknown) => T, fetchFn: FetchLike = (u, i) => fetch(u, i), timeoutMs = 15_000): Promise<Loaded<T>> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  let text: string;
  try {
    res = await fetchFn(path, { headers: { accept: "application/json" }, signal: ctl.signal });
    text = await res.text();
  } catch {
    return { kind: "failed", message: "Our indexer cannot be reached right now." };
  } finally {
    clearTimeout(timer);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: "failed", message: `Our indexer answered HTTP ${res.status} without JSON.` };
  }
  if (res.ok) {
    try {
      return { kind: "ok", data: parse(json) };
    } catch {
      return { kind: "failed", message: "Our indexer answered in an unexpected format, so none of it is shown." };
    }
  }
  const e = isObj(json) ? json : {};
  const message = typeof e.message === "string" ? e.message.slice(0, 200) : `Our indexer answered HTTP ${res.status}.`;
  switch (e.error) {
    case "not-deployed":
      return { kind: "not-deployed", message };
    case "warming-up":
    case "unavailable":
    case "deployment-invalid":
      return { kind: "pending", message };
    case "not-found":
      return { kind: "not-found", message };
    default:
      return { kind: "failed", message };
  }
}

const q = (params: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) s.set(k, String(v));
  const t = s.toString();
  return t ? `?${t}` : "";
};

export function createAgentsApi(fetchFn?: FetchLike) {
  return {
    demoOwner: () => readApi("/api/health", parseDemoOwner, fetchFn),
    fleet: (owner: string) => readApi(`/api/fleet${q({ owner })}`, parseFleet, fetchFn),
    owners: () => readApi("/api/owners", parseOwners, fetchFn),
    agent: (name: string, owner: string) => readApi(`/api/agents/${encodeURIComponent(name)}${q({ owner })}`, parseAgent, fetchFn),
    templates: () => readApi("/api/templates", parseTemplates, fetchFn),
    ledger: (query: { agent?: string; limit?: number } = {}) => readApi(`/api/ledger${q(query)}`, parseBooks, fetchFn),
    revenue: () => readApi("/api/revenue", parseRevenue, fetchFn),
    machines: () => readApi("/api/machines", parseMachines, fetchFn),
  };
}
export type AgentsApi = ReturnType<typeof createAgentsApi>;
export type { ApiMachines };

/**
 * Right after a launch, the link of its last line opens a page the indexer cannot fill yet: it has not read the
 * agent's birth on Hedera (LAUNCH2-1, 6/12: "Not found." for about 15 s). For the first two minutes after the page
 * opened, a missing agent is "still reading", read again every 3 s; then the normal reads, and "Not found." if so.
 */
export const AGENT_FRESH_MS = 120_000;
export const AGENT_FAST_MS = 3_000;

/** An agent read as the page shows it: "not found" in the first two minutes is "the indexer is still reading". */
export function freshAgentRead<T>(read: Loaded<T>, openedAtMs: number, nowMs: number): Loaded<T> {
  if (read.kind !== "not-found" || nowMs - openedAtMs >= AGENT_FRESH_MS) return read;
  return { kind: "pending", message: "A new agent appears here once our indexer has read its birth on Hedera, usually within a minute of its launch; this page reads again every 3 s. If it was not just launched, check its name and its owner." };
}

/** How often the agent page reads again on top of its 15 s: every 3 s in its first two minutes while it has nothing to show. */
export function agentFastPoll(openedAtMs: number, nowMs: number, hasData: boolean): number | null {
  return !hasData && nowMs - openedAtMs < AGENT_FRESH_MS ? AGENT_FAST_MS : null;
}

// ---------------------------------------------------------------- words and numbers

/** Hedera's long-zero address of `0.0.n` back to its id; null for any other address. */
export function fromLongZero(address: string): string | null {
  if (!ADDRESS.test(address) || !/^0x0{24}/i.test(address)) return null;
  return `0.0.${BigInt(`0x${address.slice(26)}`)}`;
}

export const hashscanAccount = (id: string) => `https://hashscan.io/testnet/account/${id}`;

/** The tokens the product uses (`KNOWN_TOKENS` of `@am/sdk`): only they are named by their symbol alone. */
export const KNOWN_TOKENS: Record<string, { symbol: string; long: string; short: string; decimals: number }> = {
  "0.0.429274": { symbol: "USDC", long: "USDC (Circle, for AI decisions and payments)", short: "USDC (Circle)", decimals: 6 },
  "0.0.5449": { symbol: "USDC", long: "USDC (SaucerSwap test, for swaps)", short: "USDC (SaucerSwap test)", decimals: 6 },
  "0.0.15058": { symbol: "WHBAR", long: "WHBAR", short: "WHBAR", decimals: 8 },
};
const known = (id: string) => (Object.hasOwn(KNOWN_TOKENS, id) ? KNOWN_TOKENS[id] : null);

/** The unit after an amount (`tokenUnit` of `@am/sdk`): a known token's symbol, else the symbol and the id. */
export function tokenUnit(tokenId: string | null, symbol: string | null): string {
  const said = (symbol ?? "").trim();
  if (!tokenId) return `${said || "token"} (token id not given)`;
  const k = known(tokenId);
  if (k) return k.symbol;
  return said === "" || said === tokenId ? tokenId : `${said} (${tokenId})`;
}
export const tokenName = (tokenId: string, symbol: string): string => known(tokenId)?.long ?? tokenUnit(tokenId, symbol);
const shortName = (tokenId: string): string => known(tokenId)?.short ?? tokenId;

/** Base units to token units, `400000` → `0.40` (6 decimals). */
export function units(value: number, decimals = 6): string {
  const whole = Math.trunc(value / 10 ** decimals);
  const frac = String(value % 10 ** decimals).padStart(decimals, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac}`;
}
/** A cap of the vault's rules: scaled for a known token; any other stays in base units. */
export function capText(value: number, tokenId: string): string {
  const k = known(tokenId);
  return k === null ? `${value} base units` : units(value, k.decimals);
}

/** `USDC (SaucerSwap test) → WHBAR on SaucerSwap V2 (pool fee 0.30 %)`, from a packed path. */
export function pathWords(venue: SwapVenue, path: string): string {
  const hex = path.slice(2).toLowerCase();
  const tokens: string[] = [];
  const fees: string[] = [];
  if (venue === "V2") {
    for (let i = 0; i + 40 <= hex.length; i += 46) {
      tokens.push(`0x${hex.slice(i, i + 40)}`);
      if (i + 46 <= hex.length) fees.push(`${(parseInt(hex.slice(i + 40, i + 46), 16) / 10_000).toFixed(2)}\u00a0%`);
    }
  } else {
    for (let i = 0; i + 40 <= hex.length; i += 40) tokens.push(`0x${hex.slice(i, i + 40)}`);
  }
  const names = tokens.map((t) => shortName(fromLongZero(t) ?? t));
  return `${names.join(" → ")} on ${venue === "V2" ? `SaucerSwap V2 (pool fee ${fees.join(", ")})` : "SaucerSwap V1"}`;
}

const ROUTERS: Record<string, string> = {
  "0x0000000000000000000000000000000000159398": "SaucerSwap V2 router",
  "0x0000000000000000000000000000000000004b40": "SaucerSwap V1 router",
};
export const addressName = (a: string): string => ROUTERS[a.toLowerCase()] ?? fromLongZero(a) ?? a;

/** "0.50 of 2.00" as a ratio from 0 to 1, for a meter. */
export function ratio(spent: string, cap: string): number {
  const s = Number(spent);
  const c = Number(cap);
  if (!Number.isFinite(s) || !Number.isFinite(c) || c <= 0) return 0;
  return Math.max(0, Math.min(1, s / c));
}

/** The list group of an agent (`agentGroup` of `@am/sdk`): Error, Offline and unwanted refusals go to "To check". */
export function agentGroup(state: AgentState, alerts: readonly Pick<Alert, "kind" | "isTest">[]): "to-check" | "starting" | "running" | "paused" | "stopped" {
  if (state === "error" || state === "offline" || alerts.some((a) => a.kind === "refusal" && !a.isTest)) return "to-check";
  if (state === "starting" || state === "paused" || state === "stopped") return state;
  return "running";
}
const GROUP_ORDER = ["to-check", "starting", "running", "paused", "stopped"];
export const sortAgents = <T extends Pick<FleetAgent, "state" | "alerts">>(agents: readonly T[]): T[] =>
  [...agents].sort((a, b) => GROUP_ORDER.indexOf(agentGroup(a.state, a.alerts)) - GROUP_ORDER.indexOf(agentGroup(b.state, b.alerts)));

/** A revenue line the indexer's settlement audit did not count: refused (with its reason) or pending; null when it counts. */
export function uncounted(line: Pick<BookLine, "settlement">): { tone: "threat" | "caution"; text: string } | null {
  const s = line.settlement;
  if (!s || s.status === "verified") return null;
  if (s.status === "refused") return { tone: "threat", text: `not counted: ${s.reason ?? "its payment is not shown on the mirror node"}` };
  return { tone: "caution", text: "not counted yet: not read on the mirror node yet" };
}

export const CHANGE_EVENT: Record<ChangeEvent, string> = { "price-raised": "Price raised", "price-lowered": "Price lowered", stopped: "Stopped selling", resumed: "Resumed selling" };
/** The data seller's reason codes in our words; any other code is shown as the code itself. */
export const CHANGE_REASON: Record<string, string> = {
  "balance-under-floor": "its USDC fell under the cost of one AI summary",
  "balance-under-stop": "its USDC fell under its stop level",
  "balance-at-floor": "its USDC is back above the cost of one AI summary",
  operator: "set by its operator",
};
export const changeGloss = (reason: string): string | null => (Object.hasOwn(CHANGE_REASON, reason) ? CHANGE_REASON[reason] : null);

export const KIND_WORDS: Record<LedgerKind, string> = {
  revenue: "revenue",
  "usdc-cost": "paid in USDC on Hedera",
  "hbar-fee": "network fees",
  "offchain-cost": "cost paid off chain",
  "service-change": "price change (no money moved)",
};
export const CLASS_WORDS: Record<PayerClass, { label: string; tone: "proof" | "caution" | "quiet" }> = {
  external: { label: "External", tone: "proof" },
  "funded-by-us": { label: "Funded by us", tone: "caution" },
  ours: { label: "Ours", tone: "quiet" },
  mixed: { label: "Partly funded by us", tone: "caution" },
  unclassified: { label: "Not classified yet", tone: "quiet" },
};

/** Its name in the indexer (`sealedAgentName("data-seller")`). */
export const DATA_SELLER = "data-seller";

const HOW_TO_LAUNCH = "You launch one with a sentence in Claude Code: it shows you the rules and the total budget, and nothing is signed until you confirm.";
/** "Really ran on Hedera testnet" only for the indexer's own list, never over example data, never over an empty list. */
export function templatesLead(demo: boolean, count: number | null): string {
  if (!demo && count !== null && count > 0) return `Each template below has really run on Hedera testnet, end to end. ${HOW_TO_LAUNCH}`;
  return `Templates appear here once an agent of theirs has made a real transaction on Hedera testnet. ${HOW_TO_LAUNCH}`;
}

/** The page of an agent, in the address bar: name and owner checked, so nothing else reaches a request. */
export function agentPath(pathname: string): string | null {
  const m = /^\/agents\/([a-z][a-z0-9-]{0,31})\/?$/.exec(pathname);
  return m ? m[1] : null;
}
