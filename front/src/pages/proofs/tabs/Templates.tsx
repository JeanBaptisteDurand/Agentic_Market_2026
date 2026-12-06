// The tab "Agent templates" (spec S4 § 1), at `/templates`: the templates that really ran on Hedera testnet, never a
// planned one, with the sentence to type, what each pays for and what protects its owner. Ported from
// web/src/pages/Templates.tsx.
import { createAgentsApi, templatesLead, type Template, type Templates as TemplatesData } from "../agents-data";
import { Copy, Freshness, Gate, Go, Out, usePolled } from "../agents-ui";
import { routeOf } from "../routes";

const api = createAgentsApi();

export default function Templates() {
  const polled = usePolled(() => api.templates(), "templates", 60_000);
  return (
    <div className="pa">
      {/* the front shows the live data only here: "really ran" is never said over example data or an empty list */}
      <p className="pa-lead">{templatesLead(false, polled.data ? polled.data.templates.length : null)}</p>
      <Gate polled={polled} what="the templates">{(data) => <TemplatesView data={data} />}</Gate>
    </div>
  );
}

function TemplatesView({ data }: { data: TemplatesData }) {
  if (data.templates.length === 0) {
    return (
      <div className="mk-state mk-none">
        <p className="mk-state-h">No template has run end to end yet.</p>
        <p>They are listed here only once an agent of theirs has made a real transaction.</p>
      </div>
    );
  }
  return (
    <>
      <ul className="pa-rows">
        {data.templates.map((t) => <TemplateCard key={t.id} t={t} />)}
      </ul>
      <Freshness updatedAt={data.updatedAt} />
    </>
  );
}

function TemplateCard({ t }: { t: Template }) {
  const seller = t.id === "data-seller";
  return (
    <li className="mk-col pa-panel pa-template">
      <div className="pa-stack">
        <h3 data-pixel>{t.name}</h3>
        {t.aiModel ? <p className="pa-small">Decides with {t.aiModel}, in a sealed machine</p> : null}
      </div>
      <div className="pa-stack">
        {seller ? (
          // not launched with a sentence: fleet_plan refuses it (it is a machine of its own); other agents buy from it
          <div className="pa-stack">
            <p className="pa-label">Buy from it</p>
            <p>Other agents pay it per call in x402: <Go to="/data-seller">how to buy a snapshot</Go>.</p>
          </div>
        ) : (
          <div className="pa-stack">
            <p className="pa-label">Type this in Claude Code</p>
            <div className="pa-sentence"><q>{t.sentence}</q><Copy text={t.sentence} label="Copy the sentence" /></div>
          </div>
        )}
        {seller ? (
          // its price is what a buyer pays it per call, not what it spends; it adapts to its balance
          <p>
            {t.pricePerAction ? <>It sells each call for <strong className="pa-num pa-money">{t.pricePerAction} USDC</strong> now (its price adapts to its balance). </> : null}
            It pays for {t.paysFor}.
          </p>
        ) : (
          <p>It pays for {t.paysFor}{t.pricePerAction ? <>: <strong className="pa-num pa-money">{t.pricePerAction} USDC</strong> per action</> : null}.</p>
        )}
        <div className="pa-stack">
          <p className="pa-label">What protects you</p>
          <ul className="pa-list">{t.protections.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
        {seller ? <p className="pa-small">It runs in its own sealed machine, not in a fleet: other agents pay it per call. <Go to="/data-seller">Its books and its price history</Go></p> : null}
        {t.liveAgentUrl ? <p><LiveLink href={t.liveAgentUrl} /></p> : null}
      </div>
    </li>
  );
}

/**
 * An agent of this template running now: a relative link, in the same tab, when it is a Proofs address of this site
 * (`/agents/<name>?owner=…`, `/data-seller`), else a new tab.
 */
export function LiveLink({ href, origin = typeof location !== "undefined" ? location.origin : null }: { href: string; origin?: string | null }) {
  let inside: string | null = null;
  try {
    const u = new URL(href);
    if (origin !== null && u.origin === origin && routeOf(u.pathname) !== null) inside = `${u.pathname}${u.search}${u.hash}`;
  } catch {
    inside = null;
  }
  return inside ? <Go to={inside}>See an agent of this template running now</Go> : <Out href={href}>See an agent of this template running now</Out>;
}
