/**
 * The books of our sealed agents (spec S4 § 1, "Agents' ledgers"): each `ledger-<agent>` line,
 * the revenue split into external, funded by us and ours (I12), and the three kinds of cost
 * (USDC paid on Hedera, HBAR fees, declared off-chain costs, marked as such).
 */
import { LedgerLineMessageSchema, hashscanTopicUrl, hashscanTransactionUrl, isDashTransactionId, type LedgerLine } from "@am/sdk";
import type { TopicMessage } from "../chain.ts";
import { classifyRevenue, totals, type ClassifiedRevenue, type PayerRules } from "../classify.ts";
import { HBAR_DECIMALS, USDC_DECIMALS, fmtAmount, fmtSignedAmount, unixToIso } from "../format.ts";
import type { Classification, LedgerAgent, LedgerRow, Machine, RevenueResponse } from "../schemas.ts";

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

/** `gateway` for the inference machine, the skill id for `skill:<id>`, else the role. */
export function sealedAgentName(role: string): string {
  if (role === "inference") return "gateway";
  if (role.startsWith("skill:")) return role.slice("skill:".length);
  return role;
}

const decimalsOf = (asset: LedgerLine["asset"]): number => (asset === "HBAR" ? HBAR_DECIMALS : USDC_DECIMALS);

export function buildLedgers(sealed: readonly SealedAgentInput[], rules: PayerRules): LedgerBuild {
  const parsed: ParsedLine[] = [];
  const invalid = new Map<string, number>();
  for (const s of sealed) {
    let bad = 0;
    for (const m of s.messages) {
      const p = LedgerLineMessageSchema.safeParse(m.json);
      if (!p.success) {
        bad++;
        continue;
      }
      parsed.push({ ledgerTopic: s.ledgerTopic, sequence: m.sequenceNumber, consensusTimestamp: m.consensusTimestamp, line: p.data.line });
    }
    invalid.set(s.ledgerTopic, bad);
  }

  const classified = classifyRevenue(
    parsed
      .filter((p) => p.line.kind === "revenue" && p.line.counterparty !== null)
      .map((p) => ({
        key: `${p.ledgerTopic}/${p.sequence}`,
        payer: p.line.counterparty!,
        amount: BigInt(p.line.amount),
        at: p.line.at,
        order: p.consensusTimestamp,
      })),
    rules,
  );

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
      payerClass: c ? c.payerClass : null,
      split: c
        ? { external: fmtAmount(c.external, USDC_DECIMALS), fundedByUs: fmtAmount(c.fundedByUs, USDC_DECIMALS), ours: fmtAmount(c.ours, USDC_DECIMALS) }
        : null,
      vendor: line.vendor ?? null,
      txId: line.txId,
      link: isDashTransactionId(line.txId) ? hashscanTransactionUrl(line.txId) : null,
      receiptHash: line.receiptHash,
      at: unixToIso(line.at),
      period: line.period ? { from: unixToIso(line.period.from), to: unixToIso(line.period.to) } : null,
      messageLink: hashscanTransactionUrl(p.consensusTimestamp),
    };
  });
  rows.sort((a, b) => b.at.localeCompare(a.at) || b.sequence - a.sequence);

  const agents: LedgerAgent[] = sealed.map((s) => {
    const mine = parsed.filter((p) => p.ledgerTopic === s.ledgerTopic);
    const revenue = totals([...classified.values()].filter((c) => c.key.startsWith(`${s.ledgerTopic}/`)));
    const sum = (kind: LedgerLine["kind"]) => mine.filter((p) => p.line.kind === kind).reduce((n, p) => n + BigInt(p.line.amount), 0n);
    const usdcCost = sum("usdc-cost");
    return {
      ledgerTopic: s.ledgerTopic,
      ledgerLink: hashscanTopicUrl(s.ledgerTopic),
      name: sealedAgentName(s.machine.role),
      role: s.machine.role,
      address: s.machine.address,
      account: s.machine.account,
      machineVerified: s.machine.verified,
      revenue: {
        external: fmtAmount(revenue.external, USDC_DECIMALS),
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
      invalidMessages: invalid.get(s.ledgerTopic) ?? 0,
    };
  });
  // The agents that earn from others first (video-cut, the hero of "Most Profitable Agent", leads when it does).
  agents.sort(
    (a, b) =>
      Number(b.revenue.external) - Number(a.revenue.external) ||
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
        external: fmtAmount(all.external, USDC_DECIMALS),
        fundedByUs: fmtAmount(all.fundedByUs, USDC_DECIMALS),
        ours: fmtAmount(all.ours, USDC_DECIMALS),
        total: fmtAmount(all.total, USDC_DECIMALS),
      },
      agents: agents.map((a) => ({ ledgerTopic: a.ledgerTopic, name: a.name, role: a.role, revenue: a.revenue })),
    },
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
}): Classification {
  return { complete: input.missing.length === 0, ...input };
}
