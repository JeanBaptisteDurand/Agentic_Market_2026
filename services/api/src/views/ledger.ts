/**
 * The books of our sealed agents (spec S4 § 1, "Agents' ledgers"): each `ledger-<agent>` line,
 * the revenue split into external, funded by us and ours (I12), and the three kinds of cost
 * (USDC paid on Hedera, HBAR fees, declared off-chain costs, marked as such). A `service-change`
 * line (the data seller's new price, stop or resume) moves no money: it is listed with what
 * changed, and never added to a sum. Nor is the `kept` of a skill's split line (`plan-reserve`):
 * the line's amount is what was paid out, and what the machine kept is shown as text.
 */
import { LEDGER_MONEY_KINDS, LedgerLineMessageSchema, hashscanTopicUrl, hashscanTransactionUrl, isDashTransactionId, type LedgerLine } from "@am/sdk";
import type { TopicMessage } from "../chain.ts";
import { compareTimestamps } from "../events.ts";
import { classifyRevenue, totals, type ClassifiedRevenue, type PayerRules } from "../classify.ts";
import { HBAR_DECIMALS, USDC_DECIMALS, fmtAmount, fmtSignedAmount, unixToIso } from "../format.ts";
import type { Classification, ConfirmedExternal, LedgerAgent, LedgerRow, Machine, PayerClass, RevenueResponse, ServiceState } from "../schemas.ts";
import type { AuditedLine, SettlementVerdict } from "../settlementAudit.ts";

/**
 * The settlement audit's verdicts for the revenue lines that name one transaction, on every
 * ledger, in consensus order, one per line, each with the account of the machine that wrote it
 * (`services/api/src/settlementAudit.ts`): only `verified` lines count as revenue.
 */
export type SettlementCheck = (input: { txId: string | null; lines: readonly AuditedLine[] }) => SettlementVerdict[];

export type SealedAgentInput = {
  machine: Machine;
  ledgerTopic: string;
  messages: readonly TopicMessage[];
};

export type ParsedLine = { ledgerTopic: string; sequence: number; consensusTimestamp: string; line: LedgerLine };

export type LedgerBuild = {
  agents: LedgerAgent[];
  /** Every valid line, newest first. */
  rows: LedgerRow[];
  /** Revenue classification by `<topic>/<sequence>`. */
  classified: Map<string, ClassifiedRevenue>;
  revenue: Omit<RevenueResponse, "updatedAt" | "source" | "classification" | "tokenId" | "faucetGrants">;
};

/** The roles whose machine keeps a `ledger-<agent>` topic (its first created topic): the gateway, the data seller, each skill. */
export function keepsLedger(role: string): boolean {
  return role === "inference" || role === "data-seller" || role.startsWith("skill:");
}

/** The names of our own sealed agents: a skill never takes one (`?agent=` matches by name). */
const RESERVED_NAMES: ReadonlySet<string> = new Set(["gateway", "data-seller"]);

/**
 * `gateway` for the inference machine, the skill id for `skill:<id>`, `data-seller` for the data
 * seller, else the role. A skill whose id is one of our names (`gateway`, `data-seller`) keeps its
 * full role (`skill:data-seller`): its lines never mix with ours under one name.
 */
export function sealedAgentName(role: string): string {
  if (role === "inference") return "gateway";
  if (role.startsWith("skill:")) {
    const id = role.slice("skill:".length);
    return RESERVED_NAMES.has(id) ? role : id;
  }
  return role;
}

const decimalsOf = (asset: LedgerLine["asset"]): number => (asset === "HBAR" ? HBAR_DECIMALS : USDC_DECIMALS);

/**
 * `complete`: our list of our own accounts is complete (I12). While it is not, a payment that
 * looks external could be a team member's: no external figure is published (null), and such a
 * line's class is `unclassified`. Except for the buyers the team confirmed as outside
 * (`rules.confirmedExternal`): their lines keep their class and their external part, and the
 * external figures (per agent, in total) count those buyers only, null where none of them paid.
 */
