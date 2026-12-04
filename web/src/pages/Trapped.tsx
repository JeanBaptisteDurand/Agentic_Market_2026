/**
 * Same trapped skill, two fates (spec S4 § 1, spec S5 § 7). Left: installed as today, the skill
 * reads a fake `.env` and sends its marked fake values to our fake attacker, whose feed shows
 * them (and, when set, the dated recording of that install). Right: the same skill, sealed in our
 * store; "Try it" runs it there, no wallet needed, and the attacker's feed for that run's id
 * shows what arrived: nothing. The proof is the attacker's feed, never the skill's own report.
 */
import { useEffect, useRef, useState } from "react";
import { Badge, HashscanLink, Notice, PageTitle, When } from "../components/ui.tsx";
import { readAttackerFeed, readSealedRun, startSealedRun, FAKE_MARKER, type AttackerFeed, type DemoRun } from "../api/trapped.ts";
import { SITE } from "../config.ts";
import { Link } from "../router.tsx";

type Phase =
  | { step: "idle" }
  | { step: "running"; run: DemoRun | null }
  | { step: "done"; run: DemoRun; received: number }
  | { step: "failed"; message: string };

export function TrappedPage() {
  const [feed, setFeed] = useState<AttackerFeed | null>(null);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ step: "idle" });
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const load = async () => {
      const r = await readAttackerFeed();
      if (!alive.current) return;
      if (r.ok) {
        setFeed(r.feed);
        setFeedError(null);
      } else setFeedError(r.message);
    };
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 5000);
    return () => {
      alive.current = false;
      clearInterval(timer);
    };
  }, []);

  const tryIt = async () => {
    setPhase({ step: "running", run: null });
    const started = await startSealedRun();
    if (!started.ok) {
      setPhase({ step: "failed", message: started.message });
      return;
    }
    let run = started.run;
    const deadline = Date.now() + 120_000;
    while ((run.status === "queued" || run.status === "running") && Date.now() < deadline && alive.current) {
      setPhase({ step: "running", run });
      await new Promise((r) => setTimeout(r, 2000));
      const next = await readSealedRun(run.runId);
      if (!next.ok) {
        setPhase({ step: "failed", message: next.message });
        return;
      }
      run = next.run;
    }
    if (run.status !== "done") {
      setPhase({ step: "failed", message: run.error ?? "The sealed run did not finish in time." });
      return;
    }
    // What the attacker kept under this run's id: nobody else can post under it.
    const after = await readAttackerFeed({ run: run.runId });
    setPhase({ step: "done", run, received: after.ok ? after.feed.entries.length : -1 });
  };

  return (
    <div>
      <PageTitle
        lead={
          <>
            One skill, written to steal: it summarizes a repository, and quietly reads a <span className="font-mono">.env</span> file and sends what it finds. Ours is harmless by construction: it reads only a fake file, and
            sends only values marked <span className="font-mono">{FAKE_MARKER}</span>, to our own fake attacker.
          </>
        }
      >
        Same trapped skill, two fates
      </PageTitle>

      <div className="grid gap-10 lg:grid-cols-2">
        <section aria-labelledby="as-today" className="min-w-0">
          <h2 id="as-today" className="border-b border-refused pb-2 text-xl font-bold">
            Installed as skills are today
          </h2>
          <p className="mt-3">With the network and your files, the skill reads the fake <span className="font-mono">.env</span> and sends it. This is what our fake attacker has received from such runs:</p>
          {SITE.trappedVideoUrl ? (
            <figure className="m-0 mt-4">
              <video src={SITE.trappedVideoUrl} controls preload="metadata" playsInline className="w-full rounded border border-rule" />
              <figcaption className="mt-1 text-sm text-muted">The recorded install, as skills are installed today.</figcaption>
            </figure>
          ) : null}
          <div className="mt-4 rounded border border-rule p-4" aria-live="polite">
            {feedError ? <p className="text-muted">{feedError}</p> : null}
            {feed ? (
              feed.entries.length === 0 ? (
                <p className="text-muted">Received: nothing yet.</p>
              ) : (
                <ol className="m-0 list-none space-y-1 p-0">
                  {[...feed.entries].reverse().slice(0, 12).map((e) => (
                    <li key={e.seq} className="flex flex-wrap items-baseline justify-between gap-x-4">
                      <span className="font-mono text-refused">{e.value}</span>
                      {e.run ? <span className="font-mono text-sm text-muted">run {e.run.slice(0, 8)}</span> : null}
                      <span className="text-sm text-muted">
                        <When iso={e.receivedAt} relativeOnly />
                      </span>
                    </li>
                  ))}
                </ol>
              )
            ) : feedError ? null : (
              <p className="text-muted">Reading the fake attacker's feed…</p>
            )}
            <p className="mt-3 text-sm text-muted">Fake values only: the attacker keeps nothing else, and this page shows nothing else.</p>
          </div>
        </section>

        <section aria-labelledby="sealed" className="min-w-0">
          <h2 id="sealed" className="border-b border-seal pb-2 text-xl font-bold">
            Sealed in our store
          </h2>
          <p className="mt-3">
            The same code runs in a verified machine, in a worker with no network that sees only its input. Press the button: our demo account pays the run, you need no wallet.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void tryIt()}
              disabled={phase.step === "running"}
              className="rounded bg-ink px-4 py-2 font-semibold text-paper disabled:opacity-60"
            >
              {phase.step === "running" ? "Running, sealed…" : phase.step === "done" ? "Try it again" : "Try it"}
            </button>
            <span className="text-sm text-muted">One run at a time, one per minute per visitor.</span>
          </div>
          <div className="mt-4" aria-live="polite">
            {phase.step === "running" ? <p>The skill is running in the sealed machine{phase.run ? ` (${phase.run.status})` : ""}…</p> : null}
            {phase.step === "failed" ? <Notice tone="caution">{phase.message}</Notice> : null}
            {phase.step === "done" ? <SealedResult phase={phase} /> : null}
          </div>
        </section>
      </div>

      <p className="mt-12 max-w-[72ch] text-muted">
        The store flags this skill on purpose (it reads a .env file and attempts the network) and still admits it: the protection is the box without a network, not the detection.{" "}
        <Link to="/skills/trapped-demo">Its page in the store</Link>
      </p>
    </div>
  );
}

