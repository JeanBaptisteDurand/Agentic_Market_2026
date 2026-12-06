// The tab "Data seller" (spec S6 § 2 ter; spec S4 § 1, the agents' books), at `/data-seller`: "Hedera DeFi snapshot",
// a paid service in its own sealed machine. What Hedera says of its machine, the price it asks now, its books (sales by
// payer class, its AI purchases and its other costs) and its price history, all read from its `ledger-<agent>` topic by
// our indexer. Everything it wrote is shown as text. Ported from web/src/pages/DataSeller.tsx.
import { useEffect, useState } from "react";
import { DEMO } from "@/data/api";
import type { ApiMachine } from "@/data/indexer";
import { DATA_SELLER, createAgentsApi, hashscanAccount, type ApiMachines, type BookAgent, type Books } from "../agents-data";
import { Copy, Facts, Freshness, Gate, Go, Id, Out, Panel, When, usePolled, utc } from "../agents-ui";
import { ChangeText, LedgerLineItem } from "../agents-books";
import { readRevocation } from "../read";

const api = createAgentsApi();
/** How many of its lines the tab reads at once (the API serves 500 at most). */
const LINES = 200;

export default function DataSeller() {
  const machines = usePolled(() => api.machines(), "seller-machines");
  const ledger = usePolled(() => api.ledger({ agent: DATA_SELLER, limit: LINES }), "seller-ledger");
  return (
    <div className="pa">
      <p className="pa-lead">
        <strong>Hedera DeFi snapshot.</strong> An agent in its own sealed machine sells a signed snapshot of Hedera prices to other agents, per call, in USDC via x402: Chainlink and Supra, the SaucerSwap V1 and V2 quotes, their age, and how far the test pool is from the market. It buys its one-sentence summary from our private AI gateway, and writes every sale, every cost and every price change on its own HCS topic. Data, not advice: it never says buy or sell.
      </p>
      <div className="pa-cols">
        <Panel title="Its machine" aside="as Hedera sees it now">
          <Gate polled={machines} what="its machine">{(data) => <SellerMachines machines={data} />}</Gate>
        </Panel>
        <Panel title="How to buy">
          <ul className="pa-list">
            <li><span className="pa-mono">GET /v1/snapshot</span> on its machine answers <span className="pa-mono">402</span> with its price, paid with x402 <span className="pa-mono">exact</span> in Circle USDC (<span className="pa-mono">0.0.429274</span>) on Hedera testnet.</li>
            <li>A careful buyer pays only an account admitted on Hedera for the role <span className="pa-mono">data-seller</span>, and equal to the wallet of its ERC-8004 identity.</li>
            <li>The answer is signed by the key born in its enclave; a changed fact breaks the signature.</li>
            <li>A price that is stale or missing is said so, never invented; nothing is charged when every fact is missing.</li>
          </ul>
        </Panel>
      </div>
      {ledger.data === null && ledger.latest?.kind === "not-found" ? (
        <Panel title="Its books">
          <div className="mk-state mk-none"><p className="mk-state-h">No books yet.</p><p>It has not written its books on Hedera yet: its sales, costs and prices appear here from its first line.</p></div>
        </Panel>
      ) : ledger.data === null ? (
        <Panel title="Its books"><Gate polled={ledger} what="its books">{() => null}</Gate></Panel>
      ) : (
        <Gate polled={ledger} what="its books">{(data) => <SellerBooks books={data} />}</Gate>
      )}
    </div>
  );
}

function SellerMachines({ machines }: { machines: ApiMachines }) {
  const mine = machines.machines.filter((m) => m.role === "data-seller");
  if (mine.length === 0) return <div className="mk-state mk-none"><p className="mk-state-h">Not admitted yet.</p><p>No data seller is admitted on Hedera yet.</p></div>;
  return (
    <ul className="pa-rows">
      {mine.map((m) => <SellerMachine key={m.address} m={m} registry={machines.registry.address} />)}
    </ul>
  );
}

