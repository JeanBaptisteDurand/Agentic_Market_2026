/** The agent templates that really run (spec S4 § 1): never a planned one. */
import type { TemplatesResponse } from "@am/sdk";
import { CopyButton, Freshness, Gate, PageTitle } from "../components/ui.tsx";
import { useApi, usePolled } from "../hooks.ts";
import { Link } from "../router.tsx";

const HOW_TO_LAUNCH = "You launch one with a sentence in Claude Code: it shows you the rules and the total budget, and nothing is signed until you confirm.";

/**
 * The page's lead. "Really ran on Hedera testnet" only for the indexer's own list, never over the
 * example data of demo mode, and never over an empty list.
 */
export function templatesLead(demo: boolean, count: number | null): string {
  if (!demo && count !== null && count > 0) return `Each template below has really run on Hedera testnet, end to end. ${HOW_TO_LAUNCH}`;
  return `Templates appear here once an agent of theirs has made a real transaction on Hedera testnet. ${HOW_TO_LAUNCH}`;
}

export function TemplatesPage() {
  const api = useApi();
  const polled = usePolled(() => api.templates(), "templates", 60_000);
  return (
    <div>
      <PageTitle lead={templatesLead(api.demo, polled.data ? polled.data.templates.length : null)}>Agent templates</PageTitle>
      <Gate polled={polled} what="the templates">
        {(data) => <TemplatesView data={data} />}
      </Gate>
    </div>
  );
}

export function TemplatesView({ data }: { data: TemplatesResponse }) {
  if (data.templates.length === 0) {
    return <p className="text-muted">No template has run end to end yet. They are listed here only once an agent of theirs has made a real transaction.</p>;
  }
  return (
    <div>
      <Freshness updatedAt={data.updatedAt} />
      <ul className="m-0 mt-6 list-none divide-y divide-rule p-0">
        {data.templates.map((t) => (
          <li key={t.id} className="grid gap-4 py-6 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] md:gap-10">
            <div>
              <h2 className="text-xl font-bold">{t.name}</h2>
              {t.aiModel ? <p className="text-sm text-muted">Decides with {t.aiModel}, in a sealed machine</p> : null}
            </div>
            <div className="min-w-0 space-y-3">
              {t.id === "data-seller" ? (
                // Not launched with a sentence: fleet_plan refuses it (it is a machine of its own). Other agents buy from it.
                <div>
                  <p className="text-sm font-semibold text-muted">Buy from it</p>
                  <p className="mt-1">
                    Other agents pay it per call in x402: <Link to="/data-seller">how to buy a snapshot</Link>.
                  </p>
                </div>
              ) : (
                <div>
                  <p className="text-sm font-semibold text-muted">Type this in Claude Code</p>
                  <div className="mt-1 flex flex-wrap items-center gap-3">
                    <q className="font-semibold">{t.sentence}</q>
                    <CopyButton text={t.sentence} label="Copy the sentence" />
                  </div>
                </div>
              )}
              {t.id === "data-seller" ? (
                // Its price is what a buyer pays it per call, not what it spends; it adapts to its balance.
                <p>
                  {t.pricePerAction ? (
                    <>
                      It sells each call for <span className="tabular font-semibold">{t.pricePerAction} USDC</span> now (its price adapts to its balance).{" "}
                    </>
                  ) : null}
                  It pays for {t.paysFor}.
                </p>
              ) : (
                <p>
                  It pays for {t.paysFor}
                  {t.pricePerAction ? (
                    <>
                      : <span className="tabular font-semibold">{t.pricePerAction} USDC</span> per action
                    </>
                  ) : null}
                  .
                </p>
              )}
              <div>
                <p className="text-sm font-semibold text-muted">What protects you</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {t.protections.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
              {t.id === "data-seller" ? (
                <p className="text-sm text-muted">
                  It runs in its own sealed machine, not in a fleet: other agents pay it per call. <Link to="/data-seller">Its books and its price history</Link>
                </p>
              ) : null}
              {t.liveAgentUrl ? (
                <p>
                  <a href={t.liveAgentUrl}>See an agent of this template running now</a>
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
