// The books of our sealed agents (spec S4 § 1, Hedera's "Most Profitable Agent": revenue from others only), shared by
// the tabs "Online agents" and "Data seller": the revenue split (external, funded by us, ours: I12), the table of each
// agent's books and its lines. Everything a machine wrote is shown as text.
import { useId } from "react";
import { CHANGE_EVENT, CLASS_WORDS, KIND_WORDS, changeGloss, hashscanAccount, uncounted, type BookLine, type Books, type Revenue } from "./agents-data";
import { Freshness, Go, Id, Out, Tag, When } from "./agents-ui";
import type { SkillImage } from "./read";

export function RevenueView({ revenue: r }: { revenue: Revenue }) {
  const complete = r.classification.complete;
  const confirmed = r.classification.confirmed;
  // the external figure: everything once our own accounts are all listed; until then, only the buyers the team confirmed
  const shown = r.totals.external !== null && (complete || confirmed > 0);
  return (
    <div className="pa-stack">
      {!complete && confirmed > 0 ? (
        <div className="pa-note">
          <strong>The external figure counts only the outside buyers the team confirmed ({confirmed}).</strong>
          Our list of our own accounts is incomplete ({r.classification.missing.join(", ")}): every other payment stays out of it until the list is complete, so the figure can only be too low, never too high.
        </div>
      ) : !complete ? (
        <div className="pa-note pa-note-caution">
          <strong>External revenue is confirmed buyer by buyer; it counts once confirmed.</strong>
          Our list of our own accounts is incomplete ({r.classification.missing.join(", ")}): until it is, a payment from one of them could look external. We would rather show nothing than a figure that flatters us.
        </div>
      ) : null}
      <dl className="pa-figures">
        <div>
          <dt>External revenue</dt>
          <dd className="pa-big pa-money">{shown ? `${r.totals.external} USDC` : "Not published"}</dd>
          <dd className="pa-small">{complete ? "paid by others, with their own USDC" : "paid by buyers the team confirmed as outside, with their own USDC"}</dd>
        </div>
        <div>
          <dt>Funded by us</dt>
          <dd className="pa-big">{r.totals.fundedByUs} USDC</dd>
          <dd className="pa-small">our faucet's credit, up to what it gave, and the demo button</dd>
        </div>
        <div>
          <dt>Ours</dt>
          <dd className="pa-big">{r.totals.ours} USDC</dd>
          <dd className="pa-small">the team's 5 accounts, our machines and our agents: never counted as revenue</dd>
        </div>
      </dl>
      <p className="pa-small">
        The faucet's grants are public on Hedera ({r.classification.faucetServed} addresses served), so anyone can redo this split. HBAR given for fees changes nothing: fees are not revenue.
      </p>
    </div>
  );
}

