// Onglet « Measurement » (/measurement) : ce qu'une session de code scriptée envoie hors de la machine, avant et après
// (spec S4 § 1, ARCHITECTURE F8). Le fichier publié par les scripts de mesure (format MeasurementSchema de @am/sdk) ;
// tant qu'il n'existe pas, l'onglet le dit. Porté de web/src/pages/Measurement.tsx, au dessin de Florent.
import { useEffect, useState } from "react";
import type { TabProps } from "../types";
import { readMeasurement, type Measurement as Data, type MeasurementState } from "../read";
import { Ext, Notice, Panel, Reading } from "../kit";

export const kb = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);

export default function Measurement(_props: TabProps) {
  const [state, setState] = useState<MeasurementState | null>(null);
  useEffect(() => {
    let alive = true;
    void readMeasurement().then((s) => { if (alive) setState(s); });
    return () => { alive = false; };
  }, []);
  return (
    <div className="pf-stack">
      <div className="pf-figure" data-front-free>
        <p className="pf-big">What leaves your machine</p>
        <p className="pf-lead">
          What does one coding session send out of your machine? We run the same scripted task on public repositories, through the usual provider, then through our bridge,
          and count every byte.
        </p>
      </div>
      <Panel title="The results" id="pf-measure-results">
        {state === null && <Reading what="the results" />}
        {state?.kind === "absent" && (
          <Notice tone="caution" title="Not published yet">
            <p>It has not run yet. It will count the bytes one coding session sends out of the machine (file contents, secrets, the prompts) for the same task, through the usual provider and then through our bridge.</p>
            <p>The numbers appear here once the runs are done, with the scripts, the repositories and the task, so that anyone can run them again.</p>
          </Notice>
        )}
        {state?.kind === "failed" && <Notice tone="error" title="The results could not be read."><p>{state.message}</p></Notice>}
        {state?.kind === "ok" && <MeasurementView data={state.data} />}
      </Panel>
      <Panel title="How it is measured" id="pf-measure-how">
        <ol className="pf-bullets pf-numbered">
          <li>The protocol is fixed before the runs: the agent and its version, the model, the provider, the permissions, a clean machine.</li>
          <li>Before: a logging relay in front of the usual provider records what leaves, for the same task on each repository, plus one repository we made with a fake .env file. The relay never keeps the headers, where the API key travels.</li>
          <li>We scan what left for secrets.</li>
          <li>
            After: the same task through our bridge, which counts the bytes sent in clear to machines that Hedera has not verified. It runs with the gateway's model (DeepSeek V4.1 Flash),
            not the usual provider's, so the two runs are not the same conversation: compare what leaves in clear, not the byte totals.
          </li>
        </ol>
        <p className="pf-soft">A handful of repositories is not a statistic. It shows what one session sends, on code anyone can check.</p>
      </Panel>
    </div>
  );
}

export function MeasurementView({ data }: { data: Data }) {
  return (
    <>
      <p className="pf-soft">Published {data.publishedAt}. Task: {data.task} Agent: {data.agent}. Model: {data.model}.</p>
      <div className="pf-table-wrap" tabIndex={0} role="region" aria-label="Bytes sent, before and after">
        <table className="pf-table">
          <thead>
            <tr><th scope="col">Repository</th><th scope="col">Before: sent to the provider</th><th scope="col">Files sent</th><th scope="col">Secrets found</th><th scope="col">After: in clear to unverified machines</th></tr>
          </thead>
          <tbody>
            {data.repos.map((r) => (
              <tr key={r.name}>
                <th scope="row">{r.url ? <Ext href={r.url}>{r.name}</Ext> : r.name}</th>
                <td className="pf-num">{kb(r.before.bytesToProvider)}</td>
                <td className="pf-num">{r.before.filesSent}</td>
                <td className={`pf-num${r.before.secretsFound > 0 ? " pf-threat" : ""}`}>{r.before.secretsFound}</td>
                <td className={`pf-num pf-strong${r.after.bytesInClearToUnverified === 0 ? " pf-proof" : " pf-threat"}`}>{kb(r.after.bytesInClearToUnverified)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.limits.length > 0 && (
        <>
          <h3 className="pf-h3">Limits</h3>
          <ul className="pf-bullets">{data.limits.map((l) => <li key={l}>{l}</li>)}</ul>
        </>
      )}
      {data.scriptsUrl && <p className="pf-line"><Ext href={data.scriptsUrl}>The scripts, to run it again</Ext></p>}
    </>
  );
}
