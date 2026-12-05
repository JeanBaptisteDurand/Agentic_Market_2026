// Small pieces shared by the Sealed skills and Trapped skill tabs, in Florent's style (skills.css, `ps-` classes):
// links inside the Proofs page (no reload), HashScan links, hashes, dates, the split bar, facts, and the honest
// states of a read (loading, not deployed, not ready, not found, failed).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Loaded } from "./skillsData";

const HASHSCAN = "https://hashscan.io/testnet";
export const accountUrl = (id: string) => `${HASHSCAN}/account/${id}`;
export const topicUrl = (id: string) => `${HASHSCAN}/topic/${id}`;

/**
 * A link to another address of the Proofs page: a real `<a href>`, followed with `history.pushState` and a
 * `popstate` event (the page re-reads the address on it, as for the back button), so nothing reloads.
 */
export function ProofLink({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        history.pushState(null, "", to);
        window.dispatchEvent(new PopStateEvent("popstate"));
        window.scrollTo(0, 0);
      }}
    >
      {children}
    </a>
  );
}

export function Out({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a className={`ps-out ${className}`} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** A `0.0.x` account linked to HashScan, or an address when the account is not resolved yet. */
export function Account({ id, fallback }: { id: string | null; fallback?: string }) {
  if (id) return <Out href={accountUrl(id)} className="ps-mono">{id}</Out>;
  return <span className="ps-mono ps-soft">{fallback ? short(fallback) : "not resolved yet"}</span>;
}

export const short = (h: string) => (h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-4)}` : h);

/** A hash: short, or in full (wrapped), with a Copy button when asked. */
export function Hash({ value, full = false, copy = false }: { value: string; full?: boolean; copy?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <span className="ps-hash">
      <code className={full ? "ps-mono ps-wrap" : "ps-mono"} title={value}>
        {full ? value : short(value)}
      </code>
      {copy ? (
        <button
          type="button"
          className="ps-copy"
          aria-live="polite"
          onClick={() => {
            void navigator.clipboard?.writeText(value).then(() => {
              setDone(true);
              window.setTimeout(() => setDone(false), 1500);
            });
          }}
        >
          {done ? "Copied" : "Copy"}
        </button>
      ) : null}
    </span>
  );
}

/** A date, said relative to now ("3 min ago", "in 2 d"), with the exact time on hover. */
export function When({ iso }: { iso: string }) {
  const t = Date.parse(iso);
  const s = Math.round((t - Date.now()) / 1000);
  const a = Math.abs(s);
  const v = a < 60 ? `${Math.max(1, a)} s` : a < 3600 ? `${Math.floor(a / 60)} min` : a < 86400 ? `${Math.floor(a / 3600)} h` : `${Math.floor(a / 86400)} d`;
  return (
    <time dateTime={iso} title={new Date(t).toUTCString()}>
      {s > 0 ? `in ${v}` : `${v} ago`}
    </time>
  );
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function Tag({ tone, children }: { tone: "proof" | "threat" | "quiet" | "caution" | "money"; children: ReactNode }) {
  return <span className={`ps-tag ps-tag-${tone}`}>{children}</span>;
}

/** Who is paid, in basis points: creator, operator, platform. */
export function SplitBar({ split }: { split: { creator: number; operator: number; platform: number } }) {
  const parts: Array<[string, number, string]> = [
    ["Creator", split.creator, "ps-split-creator"],
    ["Operator", split.operator, "ps-split-operator"],
    ["Platform", split.platform, "ps-split-platform"],
  ];
  return (
    <div className="ps-split">
      <div className="ps-split-bar" role="img" aria-label={parts.map(([n, v]) => `${n} ${v / 100}%`).join(", ")}>
        {parts.map(([name, value, cls]) => (value > 0 ? <i key={name} className={cls} style={{ width: `${value / 100}%` }} /> : null))}
      </div>
      <p className="ps-split-legend">
        {parts.map(([name, value, cls]) => (
          <span key={name}>
            <i className={cls} aria-hidden="true" />
            {name} {value / 100}%
          </span>
        ))}
      </p>
    </div>
  );
}

/** Label and value rows; a null row is left out. */
export function Facts({ items }: { items: Array<[string, ReactNode] | null> }) {
  return (
    <dl className="ps-facts">
      {items
        .filter((x): x is [string, ReactNode] => x !== null)
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

/** A glass panel with its heading (Florent's panel heading: uppercase, narrow, a short rule under it). */
export function Panel({ title, aside, children, className = "", id }: { title: ReactNode; aside?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section className={`ps-panel ${className}`} aria-labelledby={id}>
      <header className="ps-panel-head">
        <h2 className="ps-h2" id={id}>
          {title}
        </h2>
        {aside ? <div className="ps-aside">{aside}</div> : null}
      </header>
      {children}
    </section>
  );
}

export function Ghosts({ what }: { what: string }) {
  return (
    <div className="ps-state" role="status">
      <span className="sr-only">Reading {what} from the indexer</span>
      {[0, 1, 2].map((i) => (
        <div key={i} className="ps-ghost" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      ))}
    </div>
  );
}

/** Everything a read can say besides its data, in plain words, with "Try again" where it can help. */
export function ReadState({ result, what, onRetry }: { result: Exclude<Loaded<unknown>, { kind: "ok" }>; what: string; onRetry: () => void }) {
  if (result.kind === "not-deployed")
    return (
      <div className="ps-state ps-none" role="status">
        <p className="ps-state-h">Not deployed on Hedera yet.</p>
        <p>{result.message}</p>
        {result.missing.length ? <p className="ps-soft">Missing: {result.missing.join(", ")}.</p> : null}
      </div>
    );
  const head = result.kind === "not-found" ? "Not found." : result.kind === "pending" ? `Our indexer is not ready to show ${what}.` : `Cannot show ${what}.`;
  return (
    <div className={`ps-state ${result.kind === "failed" ? "ps-error" : "ps-none"}`} role={result.kind === "failed" ? "alert" : "status"}>
      <p className="ps-state-h">{head}</p>
      <p>{result.message}</p>
      {result.kind !== "not-found" ? (
        <button type="button" className="btn btn-line btn-md ps-btn" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

/**
 * Reads `load` now, then again every `everyMs` while the page is visible; `null` while the first read runs.
 * A later read that fails keeps the data already shown (the explorer's rule: a blip never empties the page).
 */
export function usePolled<T>(load: () => Promise<Loaded<T>>, key: string, everyMs = 20_000): { result: Loaded<T> | null; retry: () => void } {
  const [result, setResult] = useState<Loaded<T> | null>(null);
  const last = useRef<Loaded<T> | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const run = useCallback(async (alive: () => boolean) => {
    const r = await loadRef.current();
    if (!alive()) return;
    if (r.kind !== "ok" && last.current?.kind === "ok") return;
    last.current = r;
    setResult(r);
  }, []);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let on = true;
    last.current = null;
    setResult(null);
    void run(() => on);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void run(() => on);
    }, everyMs);
    return () => {
      on = false;
      window.clearInterval(timer);
    };
  }, [key, nonce, everyMs, run]);
  return { result, retry: () => setNonce((n) => n + 1) };
}
