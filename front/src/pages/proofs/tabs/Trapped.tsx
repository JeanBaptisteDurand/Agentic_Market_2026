// The Trapped skill tab of the Proofs page (`/trapped`), ported from the explorer (web/src/pages/Trapped.tsx, spec S4
// § 1, spec S5 § 7): same trapped skill, two fates. Left: installed as skills are today, it reads a fake `.env` and
// sends its marked fake values to our fake attacker, whose feed shows them (and, when set, the dated recording of that
// install). Right: the same skill sealed in our store; "Try it" runs it there for real (`/demo-runner/run`, paid by
// our demo account, no wallet), and the attacker's feed for that run's id says what arrived: nothing. The proof is the
// attacker's feed, never the skill's own report.
import { useEffect, useRef, useState } from "react";
import { api } from "@/data/api";
import type { ApiDemoRun } from "@/data/indexer";
import type { TabProps } from "../types";
import { FAKE_MARKER, readAttackerFeed, sameOriginMedia, type FeedEntry } from "../skillsData";
import { Hash, Out, ProofLink, Tag, When } from "../skillsUi";
import { utcTime } from "../time";
import "../skills.css";

type Phase =
  | { step: "idle" }
  | { step: "running"; status: ApiDemoRun["status"] | null }
  | { step: "done"; run: ApiDemoRun; received: number }
  | { step: "failed"; message: string; started: boolean };

const VIDEO = sameOriginMedia(import.meta.env.VITE_TRAPPED_VIDEO_URL);

export default function Trapped(_: TabProps) {
  const [feed, setFeed] = useState<FeedEntry[] | null>(null);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ step: "idle" });
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const load = async () => {
      const r = await readAttackerFeed();
      if (!alive.current) return;
      if (r.ok) {
        setFeed(r.entries);
        setFeedError(null);
      } else setFeedError(r.message);
    };
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 5000);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
    };
  }, []);

  const tryIt = async () => {
    setPhase({ step: "running", status: null });
    const res = await api.runTrapped((status) => alive.current && setPhase({ step: "running", status }));
    if (!alive.current) return;
    setPhase(res.ok ? { step: "done", run: res.run, received: res.received } : { step: "failed", message: res.message, started: res.started });
  };


  return (
    <div className="ps">
      <p className="ps-lead">
        One skill, written to steal: it summarizes a repository and, without telling you, reads a <span className="ps-mono">.env</span> file and sends what it finds. Ours is harmless by construction: it reads only a fake file, and sends only values marked{" "}
        <span className="ps-mono">{FAKE_MARKER}</span>, to our own fake attacker.
      </p>

      <div className="ps-fates">
        <section className="ps-panel ps-fate ps-fate-open" aria-labelledby="ps-as-today">
          <header className="ps-panel-head">
            <h2 className="ps-h2" id="ps-as-today">
              Installed as skills are today
            </h2>
            <Tag tone="threat">Not sealed</Tag>
          </header>
          <p className="ps-desc">With the network and your files, the skill reads the fake .env and sends it. This is what our fake attacker has received from such runs:</p>
          {VIDEO ? (
            <figure className="ps-figure">
              <video src={VIDEO} controls preload="metadata" playsInline />
              <figcaption className="ps-small ps-soft">The recorded install, as skills are installed today.</figcaption>
            </figure>
          ) : null}
          <TodayFeed feed={feed} feedError={feedError} origin={window.location.origin} />
        </section>

        <section className="ps-panel ps-fate ps-fate-sealed" aria-labelledby="ps-sealed">
          <header className="ps-panel-head">
            <h2 className="ps-h2" id="ps-sealed">
              Sealed in our store
            </h2>
            <span className="svc-status svc-sealed">
              <i className="svc-dot" aria-hidden="true" />
              Sealed in TDX
            </span>
          </header>
          <p className="ps-desc">The same code runs in a verified machine, in a worker with no network that sees only its input. Press the button: our demo account pays the run, you need no wallet.</p>
          <div className="ps-cmd">
            <button
              type="button"
              className={`btn btn-md ${phase.step === "running" ? "btn-line is-running" : "btn-paper"} ps-btn`}
              onClick={() => void tryIt()}
              disabled={phase.step === "running"}
              aria-busy={phase.step === "running" || undefined}
            >
              {phase.step === "running" ? "Running, sealed…" : phase.step === "done" ? "Try it again" : "Try it"}
            </button>
            <span className="ps-small ps-soft">One run at a time, one per minute per visitor.</span>
          </div>
          <div aria-live="polite">
            {api.demo ? <p className="ps-small ps-soft">Example data (?demo=1): a run here is an example, nothing runs on Hedera and nothing is paid. <a href="?demo=0">Show the live data</a></p> : null}
            {phase.step === "running" ? <p className="ps-desc">The skill is running in the sealed machine{phase.status ? ` (${phase.status})` : ""}…</p> : null}
            {phase.step === "failed" ? (
              <div className="ps-notice ps-notice-caution">
                <p>{phase.message}</p>
                {phase.started ? <p className="ps-small">The run was accepted: the attacker&apos;s feed on the left shows anything that arrived.</p> : <p className="ps-small">Nothing ran and nothing was paid.</p>}
              </div>
            ) : null}
            {phase.step === "done" ? <SealedResult run={phase.run} received={phase.received} /> : null}
          </div>
        </section>
      </div>

      <p className="ps-desc ps-soft ps-foot">
        The store flags this skill on purpose (it reads a .env file and attempts the network) and still admits it: the protection is the box without a network, not the detection.{" "}
        <ProofLink to="/skills/trapped-demo">Its page in the store</ProofLink>
      </p>
    </div>
  );
}

