// The small pieces of the tabs "Online agents", "Agent templates" and "Data seller", in Florent's style: the glass
// panels and the read states of the Market page (`mk-*` of styles/market.css), the pixel titles (`data-pixel`), the
// two inks with lichen for proof and ochre for money. Polling as the explorer does: every 15 s while the page shows.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Loaded } from "./agents-data";
import "./agents.css";

export type Polled<T> = { latest: Loaded<T> | null; data: T | null; refresh: () => void };

/** Reads now, then every `intervalMs` while the page is visible; the newest good data is kept while a later read fails. */
export function usePolled<T>(load: () => Promise<Loaded<T>>, key: string, intervalMs = 15_000): Polled<T> {
  const [latest, setLatest] = useState<Loaded<T> | null>(null);
  const [data, setData] = useState<T | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const gen = useRef(0);
  const run = useCallback(() => {
    const mine = ++gen.current;
    void loadRef.current().then((r) => {
      if (mine !== gen.current) return;
      setLatest(r);
      if (r.kind === "ok") setData(r.data);
    });
  }, []);
  useEffect(() => {
    setLatest(null);
    setData(null);
    run();
    const timer = window.setInterval(() => document.visibilityState === "visible" && run(), intervalMs);
    const onVisible = () => document.visibilityState === "visible" && run();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      gen.current++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, intervalMs, run]);
  return { latest, data, refresh: run };
}

function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false });
export function utc(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : `${DATE.format(new Date(t))} UTC`;
}
export function relative(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const diff = Math.round((t - nowMs) / 1000);
  const abs = Math.abs(diff);
  if (abs < 2) return "just now";
  const [n, u] = abs < 60 ? [abs, "s"] : abs < 3600 ? [Math.round(abs / 60), "min"] : abs < 86_400 ? [Math.round(abs / 3600), "h"] : [Math.round(abs / 86_400), "d"];
  return diff < 0 ? `${n} ${u} ago` : `in ${n} ${u}`;
}

/** A time in UTC with its relative hint (or the hint alone). */
export function When({ iso, relativeOnly = false }: { iso: string; relativeOnly?: boolean }) {
  const now = useNow(15_000);
  return <time dateTime={iso} title={utc(iso)}>{relativeOnly ? relative(iso, now) : `${utc(iso)} (${relative(iso, now)})`}</time>;
}

/** "Updated 8 s ago, from our indexer": every tab says how fresh its numbers are. */
export function Freshness({ updatedAt, source = "indexer" }: { updatedAt: string; source?: string }) {
  const now = useNow(1000);
  return (
    <p className="pa-fresh">
      <span>Updated <time dateTime={updatedAt} title={utc(updatedAt)}>{relative(updatedAt, now)}</time></span>
      <span>Source: {source === "indexer" ? "our indexer, which reads the Hedera mirror node" : source}</span>
    </p>
  );
}

/** An outside link (HashScan): a new tab, never the referrer. */
export function Out({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return <a href={href} target="_blank" rel="noreferrer noopener" className={className ? `pa-out ${className}` : "pa-out"}>{children}</a>;
}

/** A `0.0.x` id in mono, linked when we have its page. */
export function Id({ value, href }: { value: string; href?: string | null }) {
  return href ? <Out href={href} className="pa-id">{value}</Out> : <span className="pa-id">{value}</span>;
}

/** A link inside the Proofs page: no reload, the page follows `popstate`. */
export function Go({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        go(to);
      }}
    >
      {children}
    </a>
  );
}
export function go(to: string) {
  history.pushState(null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

export type Tone = "proof" | "caution" | "threat" | "money" | "quiet";
export function Tag({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`pa-tag pa-tag-${tone}`}>{children}</span>;
}

/** A glass panel of the Market page, with its pixel title. */
export function Panel({ title, aside, children, id, className }: { title: ReactNode; aside?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  return (
    <section className={`mk-col pa-panel${className ? ` ${className}` : ""}`} id={id}>
      <div className="mk-col-head pa-panel-head">
        <h2 className="mk-h2" data-pixel>{title}</h2>
        {aside ? <div className="pa-aside">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** A spent-of-cap meter (its width through the DOM: the site's policy has no inline style sheet). */
export function Meter({ spent, cap, ratio, unit }: { spent: string; cap: string; ratio: number; unit: string }) {
  const tone = ratio >= 1 ? "threat" : ratio >= 0.8 ? "caution" : "proof";
  return (
    <div className="pa-meter">
      <div className="pa-meter-top">
        <span><strong>{spent}</strong> of {cap} {unit}</span>
        <span className="pa-soft">{Math.round(ratio * 100)}%</span>
      </div>
      <div className="pa-meter-bar" role="presentation"><i className={`pa-meter-fill pa-meter-${tone}`} style={{ width: `${Math.round(ratio * 100)}%` }} /></div>
    </div>
  );
}

/** Label and value pairs. */
export function Facts({ items }: { items: ReadonlyArray<readonly [string, ReactNode] | null> }) {
  return (
    <dl className="pa-facts">
      {items.filter((x): x is readonly [string, ReactNode] => x !== null).map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

/** The states of a read before its data, in the Market page's words and shapes: reading, not deployed, failed. */
export function Gate<T>({ polled, what, children }: { polled: Polled<T>; what: string; children: (data: T) => ReactNode }) {
  if (polled.data !== null) {
    const stale = polled.latest !== null && polled.latest.kind !== "ok";
    return (
      <>
        {stale ? <p className="pa-note pa-note-caution" role="status">The newest read of {what} failed; this is the last good one. {polled.latest!.kind !== "ok" ? polled.latest!.message : null}</p> : null}
        {children(polled.data)}
      </>
    );
  }
  const r = polled.latest;
  if (r === null) {
    return (
      <div className="mk-state mk-loading" role="status">
        <span className="sr-only">Reading {what} from the indexer</span>
        {[0, 1, 2].map((i) => <div key={i} className="mk-ghost" aria-hidden="true"><i /><i /><i /></div>)}
      </div>
    );
  }
  if (r.kind === "ok") return null;
  const head =
    r.kind === "not-deployed" ? "Not deployed on Hedera yet." : r.kind === "pending" ? "The indexer is still reading Hedera." : r.kind === "not-found" ? "Not found." : "The indexer did not answer.";
  return (
    <div className={`mk-state ${r.kind === "failed" ? "mk-error" : "mk-none"}`} role={r.kind === "failed" ? "alert" : "status"}>
      <p className="mk-state-h">{head}</p>
      <p>{r.message}</p>
      {r.kind === "failed" || r.kind === "pending" ? <button className="btn btn-line btn-md pa-btn" onClick={polled.refresh}>Try again</button> : null}
    </div>
  );
}

/** A copy button that says it copied. */
export function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn btn-line btn-md pa-btn"
      aria-live="polite"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}
