/**
 * The data seller, "Hedera DeFi snapshot" (spec S6 § 2 ter; spec S4 § 1, the agents' books): a
 * paid service in its own sealed machine. What Hedera says of its machine, the price it asks now,
 * its books (sales by payer class, its three kinds of cost) and its price history, all read from
 * its `ledger-<agent>` topic by our indexer. Everything it wrote is shown as text.
 */
import { hashscanAccountUrl } from "@am/sdk";
import type { LedgerAgent, LedgerResponse, MachinesResponse } from "@am/api/schemas";
import { CopyButton, Facts, Freshness, Gate, HashscanLink, Id, Notice, PageTitle, Section, When } from "../components/ui.tsx";
import { useApi, usePolled } from "../hooks.ts";
import { Link } from "../router.tsx";
import { ChangeText, LedgerLineItem } from "./Agents.tsx";

/** Its name in the indexer (`sealedAgentName("data-seller")`); a skill with that id is named `skill:data-seller`, so this name is ours alone. */
export const DATA_SELLER = "data-seller";

/** How many of its lines the page reads at once (the API serves 500 at most). */
const LINES = 200;

export function DataSellerPage() {
  const api = useApi();
  const machines = usePolled(() => api.machines(), "seller-machines");
  const ledger = usePolled(() => api.ledger({ agent: DATA_SELLER, limit: LINES }), "seller-ledger");
  return (
    <div>
      <PageTitle lead="An agent in its own sealed machine sells a signed snapshot of Hedera prices to other agents, per call, in USDC via x402: Chainlink and Supra, the SaucerSwap V1 and V2 quotes, their age, and how far the test pool is from the market. It buys its one-sentence summary from our private AI gateway, and writes every sale, every cost and every price change on its own HCS topic. Data, not advice: it never says buy or sell.">
        The data seller: Hedera DeFi snapshot
      </PageTitle>

      <Section title="Its machine, as Hedera sees it now">
        <Gate polled={machines} what="its machine">
          {(data) => <SellerMachines machines={data} />}
        </Gate>
      </Section>

      {/* Before the books, which arrive last: nothing static sits under them to jump down. */}
      <Section title="How another agent buys a snapshot">
        <ul className="max-w-[70ch] list-disc space-y-2 pl-5">
          <li>
            <span className="font-mono">GET /v1/snapshot</span> on its machine answers <span className="font-mono">402</span> with its price, paid with x402 <span className="font-mono">exact</span> in Circle USDC (<span className="font-mono">0.0.429274</span>) on Hedera testnet.
          </li>
          <li>A careful buyer pays only an account admitted on Hedera for the role <span className="font-mono">data-seller</span>, and equal to the wallet of its ERC-8004 identity.</li>
          <li>The answer is signed by the key born in its enclave; a changed fact breaks the signature.</li>
          <li>A price that is stale or missing is said so, never invented; nothing is charged when every fact is missing.</li>
        </ul>
      </Section>

      {ledger.data === null && ledger.latest?.kind === "not-found" ? (
        <Section title="Its books">
          <p className="text-muted">It has not written its books on Hedera yet: its sales, costs and prices appear here from its first line.</p>
        </Section>
      ) : (
        <Gate polled={ledger} what="its books">
          {(data) => <SellerBooks ledger={data} />}
        </Gate>
      )}
    </div>
  );
}

