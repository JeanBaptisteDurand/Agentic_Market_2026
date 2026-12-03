/**
 * The measurement (spec S4 § 1, ARCHITECTURE F8): what one scripted coding session sends out
 * before and after. The results are a static file published by the measurement scripts
 * (`VITE_MEASUREMENT_URL`, format below, proposed); until it exists the page says so.
 */
import { useEffect, useState } from "react";
import { z } from "zod";
import { ExternalLink, Notice, PageTitle, Section } from "../components/ui.tsx";
import { SITE } from "../config.ts";

export const MeasurementSchema = z.object({
  version: z.literal(1),
  publishedAt: z.string(),
  task: z.string().max(400),
  agent: z.string().max(80),
  model: z.string().max(80),
  repos: z
    .array(
      z.object({
        name: z.string().max(80),
        url: z.string().url().nullable(),
        commit: z.string().max(64).nullable(),
        before: z.object({ bytesToProvider: z.number().int().min(0), filesSent: z.number().int().min(0), secretsFound: z.number().int().min(0) }),
        after: z.object({ bytesInClearToUnverified: z.number().int().min(0), bytesSealed: z.number().int().min(0) }),
      }),
    )
    .max(20),
  limits: z.array(z.string().max(300)).max(20),
  scriptsUrl: z.string().url().nullable(),
});
export type Measurement = z.infer<typeof MeasurementSchema>;

type State = { kind: "loading" } | { kind: "absent" } | { kind: "ok"; data: Measurement } | { kind: "failed"; message: string };

const kb = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);

export function MeasurementPage() {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const response = await fetch(SITE.measurementUrl, { headers: { accept: "application/json" } });
        if (!alive) return;
        if (response.status === 404) return setState({ kind: "absent" });
        if (!response.ok) return setState({ kind: "failed", message: `The results answered HTTP ${response.status}.` });
        const text = await response.text();
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          // A static host may answer an unknown path with the site's own page.
          return setState({ kind: "absent" });
        }
        const parsed = MeasurementSchema.safeParse(json);
        setState(parsed.success ? { kind: "ok", data: parsed.data } : { kind: "failed", message: "The results are not in the expected format." });
      } catch {
        if (alive) setState({ kind: "failed", message: "The results cannot be read right now." });
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div>
      <PageTitle lead="What does one coding session send out of your machine? We run the same scripted task on public repositories, through the usual provider, then through our bridge, and count every byte.">
        The measurement
      </PageTitle>
      {state.kind === "loading" ? <p className="text-muted">Reading the results…</p> : null}
      {state.kind === "absent" ? (
        <Notice tone="caution">
          <p className="font-semibold">Not published yet</p>
          <p className="mt-1">The numbers appear here once the runs are done, with the scripts, the repositories and the task, so that anyone can run them again.</p>
        </Notice>
      ) : null}
      {state.kind === "failed" ? <Notice tone="refused">{state.message}</Notice> : null}
      {state.kind === "ok" ? <MeasurementView data={state.data} /> : null}

      <Section title="How it is measured">
        <ol className="max-w-[72ch] list-decimal space-y-2 pl-6">
          <li>The protocol is fixed before the runs: the agent and its version, the model, the provider, the permissions, a clean machine.</li>
          <li>Before: a logging relay in front of the usual provider records what leaves, for the same task on each repository, plus one repository we made with a fake .env file. The relay never keeps the headers, where the API key travels.</li>
          <li>We scan what left for secrets.</li>
          <li>After: the same task through our bridge, which counts the bytes sent in clear to machines that Hedera has not verified.</li>
        </ol>
        <p className="mt-4 max-w-[72ch] text-muted">A handful of repositories is not a statistic, and we say so: it shows what one session sends, on code anyone can check.</p>
      </Section>
    </div>
  );
}

function MeasurementView({ data }: { data: Measurement }) {
  return (
    <div>
      <p className="text-muted">
        Published {data.publishedAt}. Task: {data.task} Agent: {data.agent}. Model: {data.model}.
      </p>
      <div className="mt-6 overflow-x-auto">
        <table className="tabular w-full min-w-[40rem] border-collapse text-left">
          <thead>
            <tr className="border-b border-rule text-sm text-muted">
              <th className="py-2 pr-4 font-semibold">Repository</th>
              <th className="py-2 pr-4 font-semibold">Before: sent to the provider</th>
              <th className="py-2 pr-4 font-semibold">Files sent</th>
              <th className="py-2 pr-4 font-semibold">Secrets found</th>
              <th className="py-2 pr-4 font-semibold">After: in clear to unverified machines</th>
            </tr>
          </thead>
          <tbody>
            {data.repos.map((r) => (
              <tr key={r.name} className="border-b border-rule">
                <td className="py-2 pr-4">{r.url ? <ExternalLink href={r.url}>{r.name}</ExternalLink> : r.name}</td>
                <td className="py-2 pr-4">{kb(r.before.bytesToProvider)}</td>
                <td className="py-2 pr-4">{r.before.filesSent}</td>
                <td className="py-2 pr-4">{r.before.secretsFound}</td>
                <td className="py-2 pr-4 font-semibold">{kb(r.after.bytesInClearToUnverified)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.limits.length > 0 ? (
        <>
          <h3 className="mt-6 font-bold">Limits</h3>
          <ul className="list-disc pl-5">
            {data.limits.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </>
      ) : null}
      {data.scriptsUrl ? (
        <p className="mt-4">
          <ExternalLink href={data.scriptsUrl}>The scripts, to run it again</ExternalLink>
        </p>
      ) : null}
    </div>
  );
}