/** One admission of the data seller: labelled with its account; a revoked one says when, and offers no call. */
export function SellerMachine({ m, registry, revocation: given }: { m: ApiMachine; registry: string | null; revocation?: { at: string; link: string } | null }) {
  const [read, setRead] = useState<{ at: string; link: string } | null>(null);
  const revoked = m.status === "revoked";
  useEffect(() => {
    if (!revoked || given !== undefined || registry === null || DEMO) return;
    let alive = true;
    void readRevocation(registry, m.address, m.admittedAt).then((r) => {
      if (alive) setRead(r);
    });
    return () => {
      alive = false;
    };
  }, [revoked, given, registry, m.address, m.admittedAt]);
  const revocation = given ?? read;
  const ended = !m.verified && Date.parse(m.expiresAt) <= Date.now();
  return (
    <li className={`pa-row mk-agent ${m.verified ? "mk-agent-verified" : "mk-agent-revoked"}`}>
      <p className="pa-row-line">
        <strong>{m.account ? <>Account <Id value={m.account} href={hashscanAccount(m.account)} /></> : <>Key <span className="pa-mono">{m.address.slice(0, 10)}…</span></>}</strong>
        {m.verified ? <strong className="pa-proof">Verified now</strong> : revoked ? <strong className="pa-threat">Revoked{revocation ? <> {utc(revocation.at)}</> : null}</strong> : <strong className="pa-money">Not verified now ({m.status})</strong>}
      </p>
      {m.verified ? (
        <p className="pa-small">Admission ends <When iso={m.expiresAt} relativeOnly />. <Out href={m.admissionLink}>Its admission on HashScan</Out></p>
      ) : revoked ? (
        <p className="pa-small">
          Revoked on EnclaveRegistry{revocation ? <> <When iso={revocation.at} relativeOnly />: <Out href={revocation.link}>the revocation on HashScan</Out></> : null}. A revocation is for good: nobody pays this machine any more. <Out href={m.admissionLink}>Its admission on HashScan</Out>
        </p>
      ) : (
        <p className="pa-small">Admission {ended ? "ended" : "ends"} <When iso={m.expiresAt} relativeOnly />. <Out href={m.admissionLink}>Its admission on HashScan</Out></p>
      )}
      {m.verified && m.publicUrl ? (
        <div className="pa-cmd">
          <code>GET {m.publicUrl}/v1/snapshot</code>
          <Copy text={`curl -i ${m.publicUrl}/v1/snapshot`} label="Copy a curl call" />
        </div>
      ) : null}
    </li>
  );
}