export function LedgerTable({ books, versions }: { books: Books; versions?: Map<string, SkillImage> }) {
  const captionId = useId();
  return (
    <div className="pa-stack">
      {/* above the scrolling box, not a <caption>: on a phone the caption scrolled with the table and was cut */}
      <p className="pa-small pa-soft" id={captionId}>Each sealed agent writes every revenue and every cost on its own HCS topic. Costs paid off chain are declared there too, and marked so.</p>
      <div className="pa-table-wrap">
        <table className="pa-table" aria-describedby={captionId}>
          <thead>
            <tr>
              <th scope="col">Agent</th>
              <th scope="col">External</th>
              <th scope="col">Funded by us</th>
              <th scope="col">Ours</th>
              <th scope="col">USDC costs</th>
              <th scope="col">HBAR fees</th>
              <th scope="col">Off chain, declared</th>
              <th scope="col">Net USDC (all payers, USDC costs only)</th>
            </tr>
          </thead>
          <tbody>
            {books.agents.map((a) => (
              <tr key={a.ledgerTopic}>
                <td>
                  {a.role === "data-seller" ? <Go to="/data-seller">{a.name}</Go> : <strong>{a.name}</strong>}
                  {a.address && versions?.get(a.address) ? <> <span className="pa-num">{versions.get(a.address)!.version}</span></> : null}{" "}
                  <Out href={a.ledgerLink} className="pa-small">books</Out>
                  {a.account ? <span className="pa-small pa-soft pa-block">account <span className="pa-mono">{a.account}</span></span> : null}
                  {!a.machineVerified ? <span className="pa-small pa-money pa-block">machine not verified now</span> : null}
                </td>
                <td>{a.revenue.external ?? <span className="pa-soft">not published</span>}</td>
                <td>{a.revenue.fundedByUs}</td>
                <td>{a.revenue.ours}</td>
                <td>{a.costs.usdc}</td>
                <td>{a.costs.hbar}</td>
                <td>{a.costs.offchainUsd} USD</td>
                <td className={a.netUsdc.startsWith("-") ? "pa-threat" : undefined}><strong>{a.netUsdc}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {books.agents.length === 0 ? <p className="pa-soft">No sealed agent has written its books yet.</p> : null}
      <h3 className="pa-label">Newest lines</h3>
      {books.lines.length === 0 ? (
        <p className="pa-soft">No line yet.</p>
      ) : (
        <ul className="pa-rows">
          {books.lines.map((l) => <LedgerLineItem key={`${l.ledgerTopic}-${l.sequence}`} line={l} />)}
        </ul>
      )}
      <Freshness updatedAt={books.updatedAt} />
    </div>
  );
}

/** What a service-change line changed: "Price raised: 0.02 → 0.025 USDC on /v1/snapshot, reason …". Every value is text. */
export function ChangeText({ line }: { line: BookLine }) {
  const c = line.change;
  if (!c) return <span>{KIND_WORDS[line.kind]}</span>;
  const gloss = changeGloss(c.reason);
  return (
    <span>
      <strong>{CHANGE_EVENT[c.event]}</strong>
      <span className="pa-num">{c.previousAmount !== line.amount ? `: ${c.previousAmount} → ${line.amount} ${line.asset}` : ` at ${line.amount} ${line.asset}`}</span>
      <span className="pa-soft">
        {" "}on <span className="pa-mono">{c.service}</span>, reason <span className="pa-mono">{c.reason}</span>
        {gloss ? ` (${gloss})` : ""}. No money moved.
      </span>
    </span>
  );
}

/** One line of a sealed agent's books; a revenue line the audit refused or has not read yet is never shown as money counted. */
export function LedgerLineItem({ line: l }: { line: BookLine }) {
  const note = uncounted(l);
  return (
    <li className="pa-row mk-agent">
      <div className="pa-row-line">
        {l.kind === "service-change" ? (
          <ChangeText line={l} />
        ) : (
          <>
            <strong className={`pa-num${note ? " pa-strike" : l.kind === "revenue" ? " pa-money" : ""}`}>{l.kind === "revenue" ? "+" : "−"}{l.amount} {l.asset}</strong>
            <span>{KIND_WORDS[l.kind]}</span>
          </>
        )}
        {note ? <Tag tone={note.tone}>{note.text}</Tag> : null}
        {l.payerClass ? <Tag tone={CLASS_WORDS[l.payerClass].tone}>{CLASS_WORDS[l.payerClass].label}</Tag> : null}
        {l.counterparty ? <Id value={l.counterparty} href={hashscanAccount(l.counterparty)} /> : null}
        {l.vendor ? <span className="pa-soft">to {l.vendor}, declared</span> : null}
      </div>
      <div className="pa-row-line pa-small">
        <When iso={l.at} relativeOnly />
        {l.link ? <Out href={l.link}>payment</Out> : null}
        <Out href={l.messageLink}>line on HCS</Out>
      </div>
      {l.kept ? <p className="pa-small">{l.kept.text}</p> : null}
    </li>
  );
}
