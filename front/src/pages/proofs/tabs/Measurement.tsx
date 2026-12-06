// Onglet « Measurement » (/measurement) : ce qu'une session de code scriptée envoie hors de la machine, avant et après
// (spec S4 § 1, ARCHITECTURE F8). Le fichier publié par les scripts de mesure (format MeasurementSchema de @am/sdk) ;
// tant qu'il n'existe pas, l'onglet le dit. Porté de web/src/pages/Measurement.tsx, au dessin de Florent.
import { useEffect, useState } from "react";
import type { TabProps } from "../types";
import { readMeasurement, type Measurement as Data, type MeasurementState } from "../read";
import { Ext, Notice, Panel, Reading } from "../kit";
import { REPO_URL } from "@/lib/brand";

/** Le compte rendu complet : le protocole, son changement daté, ce qui s'est passé pendant les courses (docs/measurement.md). */
export const MEASUREMENT_DOC_URL = `${REPO_URL}/blob/main/docs/measurement.md`;

/** Des octets en unités décimales, comme le pont les écrit (`formatBytes` de packages/cli/src/ledger.ts) : B, kB, MB. */
export const kb = (bytes: number): string =>
  bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${(bytes / 1000).toFixed(1)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

/** « a », « a and b », « a, b and c ». */
const listOf = (items: string[]): string => (items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/** Les courses refaites une fois (le champ `retry` des résultats), par sorte : « the 3 before runs of a, b and c ». */
export function redoneRuns(repos: Data["repos"]): string[] {
  const of = (kind: "before" | "after", names: string[]) => (names.length === 1 ? `the ${kind} run of ${names[0]}` : `the ${names.length} ${kind} runs of ${listOf(names)}`);
  const before = repos.filter((r) => r.before.retry).map((r) => r.name);
  const after = repos.filter((r) => r.after.retry).map((r) => r.name);
  return [...(before.length > 0 ? [of("before", before)] : []), ...(after.length > 0 ? [of("after", after)] : [])];
}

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
          What does one coding session send out of your machine? We run the same scripted task with the same coding agent and model on public repositories, through the
          usual provider, then through our bridge, and count every byte.
        </p>
      </div>
      <Panel title="The results" id="pf-measure-results">
        {state === null && <Reading what="the results" />}
        {state?.kind === "absent" && (
          <Notice tone="caution" title="The measurement">
            <p>It counts the bytes one coding session sends out of the machine (file contents, secrets, the prompts) for the same task, through the usual provider and then through our bridge.</p>
            <p>The numbers appear here once the runs are done, with the scripts, the repositories and the task, so that anyone can run them again.</p>
          </Notice>
        )}
        {state?.kind === "failed" && <Notice tone="error" title="The results could not be read."><p>{state.message}</p></Notice>}
        {state?.kind === "ok" && <MeasurementView data={state.data} />}
      </Panel>
      <Panel title="How it is measured" id="pf-measure-how">
        <ol className="pf-bullets pf-numbered">
          <li>
            The protocol is fixed before the runs: the agent and its version (OpenCode 1.18.35), the model (DeepSeek V4.1 Flash, before and after), the provider, the permissions
            (read and write files; no shell, no web, nothing outside the repository), a clean machine. It changed once, on December 6, before the first run: OpenCode and
            RedPill's API instead of Claude Code and the Anthropic API, so that the same agent and the same model run before and after, with no Anthropic key needed.
          </li>
          <li>Before: a logging relay in front of the model provider (RedPill's API) records what leaves, for the same task on each repository, plus one repository we made with a fake .env file. The relay never keeps the headers, where the API key travels.</li>
          <li>We scan what left in the before runs for secrets.</li>
          <li>
            After: the same agent, task and model through our bridge, which counts the bytes it seals to the gateway verified on Hedera, and the bytes it sends in clear to machines
            that Hedera has not verified: none, by design, since no code path of the bridge sends content in clear. They are still two separate conversations (the model chooses
            what to read each time): compare what leaves in clear, not the byte totals.
          </li>
        </ol>
        <p className="pf-soft">One session per repository, before and after, on code anyone can check: the point is the byte count, not a sample.</p>
      </Panel>
    </div>
  );
}

export function MeasurementView({ data }: { data: Data }) {
  const redone = redoneRuns(data.repos);
  return (
    <>
      <p className="pf-soft">Published {data.publishedAt}. Task: {data.task} Agent: {data.agent}. Model: {data.model}.</p>
      <div className="pf-table-wrap" tabIndex={0} role="region" aria-label="Bytes sent, before and after">
        <table className="pf-table">
          <thead>
            <tr>
              <th scope="col">Repository</th>
              <th scope="col">Before: sent to the provider</th>
              <th scope="col">Files sent</th>
              <th scope="col">Before: secrets found</th>
              <th scope="col">After: in clear to unverified machines</th>
              <th scope="col">After: sealed to the verified gateway</th>
            </tr>
          </thead>
          <tbody>
            {data.repos.map((r) => (
              <tr key={r.name}>
                <th scope="row">
                  {r.url ? <Ext href={r.url}>{r.name}</Ext> : r.name}
                  {(r.before.retry || r.after.retry) && (
                    <> <span className="pf-chip pf-chip-soft">{r.before.retry && r.after.retry ? "both runs redone" : r.before.retry ? "before run redone" : "after run redone"}</span></>
                  )}
                </th>
                <td className="pf-num">{kb(r.before.bytesToProvider)}</td>
                <td className="pf-num">{r.before.filesSent}</td>
                <td className={`pf-num${r.before.secretsFound > 0 ? " pf-threat" : ""}`}>{r.before.secretsFound}</td>
                <td className={`pf-num pf-strong${r.after.bytesInClearToUnverified === 0 ? " pf-proof" : " pf-threat"}`}>{kb(r.after.bytesInClearToUnverified)}</td>
                <td className="pf-num">{kb(r.after.bytesSealed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3 className="pf-h3">Read it right</h3>
      <ul className="pf-bullets">
        <li>
          The in-clear column is zero by design: no code path of our bridge sends the session's content in clear (only requests without content go in clear, such as reading a
          machine's attestation or buying credit). What the after runs measured is that every byte the agent sent was counted as sealed to the gateway verified on Hedera (the
          last column).
        </li>
        <li>
          In the after run of the repository we made, the agent opened its fake .env: all six fake keys went sealed to the verified gateway, 0 B in clear. In the before run it
          did not open it, hence the 0 under "Before: secrets found". That repository's README says its .env holds fake keys, which may steer the agent.
        </li>
        {redone.length > 0 && (
          <li>
            Redone once: {listOf(redone)}. We stopped their first attempts ourselves, before their 10-minute limit, believing they had hung: OpenCode was in fact installing its
            own plugin package in a fresh config folder, which takes about 6 minutes for one session alone, 8 or more with three at once. The stop was ours, not the agent's, so the
            redone runs are the ones shown. The first attempts are kept, and as far as they went they too sent the repository's content in clear.
          </li>
        )}
      </ul>
      {data.limits.length > 0 && (
        <>
          <h3 className="pf-h3">Limits</h3>
          <ul className="pf-bullets">{data.limits.map((l) => <li key={l}>{l}</li>)}</ul>
        </>
      )}
      <p className="pf-line"><Ext href={MEASUREMENT_DOC_URL}>The full account: the protocol, its change, what happened during the runs</Ext></p>
      {data.scriptsUrl && <p className="pf-line"><Ext href={data.scriptsUrl}>The scripts, to run it again</Ext></p>}
    </>
  );
}