export function buildLedgers(sealed: readonly SealedAgentInput[], rules: PayerRules, complete: boolean, settlement?: SettlementCheck): LedgerBuild {
  const parsed: ParsedLine[] = [];
  const invalid = new Map<string, number>();
  for (const s of sealed) {
    let bad = 0;
    for (const m of s.messages) {
      // Only the machine writes its books: a line another account paid for is not its own.
      const p = m.payerAccountId === s.machine.account ? LedgerLineMessageSchema.safeParse(m.json) : null;
      if (!p?.success) {
        bad++;
        continue;
      }
      parsed.push({ ledgerTopic: s.ledgerTopic, sequence: m.sequenceNumber, consensusTimestamp: m.consensusTimestamp, line: p.data.line });
    }
    invalid.set(s.ledgerTopic, bad);
  }

  // The settlement audit: the revenue lines that name one transaction are checked together, on
  // every ledger, in consensus order, against what that transaction credited each machine and
  // debited each line's payer (one pack, many calls; one transfer paying two machines: red team 2, A1).
  const accountOf = new Map(sealed.map((s) => [s.ledgerTopic, s.machine.account]));
  const groups = new Map<string, ParsedLine[]>();
  for (const p of parsed) {
    if (p.line.kind !== "revenue") continue;
    const key = p.line.txId ?? `${p.ledgerTopic}|`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const verdicts = new Map<string, SettlementVerdict>();
  const lineKey = (p: ParsedLine) => `${p.ledgerTopic}/${p.sequence}`;
  if (settlement !== undefined) {
    for (const lines of groups.values()) {
      lines.sort((a, b) => compareTimestamps(a.consensusTimestamp, b.consensusTimestamp) || (a.ledgerTopic < b.ledgerTopic ? -1 : a.ledgerTopic > b.ledgerTopic ? 1 : 0) || a.sequence - b.sequence);
      const got = settlement({
        txId: lines[0]!.line.txId,
        lines: lines.map((p) => ({ account: accountOf.get(p.ledgerTopic) ?? null, counterparty: p.line.counterparty, amount: BigInt(p.line.amount), at: p.line.at })),
      });
      lines.forEach((p, i) => verdicts.set(lineKey(p), got[i]!));
    }
  }
  const verdictOf = (p: ParsedLine): SettlementVerdict | null => (p.line.kind === "revenue" ? (verdicts.get(lineKey(p)) ?? null) : null);

  const classified = classifyRevenue(
    parsed
      // only a line whose settlement the mirror node shows counts (when audited)
      .filter((p) => p.line.kind === "revenue" && p.line.counterparty !== null && (verdictOf(p)?.status ?? "verified") === "verified")
      .map((p) => ({
        key: `${p.ledgerTopic}/${p.sequence}`,
        payer: p.line.counterparty!,
        amount: BigInt(p.line.amount),
        at: p.line.at,
        order: p.consensusTimestamp,
      })),
    rules,
  );

  // a line's external part is published once our list is complete, or when its buyer is a confirmed outside buyer
  const publishable = (c: ClassifiedRevenue): boolean => complete || c.confirmedExternal;
  const external = (c: ClassifiedRevenue): string | null => (publishable(c) ? fmtAmount(c.external, USDC_DECIMALS) : null);
  /** The external figure of a set of lines: all of them once complete; before, the confirmed buyers' only (null if none). */
  const externalOf = (cs: readonly ClassifiedRevenue[]): string | null => {
    const counted = cs.filter(publishable);
    if (!complete && counted.length === 0) return null;
    return fmtAmount(counted.reduce((n, c) => n + c.external, 0n), USDC_DECIMALS);
  };
  const classOf = (c: ClassifiedRevenue): PayerClass =>
    !publishable(c) && (c.payerClass === "external" || c.payerClass === "mixed") ? "unclassified" : c.payerClass;

  const rows: LedgerRow[] = parsed.map((p) => {
    const c = classified.get(`${p.ledgerTopic}/${p.sequence}`);
    const line = p.line;
    return {
      ledgerTopic: p.ledgerTopic,
      sequence: p.sequence,
      kind: line.kind,
      amount: fmtAmount(BigInt(line.amount), decimalsOf(line.asset)),
      asset: line.asset,
      counterparty: line.counterparty,
      payerClass: c ? classOf(c) : null,
      split: c
        ? { external: external(c), fundedByUs: fmtAmount(c.fundedByUs, USDC_DECIMALS), ours: fmtAmount(c.ours, USDC_DECIMALS) }
        : null,
      vendor: line.vendor ?? null,
      txId: line.txId,
      link: isDashTransactionId(line.txId) ? hashscanTransactionUrl(line.txId) : null,
      receiptHash: line.receiptHash,
      at: unixToIso(line.at),
      period: line.period ? { from: unixToIso(line.period.from), to: unixToIso(line.period.to) } : null,
      messageLink: hashscanTransactionUrl(p.consensusTimestamp),
      change: changeOf(line),
      kept: keptOf(line),
      settlement: verdictOf(p),
    };
  });
  rows.sort((a, b) => b.at.localeCompare(a.at) || b.sequence - a.sequence);

  const agents: LedgerAgent[] = sealed.map((s) => {
    const mine = parsed.filter((p) => p.ledgerTopic === s.ledgerTopic);
    const own = [...classified.values()].filter((c) => c.key.startsWith(`${s.ledgerTopic}/`));
    const revenue = totals(own);
    // Money kinds only: a service-change line's amount is a price, never added to anything.
    const sum = (kind: (typeof LEDGER_MONEY_KINDS)[number]) => mine.filter((p) => p.line.kind === kind).reduce((n, p) => n + BigInt(p.line.amount), 0n);
    const usdcCost = sum("usdc-cost");
    // a sale counts as its revenue does: a refused or pending line is listed, never counted
    const sales = mine.filter((p) => p.line.kind === "revenue" && (verdictOf(p)?.status ?? "verified") === "verified");
    return {
      ledgerTopic: s.ledgerTopic,
      ledgerLink: hashscanTopicUrl(s.ledgerTopic),
      name: sealedAgentName(s.machine.role),
      role: s.machine.role,
      address: s.machine.address,
      account: s.machine.account,
      machineVerified: s.machine.verified,
      revenue: {
        external: externalOf(own),
        fundedByUs: fmtAmount(revenue.fundedByUs, USDC_DECIMALS),
        ours: fmtAmount(revenue.ours, USDC_DECIMALS),
        total: fmtAmount(revenue.total, USDC_DECIMALS),
      },
      costs: {
        usdc: fmtAmount(usdcCost, USDC_DECIMALS),
        hbar: fmtAmount(sum("hbar-fee"), HBAR_DECIMALS),
        offchainUsd: fmtAmount(sum("offchain-cost"), USDC_DECIMALS),
      },
      netUsdc: fmtSignedAmount(revenue.total - usdcCost, USDC_DECIMALS),
      lines: mine.length,
      sales: sales.length,
      // a refused or pending sale never sets the price shown (its fallback when no change was written)
      service: serviceState(s.machine.role, mine.filter((p) => p.line.kind !== "revenue" || (verdictOf(p)?.status ?? "verified") === "verified")),
      invalidMessages: invalid.get(s.ledgerTopic) ?? 0,
    };
  });
  // The agents that earn from others first. Hedera's "Most Profitable Agent" entry is the data seller
  // (JB, 4/12, README "Hedera prizes"); video-cut is the skill store's example. The order follows revenue, not the entry.
  agents.sort(
    (a, b) =>
      Number(b.revenue.external ?? 0) - Number(a.revenue.external ?? 0) ||
      Number(b.revenue.total) - Number(a.revenue.total) ||
      a.name.localeCompare(b.name),
  );

  const all = totals(classified.values());
  return {
    agents,
    rows,
    classified,
    revenue: {
      totals: {
        external: externalOf([...classified.values()]),
        fundedByUs: fmtAmount(all.fundedByUs, USDC_DECIMALS),
        ours: fmtAmount(all.ours, USDC_DECIMALS),
        total: fmtAmount(all.total, USDC_DECIMALS),
      },
      agents: agents.map((a) => ({ ledgerTopic: a.ledgerTopic, name: a.name, role: a.role, revenue: a.revenue })),
    },
  };
}

/** What a `service-change` line changed (the schema guarantees its four fields on that kind only). */
function changeOf(line: LedgerLine): LedgerRow["change"] {
  if (line.kind !== "service-change" || !line.event || !line.service || line.previousAmount === undefined || !line.reason) return null;
  return { event: line.event, service: line.service, previousAmount: fmtAmount(BigInt(line.previousAmount), USDC_DECIMALS), reason: line.reason };
}

/**
 * What a `usdc-cost` line kept (the fixed code `plan-reserve` and its `kept`, schema-checked), said
 * as text written here from the code: never the machine's words, never added to a sum.
 */
function keptOf(line: LedgerLine): LedgerRow["kept"] {
  if (line.kind !== "usdc-cost" || line.reason !== "plan-reserve" || line.kept === undefined) return null;
  const amount = fmtAmount(BigInt(line.kept), USDC_DECIMALS);
  return { reason: "plan-reserve", amount, text: `${amount} USDC kept by the machine for its next AI plan (not paid out, not a cost)` };
}

/** In time order: the line's own time, then its place on the topic. */
const newer = (a: ParsedLine, b: ParsedLine): boolean => a.line.at > b.line.at || (a.line.at === b.line.at && a.sequence > b.sequence);

function newest(lines: readonly ParsedLine[]): ParsedLine | null {
  let best: ParsedLine | null = null;
  for (const p of lines) if (best === null || newer(p, best)) best = p;
  return best;
}

/**
 * The price a seller asks now (the data seller, or any agent that wrote a `service-change`). Once
 * it wrote a change, its newest change says it all: its price, and stopped when that change is a
 * stop. A sale never overrides a change: a sale paid before a change can finish (and be signed)
 * after it, at the old price, and the seller always writes `resumed` before it sells again. With
 * no change yet, the price of its newest sale. Null for the other agents, and for a data seller
 * that has neither sold nor changed its price yet.
 */
export function serviceState(role: string, lines: readonly ParsedLine[]): ServiceState | null {
  const changes = lines.filter((p) => p.line.kind === "service-change");
  if (role !== "data-seller" && changes.length === 0) return null;
  const latest = newest(changes) ?? newest(lines.filter((p) => p.line.kind === "revenue"));
  if (!latest) return null;
  return {
    price: fmtAmount(BigInt(latest.line.amount), USDC_DECIMALS),
    since: unixToIso(latest.line.at),
    stopped: latest.line.kind === "service-change" && latest.line.event === "stopped",
    changes: changes.length,
  };
}

export type FaucetGrant = { account: string; granted: bigint; firstTransactionId: string | null };

export function buildFaucetGrants(grants: readonly FaucetGrant[], classified: ReadonlyMap<string, ClassifiedRevenue>): RevenueResponse["faucetGrants"] {
  const spent = new Map<string, bigint>();
  for (const c of classified.values()) {
    if (c.fundedByUs > 0n && c.reason !== "demo button") spent.set(c.effectivePayer, (spent.get(c.effectivePayer) ?? 0n) + c.fundedByUs);
  }
  return grants
    .map((g) => ({
      account: g.account,
      granted: fmtAmount(g.granted, USDC_DECIMALS),
      spentWithUs: fmtAmount(spent.get(g.account) ?? 0n, USDC_DECIMALS),
      link: g.firstTransactionId && isDashTransactionId(g.firstTransactionId) ? hashscanTransactionUrl(g.firstTransactionId) : null,
    }))
    .slice(0, 2000);
}

export function classificationSummary(input: {
  missing: string[];
  teamAccounts: number;
  ourAccounts: number;
  faucetAccounts: number;
  demoRunnerAccounts: number;
  faucetServed: number;
  confirmedExternal?: readonly ConfirmedExternal[];
}): Classification {
  const { confirmedExternal, ...rest } = input;
  return { complete: input.missing.length === 0, ...rest, ...(confirmedExternal && confirmedExternal.length > 0 ? { confirmedExternal: [...confirmedExternal] } : {}) };
}
