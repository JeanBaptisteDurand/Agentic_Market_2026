/**
 * The agents (spec S4 § 1): the online agents of an owner (the demo fleet by default), and the
 * books of our sealed agents, with their revenue split into external, funded by us and ours (I12).
 */
import { useState, type FormEvent } from "react";
import { EntityIdSchema, agentGroup, hashscanAccountUrl, type FleetResponse } from "@am/sdk";
import type { LedgerResponse, PayerClass, RevenueResponse } from "@am/api/schemas";
import { Badge, Freshness, Gate, HashscanLink, Id, Notice, PageTitle, Section, StateBadge, When, type Tone } from "../components/ui.tsx";
import { useApi, usePolled } from "../hooks.ts";
import { tokenUnit } from "../lib/tokens.ts";
import { navigate, Link } from "../router.tsx";

export const CLASS: Record<PayerClass, { label: string; tone: Tone }> = {
  external: { label: "External", tone: "seal" },
  "funded-by-us": { label: "Funded by us", tone: "caution" },
  ours: { label: "Ours", tone: "quiet" },
  mixed: { label: "Partly funded by us", tone: "caution" },
  unclassified: { label: "Not classified yet", tone: "quiet" },
};

/** `owner` comes from the address (`?owner=`): anything that is not a `0.0.x` id is refused, never used. */
export function AgentsPage({ owner }: { owner: string | null }) {
  const api = useApi();
  const health = usePolled(() => api.health(), "agents-health", 60_000);
  const invalid = owner !== null && !EntityIdSchema.safeParse(owner).success;
  const demoOwner = health.data?.demoOwner ?? null;
  const shown = invalid ? null : (owner ?? (demoOwner !== null && EntityIdSchema.safeParse(demoOwner).success ? demoOwner : null));
  return (
    <div>
      <PageTitle lead="Online agents act for their owner within rules a contract enforces; sealed agents sell a service and keep their books on Hedera. Every line below links to its proof.">Agents</PageTitle>
      <OwnerFleet owner={shown} isDemo={owner === null && shown !== null} invalid={invalid} />
      <Books />
    </div>
  );
}

function OwnerFleet({ owner, isDemo, invalid }: { owner: string | null; isDemo: boolean; invalid: boolean }) {
  const api = useApi();
  const fleet = usePolled(
    () => (owner ? api.fleet(owner) : Promise.resolve({ kind: "pending" as const, message: "No owner is chosen, and no demo fleet is set." })),
    `fleet-${owner}`,
  );
  const owners = usePolled(() => api.owners(), "owners", 60_000);
  return (
    <Section title={isDemo ? "The demo fleet" : "Online agents"} aside={owner ? <>Owner <Id value={owner} href={hashscanAccountUrl(owner)} /></> : null}>
      <OwnerForm key={`${owner}-${invalid}`} current={owner} initialError={invalid ? OWNER_ERROR : null} />
      {owners.data && owners.data.owners.length > 1 ? (
        <p className="mt-3 text-sm text-muted">
          Other owners:{" "}
          {owners.data.owners
            .filter((o) => o.owner !== owner)
            .slice(0, 12)
            .map((o, i) => (
              <span key={o.owner}>
                {i > 0 ? ", " : ""}
                <Link to={`/agents?owner=${o.owner}`} className="font-mono">
                  {o.owner}
                </Link>
              </span>
            ))}
        </p>
      ) : null}
      <div className="mt-6">
        {owner ? (
          <Gate polled={fleet} what="the fleet">
            {(data) => <FleetView fleet={data} />}
          </Gate>
        ) : invalid ? null : (
          <p className="text-muted">Enter an owner's account to see its agents.</p>
        )}
      </div>
    </Section>
  );
}

const OWNER_ERROR = "An owner is a Hedera account id, like 0.0.1234.";