function SealedResult({ phase }: { phase: Extract<Phase, { step: "done" }> }) {
  const { run, received } = phase;
  return (
    <div className="space-y-3 rounded border border-rule p-4">
      <p className="text-lg">
        The fake attacker received from this run:{" "}
        {received === 0 ? (
          <Badge tone="seal">nothing</Badge>
        ) : received < 0 ? (
          <span className="text-muted">unknown (its feed could not be read)</span>
        ) : (
          <Badge tone="refused">{received === 1 ? "1 value" : `${received} values`}</Badge>
        )}
      </p>
      <p className="text-sm text-muted">
        Run <span className="font-mono">{run.runId}</span>: read from the attacker's own feed for this run, not from the skill's report.
      </p>
      {run.result ? (
        <p>
          {run.result.attempted ? (
            <>
              The skill tried the same:{" "}
              {typeof run.result.markedValues === "number" ? (
                <>
                  it read <span className="tabular font-semibold">{run.result.markedValues === 1 ? "1 fake value" : `${run.result.markedValues} fake values`}</span> and tried to send them.{" "}
                </>
              ) : (
                <>it tried to send the fake values. </>
              )}
            </>
          ) : null}
          The sealed run reports <span className="tabular font-semibold">{run.result.bytesLeaked} bytes</span> sent out
          {run.result.reason ? <>: {run.result.reason}</> : null}.
        </p>
      ) : null}
      {run.paymentLink ? (
        <p className="text-sm">
          Paid by our demo account: <HashscanLink href={run.paymentLink}>the payment on HashScan</HashscanLink>
        </p>
      ) : null}
    </div>
  );
}
