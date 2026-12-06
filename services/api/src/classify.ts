/**
 * The revenue classes (spec S4 § 2, invariant I12): who paid our sealed agents.
 *
 * - **ours**: the platform, the operators, the faucet, our test agents, our machines, and the
 *   accounts of the 5 team members: never external;
 * - **funded by us**: an address our faucet served, up to the USDC it gave that address; and the
 *   demo button's account (`demo-runner`), always;
 * - **external**: everyone else. Beyond what our faucet gave an address, the rest of its
 *   payments is external (the money came from elsewhere).
 *
 * A payment made by an online agent counts as its owner's: the agent spends its owner's money
 * (a team member's agent is ours; an agent of an address our faucet served is funded by us).
 * HBAR given for fees changes nothing: fees are not revenue.
 *
 * The grants are consumed in time order, across all our agents. All inputs are public: the
 * faucet's USDC transfers are on Hedera, so anyone can redo this computation.
 *
 * `confirmedExternal` marks a line whose money's account (the owner for an agent's payment) is on
 * the team's reviewed list of confirmed outside buyers: it changes no class and no amount, only
 * whether the line's external part may be published before our own list is complete (views/ledger.ts).
 */
import type { PayerClass } from "./schemas.ts";

export type PayerRules = {
  /** Our accounts, with why each one is ours (`team`, `platform`, `operator`, `faucet`, `test agent`, `our machine`). */
  ours: ReadonlyMap<string, string>;
  /** The demo button's accounts: their payments are funded by us. */
  demoRunner: ReadonlySet<string>;
  /** USDC (base units) our faucet sent to each address it served. */
  faucetGrants: ReadonlyMap<string, bigint>;
  /** Online agents' accounts → their owner's account. */
  agentOwners: ReadonlyMap<string, string>;
  /** The buyers the team confirmed in writing are none of its members' accounts (reviewed by hand). */
  confirmedExternal?: ReadonlySet<string>;
};

export type RevenueInput = {
  /** Unique id of the line (`<ledger topic>/<sequence>`). */
  key: string;
  payer: string;
  /** USDC base units. */
  amount: bigint;
  /** Unix seconds (the receipt's time). */
  at: number;
  /** Tie-breaker for lines at the same second (the consensus timestamp). */
  order: string;
};

export type ClassifiedRevenue = {
  key: string;
  payer: string;
  /** The account whose money it is: the owner for an agent's payment, else the payer. */
  effectivePayer: string;
  payerClass: PayerClass;
  /** Why (our words): `team`, `faucet grant`, `demo button`, `external`… */
  reason: string;
  external: bigint;
  fundedByUs: bigint;
  ours: bigint;
  /** The money's account is a confirmed outside buyer (never true for our accounts or the demo button). */
  confirmedExternal: boolean;
};

export type RevenueTotals = { external: bigint; fundedByUs: bigint; ours: bigint; total: bigint };

export function classifyRevenue(lines: readonly RevenueInput[], rules: PayerRules): Map<string, ClassifiedRevenue> {
  const sorted = [...lines].sort((a, b) => a.at - b.at || (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  const remaining = new Map(rules.faucetGrants);
  const out = new Map<string, ClassifiedRevenue>();
  for (const line of sorted) {
    const owner = rules.agentOwners.get(line.payer);
    const effective = owner ?? line.payer;
    const base = { key: line.key, payer: line.payer, effectivePayer: effective };
    const ourReason = rules.ours.get(line.payer) ?? rules.ours.get(effective);
    if (ourReason !== undefined) {
      out.set(line.key, { ...base, payerClass: "ours", reason: ourReason, external: 0n, fundedByUs: 0n, ours: line.amount, confirmedExternal: false });
      continue;
    }
    if (rules.demoRunner.has(line.payer) || rules.demoRunner.has(effective)) {
      out.set(line.key, { ...base, payerClass: "funded-by-us", reason: "demo button", external: 0n, fundedByUs: line.amount, ours: 0n, confirmedExternal: false });
      continue;
    }
    // The faucet grants pay first: the payer's own (unusual for an agent), then its owner's. So
    // mapping a payer to an owner can only add funding to its line, never take its own away.
    let funded = 0n;
    for (const holder of effective === line.payer ? [line.payer] : [line.payer, effective]) {
      const left = remaining.get(holder);
      if (left === undefined) continue;
      const take = left < line.amount - funded ? left : line.amount - funded;
      remaining.set(holder, left - take);
      funded += take;
    }
    const external = line.amount - funded;
    const payerClass: PayerClass = funded === 0n ? "external" : external === 0n ? "funded-by-us" : "mixed";
    const reason = funded === 0n ? "external" : external === 0n ? "faucet grant" : "beyond its faucet grant";
    const confirmedExternal = rules.confirmedExternal?.has(effective) ?? false;
    out.set(line.key, { ...base, payerClass, reason, external, fundedByUs: funded, ours: 0n, confirmedExternal });
  }
  return out;
}

export function totals(classified: Iterable<ClassifiedRevenue>): RevenueTotals {
  const t: RevenueTotals = { external: 0n, fundedByUs: 0n, ours: 0n, total: 0n };
  for (const c of classified) {
    t.external += c.external;
    t.fundedByUs += c.fundedByUs;
    t.ours += c.ours;
    t.total += c.external + c.fundedByUs + c.ours;
  }
  return t;
}

/** What the configuration still lacks for an honest external figure (I12), by role. */
export function missingForClassification(config: {
  team: readonly string[];
  platform: readonly string[];
  operators: readonly string[];
  verifier?: readonly string[];
  faucet: readonly string[];
  demoRunner: readonly string[];
}): string[] {
  const missing: string[] = [];
  if (config.team.length < 5) missing.push(`team accounts (${config.team.length} of 5)`);
  if (config.platform.length === 0) missing.push("platform account");
  if (config.operators.length === 0) missing.push("operator account");
  if (config.verifier !== undefined && config.verifier.length === 0) missing.push("verifier account (list it even if it is the platform's)");
  if (config.faucet.length === 0) missing.push("faucet account");
  if (config.demoRunner.length === 0) missing.push("demo button account");
  return missing;
}