function OwnerForm({ current, initialError }: { current: string | null; initialError: string | null }) {
  const [value, setValue] = useState(current ?? "");
  const [error, setError] = useState<string | null>(initialError);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim();
    if (!EntityIdSchema.safeParse(v).success) {
      setError(OWNER_ERROR);
      return;
    }
    setError(null);
    navigate(`/agents?owner=${v}`);
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3" noValidate>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        Show the agents of
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="0.0.1234"
          inputMode="decimal"
          aria-invalid={error !== null}
          aria-describedby={error ? "owner-error" : undefined}
          className="w-48 rounded border border-rule bg-paper px-2 py-1 font-mono text-base font-normal"
        />
      </label>
      <button type="submit" className="rounded border border-ink px-3 py-1 font-semibold">
        Show
      </button>
      {error ? (
        <p id="owner-error" className="w-full text-sm text-refused">
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function FleetView({ fleet }: { fleet: FleetResponse }) {
  if (fleet.agents.length === 0) {
    return (
      <>
        <p>This owner has no online agent yet.</p>
        <p className="mt-1 text-muted">
          An agent starts from one sentence in Claude Code: see the <Link to="/templates">agent templates</Link> that run now.
        </p>
      </>
    );
  }
  const order = ["to-check", "starting", "running", "paused", "stopped"];
  const agents = [...fleet.agents].sort((a, b) => order.indexOf(agentGroup(a.state, a.alerts)) - order.indexOf(agentGroup(b.state, b.alerts)));
  return (
    <>
      <ul className="m-0 list-none divide-y divide-rule p-0">
        {agents.map((a) => {
          const first = a.budget?.tokens[0];
          const toCheck = agentGroup(a.state, a.alerts) === "to-check";
          return (
            <li key={a.name} className="grid gap-2 py-4 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,14rem)] md:gap-6">
              <div>
                <Link to={`/agents/${a.name}?owner=${fleet.owner}`} className="font-mono text-lg font-semibold">
                  {a.name}
                </Link>
                <p className="text-sm text-muted">
                  {a.template}
                  {a.aiModel ? `, ${a.aiModel}` : ""}
                  {a.watching ? ` · watching ${a.watching.length > 0 ? a.watching.join(", ") : "no agent now"}` : ""}
                </p>
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <StateBadge state={a.state} />
                  {a.pausedBy ? <span className="text-sm text-muted">by {a.pausedBy === "sentinel" ? "the Sentinel" : "its owner"}</span> : null}
                  {toCheck && a.state !== "error" && a.state !== "offline" ? <Badge tone="refused">To check</Badge> : null}
                  {a.alerts.map((x, i) => (
                    <span key={i} className={x.isTest ? "text-sm text-muted" : "text-sm text-refused"}>
                      {x.text}
                    </span>
                  ))}
                </div>
                {a.lastAction ? (
                  <p className="mt-1">
                    {a.lastAction.text} <span className="text-sm text-muted"><When iso={a.lastAction.at} relativeOnly /></span>{" "}
                    {a.lastAction.link ? <HashscanLink href={a.lastAction.link} className="text-sm">on HashScan</HashscanLink> : null}
                  </p>
                ) : null}
              </div>
              <div className="tabular text-sm">
                {first ? (
                  <p>
                    <span className="font-semibold">
                      {first.spentToday} of {first.dailyCap} {tokenUnit(first.tokenId, first.symbol)}
                    </span>{" "}
                    today, {first.maxPerOperation} at most per operation
                  </p>
                ) : a.vault === null ? (
                  <p className="text-muted">No vault: it spends nothing, it can only pause.</p>
                ) : null}
                {a.nextTurn ? (
                  <p className="text-muted">
                    Next turn <When iso={a.nextTurn} relativeOnly />
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-3">
        <Freshness updatedAt={fleet.updatedAt} source={fleet.source} />
      </div>
    </>
  );
}

function Books() {
  const api = useApi();
  const revenue = usePolled(() => api.revenue(), "books-revenue");
  const ledger = usePolled(() => api.ledger({ limit: 15 }), "books-ledger");
  return (
    <Section title="The books of our sealed agents" id="books" aside="Hedera's Most Profitable Agent: revenue from others only">
      <Gate polled={revenue} what="the revenue">
        {(r) => <RevenueView revenue={r} />}
      </Gate>
      <div className="mt-8">
        <Gate polled={ledger} what="the books">
          {(l) => <LedgerView ledger={l} />}
        </Gate>
      </div>
    </Section>
  );
}

export function RevenueView({ revenue: r }: { revenue: RevenueResponse }) {
  return (
    <div>
      {!r.classification.complete ? (
        <Notice tone="caution">
          <p className="font-semibold">External revenue is confirmed buyer by buyer; it counts once confirmed.</p>
          <p className="mt-1">
            Our list of our own accounts is incomplete ({r.classification.missing.join(", ")}): until it is, a payment from one of them could look external. We would rather show nothing than a figure that flatters us.
          </p>
        </Notice>
      ) : null}
      <dl className="tabular mt-4 grid gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-sm font-semibold text-muted">External revenue</dt>
          <dd className="m-0 text-2xl font-bold">{r.classification.complete && r.totals.external !== null ? `${r.totals.external} USDC` : "On confirmation"}</dd>
          <dd className="m-0 text-sm text-muted">paid by others, with their own USDC</dd>
        </div>
        <div>
          <dt className="text-sm font-semibold text-muted">Funded by us</dt>
          <dd className="m-0 text-2xl font-bold">{r.totals.fundedByUs} USDC</dd>
          <dd className="m-0 text-sm text-muted">our faucet's credit, up to what it gave, and the demo button</dd>
        </div>
        <div>
          <dt className="text-sm font-semibold text-muted">Ours</dt>
          <dd className="m-0 text-2xl font-bold">{r.totals.ours} USDC</dd>
          <dd className="m-0 text-sm text-muted">the team's 5 accounts, our machines and our agents: never counted as revenue</dd>
        </div>
      </dl>
      <p className="mt-3 max-w-[72ch] text-sm text-muted">
        The faucet's grants are public on Hedera ({r.classification.faucetServed} addresses served), so anyone can redo this split. HBAR given for fees changes nothing: fees are not revenue.
      </p>
    </div>
  );
}

export function LedgerView({ ledger }: { ledger: LedgerResponse }) {
  return (
    <div>
      <div className="overflow-x-auto">
        <table className="tabular w-full min-w-[44rem] border-collapse text-left text-[0.95rem]">
          <caption className="mb-2 text-left text-sm text-muted">Each sealed agent writes every revenue and every cost on its own HCS topic. Costs paid off chain are declared there too, and marked so.</caption>
          <thead>
            <tr className="border-b border-rule text-sm text-muted">
              <th className="py-2 pr-4 font-semibold">Agent</th>
              <th className="py-2 pr-4 font-semibold">External</th>
              <th className="py-2 pr-4 font-semibold">Funded by us</th>
              <th className="py-2 pr-4 font-semibold">Ours</th>
              <th className="py-2 pr-4 font-semibold">USDC costs</th>
              <th className="py-2 pr-4 font-semibold">HBAR fees</th>
              <th className="py-2 pr-4 font-semibold">Off chain, declared</th>
              <th className="py-2 pr-4 font-semibold">Net USDC (all payers, USDC costs only)</th>
            </tr>
          </thead>
          <tbody>
            {ledger.agents.map((a) => (
              <tr key={a.ledgerTopic} className="border-b border-rule align-baseline">
                <td className="py-2 pr-4">
                  {a.role === "data-seller" ? (
                    <Link to="/data-seller" className="font-semibold">
                      {a.name}
                    </Link>
                  ) : (
                    <span className="font-semibold">{a.name}</span>
                  )}{" "}
                  <HashscanLink href={a.ledgerLink} className="text-sm">
                    books
                  </HashscanLink>
                  {!a.machineVerified ? <span className="block text-sm text-caution">machine not verified now</span> : null}
                </td>
                <td className="py-2 pr-4">{a.revenue.external ?? <span className="text-muted">on confirmation</span>}</td>
                <td className="py-2 pr-4">{a.revenue.fundedByUs}</td>
                <td className="py-2 pr-4">{a.revenue.ours}</td>
                <td className="py-2 pr-4">{a.costs.usdc}</td>
                <td className="py-2 pr-4">{a.costs.hbar}</td>
                <td className="py-2 pr-4">{a.costs.offchainUsd} USD</td>
                <td className={`py-2 pr-4 font-semibold ${a.netUsdc.startsWith("-") ? "text-refused" : ""}`}>{a.netUsdc}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="mt-8 mb-2 font-bold">Newest lines</h3>
      <ul className="m-0 list-none divide-y divide-rule p-0">
        {ledger.lines.map((l) => (
          <LedgerLineItem key={`${l.ledgerTopic}-${l.sequence}`} line={l} />
        ))}
      </ul>
      {ledger.lines.length === 0 ? <p className="text-muted">No line yet.</p> : null}
      <div className="mt-3">
        <Freshness updatedAt={ledger.updatedAt} />
      </div>
    </div>
  );
}

type LedgerLine = LedgerResponse["lines"][number];

const KIND: Record<LedgerLine["kind"], string> = {
  revenue: "revenue",
  "usdc-cost": "paid in USDC on Hedera",
  "hbar-fee": "network fees",
  "offchain-cost": "cost paid off chain",
  "service-change": "price change (no money moved)",
};

type ChangeEvent = NonNullable<LedgerLine["change"]>["event"];

export const CHANGE_EVENT: Record<ChangeEvent, string> = {
  "price-raised": "Price raised",
  "price-lowered": "Price lowered",
  stopped: "Stopped selling",
  resumed: "Resumed selling",
};

/** The data seller's reason codes in our words; any other code is shown as the code itself. */
export const CHANGE_REASON: Record<string, string> = {
  "balance-under-floor": "its USDC fell under the cost of one AI summary",
  "balance-under-stop": "its USDC fell under its stop level",
  "balance-at-floor": "its USDC is back above the cost of one AI summary",
  operator: "set by its operator",
};

/** What a service-change line changed: "Price raised: 0.02 → 0.025 USDC, balance-under-floor (…)". Every value is shown as text. */
export function ChangeText({ line }: { line: LedgerLine }) {
  const change = line.change;
  if (!change) return <span>{KIND[line.kind]}</span>;
  const gloss = Object.hasOwn(CHANGE_REASON, change.reason) ? CHANGE_REASON[change.reason] : null;
  return (
    <span>
      {CHANGE_EVENT[change.event]}
      {change.previousAmount !== line.amount ? (
        <span className="tabular">
          : {change.previousAmount} → {line.amount} {line.asset}
        </span>
      ) : (
        <span className="tabular">
          {" "}
          at {line.amount} {line.asset}
        </span>
      )}
      <span className="text-muted">
        {" "}
        on <span className="font-mono text-sm">{change.service}</span>, reason <span className="font-mono text-sm">{change.reason}</span>
        {gloss ? ` (${gloss})` : ""}. No money moved.
      </span>
    </span>
  );
}

/** A revenue line the indexer's settlement audit did not count: refused (with its reason) or pending; null when it counts (or is not audited). */
export function uncounted(line: Pick<LedgerLine, "settlement">): { tone: Tone; text: string } | null {
  const s = line.settlement;
  if (!s || s.status === "verified") return null;
  // the reason is the indexer's own words: shown as text only
  if (s.status === "refused") return { tone: "refused", text: `not counted: ${s.reason ?? "its payment is not shown on the mirror node"}` };
  return { tone: "caution", text: "not counted yet: not read on the mirror node yet" };
}

/** The audit's word on a revenue line the totals leave out (nothing for a counted line). */
export function SettlementNote({ line }: { line: Pick<LedgerLine, "settlement"> }) {
  const note = uncounted(line);
  return note ? <Badge tone={note.tone}>{note.text}</Badge> : null;
}

/** One line of a sealed agent's books. */
export function LedgerLineItem({ line: l }: { line: LedgerLine }) {
  // a revenue line the audit refused or has not read yet is shown, never as money counted
  const left = uncounted(l) !== null;
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-[0.95rem]">
      {l.kind === "service-change" ? (
        <ChangeText line={l} />
      ) : (
        <>
          <span className={`tabular font-semibold ${left ? "text-muted line-through" : ""}`}>
            {l.kind === "revenue" ? "+" : "−"}
            {l.amount} {l.asset}
          </span>
          <span>{KIND[l.kind]}</span>
        </>
      )}
      <SettlementNote line={l} />
      {l.payerClass ? <Badge tone={CLASS[l.payerClass].tone}>{CLASS[l.payerClass].label}</Badge> : null}
      {l.counterparty ? <Id value={l.counterparty} href={hashscanAccountUrl(l.counterparty)} /> : null}
      {l.vendor ? <span className="text-muted">to {l.vendor}, declared</span> : null}
      <span className="text-sm text-muted">
        <When iso={l.at} relativeOnly />
      </span>
      {l.link ? <HashscanLink href={l.link} className="text-sm">payment</HashscanLink> : null}
      <HashscanLink href={l.messageLink} className="text-sm">
        line on HCS
      </HashscanLink>
      {/* what a skill's split kept for its next AI plan: the indexer's text (from a fixed reason code, never the machine's words), never summed */}
      {l.kept ? <span className="basis-full text-sm text-muted">{l.kept.text}</span> : null}
    </li>
  );
}