function SellerMachines({ machines }: { machines: MachinesResponse }) {
  const mine = machines.machines.filter((m) => m.role === "data-seller");
  if (mine.length === 0) return <p className="text-muted">No data seller is admitted on Hedera yet.</p>;
  return (
    <ul className="m-0 list-none divide-y divide-rule p-0">
      {mine.map((m) => (
        <li key={m.address} className="py-3">
          <p>
            {m.verified ? <span className="font-semibold text-seal">Verified now</span> : <span className="font-semibold text-caution">Not verified now ({m.status})</span>}
            {m.account ? (
              <>
                {" "}
                · account <Id value={m.account} href={hashscanAccountUrl(m.account)} />
              </>
            ) : null}{" "}
            · admission ends <When iso={m.expiresAt} relativeOnly /> · <HashscanLink href={m.admissionLink}>its admission on HashScan</HashscanLink>
          </p>
          {m.publicUrl ? (
            <p className="mt-1">
              Buy a snapshot: <code className="font-mono break-all">GET {m.publicUrl}/v1/snapshot</code> <CopyButton text={`curl -i ${m.publicUrl}/v1/snapshot`} label="Copy a curl call" />
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function SellerBooks({ ledger }: { ledger: LedgerResponse }) {
  const agents = ledger.agents.filter((a) => a.role === "data-seller");
  const mine = new Set(agents.map((a) => a.ledgerTopic));
  const lines = ledger.lines.filter((l) => mine.has(l.ledgerTopic));
  const sales = lines.filter((l) => l.kind === "revenue");
  const costs = lines.filter((l) => l.kind === "usdc-cost" || l.kind === "hbar-fee" || l.kind === "offchain-cost");
  const changes = lines.filter((l) => l.kind === "service-change");
  const shown = lines.length < ledger.total ? `the newest ${lines.length} of its ${ledger.total} lines` : null;
  return (
    <>
      <Section title="Its price">
        {agents.map((a) => (
          <PriceNow key={a.ledgerTopic} agent={a} />
        ))}
      </Section>

      <Section title="Its books" aside={<Link to="/agents#books">all our sealed agents</Link>}>
        {agents.map((a) => (
          <BooksFigures key={a.ledgerTopic} agent={a} />
        ))}
        <div className="mt-3">
          <Freshness updatedAt={ledger.updatedAt} />
        </div>
      </Section>

      <Section title="Price history" aside="each new price, stop and resume it wrote">
        {changes.length === 0 ? (
          <p className="text-muted">It has kept its first price: no change written yet.</p>
        ) : (
          <ul className="m-0 list-none divide-y divide-rule p-0">
            {changes.map((l) => (
              <li key={`${l.ledgerTopic}-${l.sequence}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-[0.95rem]">
                <ChangeText line={l} />
                <span className="text-sm text-muted">
                  <When iso={l.at} />
                </span>
                <HashscanLink href={l.messageLink} className="text-sm">
                  line on HCS
                </HashscanLink>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Sales" aside="who paid, and whether it was our own money">
        {sales.length === 0 ? (
          <p className="text-muted">No sale yet.</p>
        ) : (
          <ul className="m-0 list-none divide-y divide-rule p-0">
            {sales.slice(0, 50).map((l) => (
              <LedgerLineItem key={`${l.ledgerTopic}-${l.sequence}`} line={l} />
            ))}
          </ul>
        )}
      </Section>

      <Section title="Costs" aside="its AI, its network fees, its machine (declared)">
        {costs.length === 0 ? (
          <p className="text-muted">No cost written yet.</p>
        ) : (
          <ul className="m-0 list-none divide-y divide-rule p-0">
            {costs.slice(0, 50).map((l) => (
              <LedgerLineItem key={`${l.ledgerTopic}-${l.sequence}`} line={l} />
            ))}
          </ul>
        )}
        {shown ? <p className="mt-3 text-sm text-muted">Shown here: {shown}. The totals above count them all.</p> : null}
      </Section>
    </>
  );
}

function PriceNow({ agent }: { agent: LedgerAgent }) {
  const s = agent.service;
  if (!s) return <p className="text-muted">No sale and no price written yet.</p>;
  return (
    <div className="mb-4">
      <p className="text-2xl font-bold">
        <span className="tabular">{s.price} USDC</span> <span className="text-base font-semibold text-muted">per call</span>
      </p>
      {s.stopped ? (
        <Notice tone="caution">
          <p className="font-semibold">It has stopped selling.</p>
          <p className="mt-1">Its balance ran under its stop level: it refuses new calls before any payment, and resumes on its own when its balance is back.</p>
        </Notice>
      ) : null}
      <p className="mt-1 text-sm text-muted">
        Since <When iso={s.since} relativeOnly />. It raises its price, or stops cleanly, when its balance runs low ({s.changes} {s.changes === 1 ? "change" : "changes"} so far).
      </p>
    </div>
  );
}

function BooksFigures({ agent: a }: { agent: LedgerAgent }) {
  return (
    <div className="mb-6">
      <Facts
        items={[
          ["Sales", <span className="tabular">{a.sales}</span>],
          [
            "Revenue",
            <span className="tabular">
              {a.revenue.total} USDC: {a.revenue.external !== null ? `${a.revenue.external} external` : "external on confirmation"}, {a.revenue.fundedByUs} funded by us, {a.revenue.ours} ours
            </span>,
          ],
          ["Paid in USDC on Hedera", <span className="tabular">{a.costs.usdc} USDC (its AI summaries)</span>],
          ["Network fees", <span className="tabular">{a.costs.hbar} HBAR</span>],
          ["Paid off chain, declared", <span className="tabular">{a.costs.offchainUsd} USD (its machine)</span>],
          ["Net, all payers, USDC costs only", <span className={`tabular font-semibold ${a.netUsdc.startsWith("-") ? "text-refused" : ""}`}>{a.netUsdc} USDC</span>],
          [
            "Its books",
            <>
              <HashscanLink href={a.ledgerLink}>its topic on HashScan</HashscanLink>
              {!a.machineVerified ? <span className="ml-2 text-sm text-caution">machine not verified now</span> : null}
            </>,
          ],
        ]}
      />
      {a.revenue.external === null ? (
        <p className="mt-2 text-sm text-muted">Our list of our own accounts is incomplete: until it is, no external figure is published (a payment from one of them could look external).</p>
      ) : null}
    </div>
  );
}