function SellerBooks({ books }: { books: Books }) {
  const agents = books.agents.filter((a) => a.role === "data-seller");
  const mine = new Set(agents.map((a) => a.ledgerTopic));
  const lines = books.lines.filter((l) => mine.has(l.ledgerTopic));
  const sales = lines.filter((l) => l.kind === "revenue");
  const ai = lines.filter((l) => l.kind === "usdc-cost");
  const other = lines.filter((l) => l.kind === "hbar-fee" || l.kind === "offchain-cost");
  const changes = lines.filter((l) => l.kind === "service-change");
  const shown = lines.length < books.total ? `the newest ${lines.length} of its ${books.total} lines` : null;
  return (
    <>
      <div className="pa-cols">
        <Panel title="Its price">
          {agents.length === 0 ? <p className="pa-soft">No sale and no price written yet.</p> : agents.map((a) => <PriceNow key={a.ledgerTopic} agent={a} />)}
        </Panel>
        <Panel title="Its books" aside={<Go to="/agents#books">all our sealed agents</Go>}>
          {agents.map((a) => <BooksFigures key={a.ledgerTopic} agent={a} />)}
          <Freshness updatedAt={books.updatedAt} />
        </Panel>
      </div>
      <Panel title="Snapshot sales" aside="who paid, and whether it was our own money">
        {sales.length === 0 ? <p className="pa-soft">No sale yet.</p> : <ul className="pa-rows">{sales.slice(0, 50).map((l) => <LedgerLineItem key={`${l.ledgerTopic}-${l.sequence}`} line={l} />)}</ul>}
      </Panel>
      <div className="pa-cols">
        <Panel title="Its AI purchases" aside="its one-sentence summaries, paid in USDC on Hedera">
          {ai.length === 0 ? <p className="pa-soft">No AI purchase written yet.</p> : <ul className="pa-rows">{ai.slice(0, 50).map((l) => <LedgerLineItem key={`${l.ledgerTopic}-${l.sequence}`} line={l} />)}</ul>}
        </Panel>
        <Panel title="Price history" aside="each new price, stop and resume it wrote">
          {changes.length === 0 ? (
            <p className="pa-soft">It has kept its first price: no change written yet.</p>
          ) : (
            <ul className="pa-rows">
              {changes.map((l) => (
                <li key={`${l.ledgerTopic}-${l.sequence}`} className="pa-row mk-agent">
                  <ChangeText line={l} />
                  <p className="pa-small"><When iso={l.at} /> <Out href={l.messageLink}>line on HCS</Out></p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      <Panel title="Other costs" aside="its network fees, its machine (declared)">
        {other.length === 0 ? <p className="pa-soft">No other cost written yet.</p> : <ul className="pa-rows">{other.slice(0, 50).map((l) => <LedgerLineItem key={`${l.ledgerTopic}-${l.sequence}`} line={l} />)}</ul>}
        {shown ? <p className="pa-small">Shown here: {shown}. The totals above count them all.</p> : null}
      </Panel>
    </>
  );
}

function PriceNow({ agent }: { agent: BookAgent }) {
  const s = agent.service;
  if (!s) return <p className="pa-soft">No sale and no price written yet.</p>;
  return (
    <div className="pa-stack">
      <p><span className="pa-big pa-money">{s.price} USDC</span> <span className="pa-soft">per call</span></p>
      {s.stopped ? (
        <div className="pa-note pa-note-caution">
          <strong>It has stopped selling.</strong>
          Its balance ran under its stop level: it refuses new calls before any payment, and resumes on its own when its balance is back.
        </div>
      ) : null}
      <p className="pa-small">Since <When iso={s.since} relativeOnly />. It raises its price, or stops cleanly, when its balance runs low ({s.changes} {s.changes === 1 ? "change" : "changes"} so far).</p>
    </div>
  );
}

function BooksFigures({ agent: a }: { agent: BookAgent }) {
  return (
    <div className="pa-stack">
      <Facts
        items={[
          ["Sales", <span className="pa-num">{a.sales}</span>],
          ["Revenue", <span className="pa-num">{a.revenue.total} USDC: {a.revenue.external !== null ? `${a.revenue.external} external` : "external not published"}, {a.revenue.fundedByUs} funded by us, {a.revenue.ours} ours</span>],
          ["Paid in USDC on Hedera", <span className="pa-num">{a.costs.usdc} USDC (its AI summaries)</span>],
          ["Network fees", <span className="pa-num">{a.costs.hbar} HBAR</span>],
          ["Paid off chain, declared", <span className="pa-num">{a.costs.offchainUsd} USD (its machine)</span>],
          ["Net, all payers, USDC costs only", <strong className={`pa-num${a.netUsdc.startsWith("-") ? " pa-threat" : ""}`}>{a.netUsdc} USDC</strong>],
          ["Its books", <><Out href={a.ledgerLink}>its topic on HashScan</Out>{!a.machineVerified ? <span className="pa-small pa-money"> machine not verified now</span> : null}</>],
        ]}
      />
      {a.revenue.external === null ? <p className="pa-small">Our list of our own accounts is incomplete: until it is, no external figure is published (a payment from one of them could look external).</p> : null}
    </div>
  );
}