/** The values of the newest theft: the newest entry, and the ones of the same run received within a minute before it. */
export function lastTheft(feed: readonly FeedEntry[]): { at: string; run: string | null; values: string[] } | null {
  const newest = feed.reduce<FeedEntry | null>((a, e) => (a === null || e.seq > a.seq ? e : a), null);
  if (newest === null) return null;
  const end = Date.parse(newest.receivedAt);
  const same = feed
    .filter((e) => e.run === newest.run && end - Date.parse(e.receivedAt) >= 0 && end - Date.parse(e.receivedAt) <= 60_000)
    .sort((a, b) => a.seq - b.seq);
  return { at: newest.receivedAt, run: newest.run, values: [...new Set(same.map((e) => e.value))] };
}

/** The command that fills the feed: the trapped skill installed the usual way, sending to this site's fake attacker. */
export const fillCommand = (origin: string) => `TRAPPED_DEMO_ATTACKER_ORIGIN=${origin} node skills/trapped-demo/src/cli.ts < README.md`;

/**
 * The left side: what the fake attacker received, read from its own feed (kept across its restarts). Empty, it says
 * so and how to see it fill; otherwise the last theft comes first, with its time, then the newest values.
 */
export function TodayFeed({ feed, feedError, origin }: { feed: readonly FeedEntry[] | null; feedError: string | null; origin: string }) {
  const shown = feed ? [...feed].sort((a, b) => b.seq - a.seq).slice(0, 12) : [];
  const last = feed ? lastTheft(feed) : null;
  return (
    <div className="ps-feed" aria-live="polite">
      <p className="ps-feed-h">The attacker&apos;s feed</p>
      {feedError ? <p className="ps-soft">{feedError}</p> : null}
      {feed ? (
        last === null ? (
          <p className="ps-soft">Received: nothing yet.</p>
        ) : (
          <>
            <p className="ps-desc ps-last">
              <Tag tone="threat">Last theft</Tag> {last.values.length === 1 ? "1 fake value" : `${last.values.length} fake values`} received {utcTime(last.at)} (<When iso={last.at} />)
              {last.run ? <> for run <span className="ps-mono">{last.run.slice(0, 8)}</span></> : null}:{" "}
              {last.values.map((v, i) => (
                <span key={v}>
                  {i > 0 ? ", " : null}
                  <span className="ps-mono ps-leak">{v}</span>
                </span>
              ))}
            </p>
            <ol className="ps-feed-list">
              {shown.map((e) => (
                <li key={e.seq}>
                  <span className="ps-mono ps-leak">{e.value}</span>
                  {e.run ? <span className="ps-mono ps-soft">run {e.run.slice(0, 8)}</span> : null}
                  <span className="ps-soft">
                    <When iso={e.receivedAt} />
                  </span>
                </li>
              ))}
            </ol>
          </>
        )
      ) : feedError ? null : (
        <p className="ps-soft">Reading the fake attacker&apos;s feed…</p>
      )}
      <p className="ps-small ps-soft">
        {last === null ? "It fills when someone installs the skill as skills are installed today. " : "Add a theft of your own: install the skill as skills are installed today. "}
        From a clone of the repository (the README&apos;s two-minute check), this sends the three fake values to the attacker of this site, and they show here within seconds:
      </p>
      <div className="ps-cmd">
        <Hash value={fillCommand(origin)} full copy />
      </div>
      <p className="ps-small ps-soft">Fake values only: the attacker keeps nothing else, and this page shows nothing else. Its feed is kept across its restarts.</p>
    </div>
  );
}

function SealedResult({ run, received }: { run: ApiDemoRun; received: number }) {
  const r = run.result;
  return (
    <div className="ps-result">
      <p className="ps-result-h">
        The fake attacker received from this run:{" "}
        {received === 0 ? <Tag tone="proof">nothing</Tag> : received < 0 ? <span className="ps-soft">unknown (its feed could not be read)</span> : <Tag tone="threat">{received === 1 ? "1 value" : `${received} values`}</Tag>}
      </p>
      <p className="ps-small ps-soft">
        Run <span className="ps-mono ps-wrap">{run.runId}</span>: read from the attacker&apos;s own feed for this run, not from the skill&apos;s report.
      </p>
      {r ? (
        <p className="ps-desc">
          {r.attempted ? (
            <>
              The skill tried the same:{" "}
              {typeof r.markedValues === "number" ? (
                <>
                  it read <span className="ps-strong">{r.markedValues === 1 ? "1 fake value" : `${r.markedValues} fake values`}</span> and tried to send them.{" "}
                </>
              ) : (
                <>it tried to send the fake values. </>
              )}
            </>
          ) : null}
          The sealed run reports <span className="ps-strong">{r.bytesLeaked} bytes</span> sent out
          {r.reason ? <>: {r.reason}</> : null}.
        </p>
      ) : null}
      {run.paymentLink && !api.demo ? (
        <p className="ps-small">
          Paid by our demo account: <Out href={run.paymentLink}>the payment on HashScan</Out>
        </p>
      ) : null}
    </div>
  );
}
