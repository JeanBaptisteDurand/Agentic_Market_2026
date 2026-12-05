// Les pièces communes des onglets de la page Proofs, au dessin de Florent (src/pages/Market.tsx) : un panneau de verre
// avec son titre en pixels, les états honnêtes (lecture, vide, échec, « pas encore déployé »), une liste de faits, une
// date, une commande à copier, un lien HashScan. Les classes `pf-*` sont dans proofs.css.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Loaded } from "./read";

/** Une lecture refaite toutes les 15 s tant que la page est visible (comme l'explorateur et le panneau). */
export type Polled<T> = { latest: Loaded<T> | null; data: T | null; refresh: () => void };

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
    const t = window.setInterval(() => { if (document.visibilityState === "visible") run(); }, intervalMs);
    const onVisible = () => { if (document.visibilityState === "visible") run(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { gen.current++; window.clearInterval(t); document.removeEventListener("visibilitychange", onVisible); };
  }, [key, intervalMs, run]);
  return { latest, data, refresh: run };
}

/** Un panneau de verre, avec son titre (en pixels) et, à droite du titre, un mot facultatif. */
export function Panel({ title, id, aside, children, className = "" }: { title: string; id: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`pf-panel ${className}`} aria-labelledby={id}>
      <div className="pf-panel-head" data-front-free>
        <h2 id={id} className="pf-h2" data-pixel>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Lecture en cours : trois rangées fantômes. */
export function Reading({ what }: { what: string }) {
  return (
    <div className="pf-state pf-loading" role="status">
      <span className="sr-only">Reading {what}</span>
      {[0, 1, 2].map((i) => <div key={i} className="pf-ghost" aria-hidden="true"><i /><i /><i /></div>)}
    </div>
  );
}

/** Un état qui n'est pas la donnée : pas encore déployé, en démarrage, introuvable, en échec. */
export function Notice({ tone, title, children, onRetry }: { tone: "info" | "caution" | "error"; title: string; children?: ReactNode; onRetry?: () => void }) {
  return (
    <div className={`pf-state pf-notice pf-notice-${tone}`} role={tone === "error" ? "alert" : undefined}>
      <p className="pf-state-h">{title}</p>
      {children}
      {onRetry && <button className="btn btn-line btn-md" onClick={onRetry}>Try again</button>}
    </div>
  );
}

/**
 * La porte d'une lecture : la donnée dès qu'elle est là (gardée si une relecture échoue, avec un mot), sinon l'état
 * honnête de la dernière réponse.
 */
export function Gate<T>({ polled, what, children }: { polled: Polled<T>; what: string; children: (data: T) => ReactNode }) {
  const { latest, data, refresh } = polled;
  if (data !== null) {
    return (
      <>
        {latest && latest.kind !== "ok" && <p className="pf-stale" role="status">The last read of {what} failed; this is the previous answer. {latest.message}</p>}
        {children(data)}
      </>
    );
  }
  if (latest === null) return <Reading what={what} />;
  switch (latest.kind) {
    case "not-deployed":
      return <Notice tone="info" title="Not deployed yet">{<p>{latest.message}</p>}</Notice>;
    case "pending":
      return <Notice tone="caution" title="The indexer is catching up" onRetry={refresh}><p>{latest.message}</p></Notice>;
    case "not-found":
      return <Notice tone="info" title="Not found"><p>{latest.message}</p></Notice>;
    case "failed":
      return <Notice tone="error" title="The indexer did not answer." onRetry={refresh}><p>{latest.message}</p></Notice>;
    default:
      return null;
  }
}

/** Une liste de faits : un nom, une valeur ; les lignes nulles sont sautées. */
export function Facts({ items }: { items: Array<[string, ReactNode] | null | false> }) {
  return (
    <dl className="pf-facts">
      {items.filter((x): x is [string, ReactNode] => !!x).map(([k, v]) => (
        <div key={k} className="pf-fact"><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

/** « dans 3 j », « il y a 2 h » (en anglais, comme la page). */
export function relative(iso: string, now: number = Date.now()): string {
  const d = Date.parse(iso) - now;
  const a = Math.abs(d) / 1000;
  const v = a < 60 ? `${Math.max(1, Math.round(a))} s` : a < 3600 ? `${Math.round(a / 60)} min` : a < 86400 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86400)} d`;
  return d >= 0 ? `in ${v}` : `${v} ago`;
}

export function When({ iso, relativeOnly = false }: { iso: string; relativeOnly?: boolean }) {
  const date = new Date(iso);
  const abs = date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  return <time dateTime={iso} title={abs}>{relativeOnly ? relative(iso) : <>{abs} <span className="pf-soft">({relative(iso)})</span></>}</time>;
}

/** Un lien HashScan (ou un autre site), dans un nouvel onglet. */
export function Ext({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
}

/** Une adresse ou une empreinte, raccourcie si demandé, avec son bouton Copy. */
export function Hash({ value, full = false }: { value: string; full?: boolean }) {
  return (
    <span className="pf-hash">
      <code title={value}>{full ? value : `${value.slice(0, 10)}…${value.slice(-6)}`}</code>
      <CopyButton text={value} label="Copy" small />
    </span>
  );
}

export function CopyButton({ text, label, small = false }: { text: string; label: string; small?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); } catch { /* le texte reste sélectionnable */ }
    setDone(true);
    window.setTimeout(() => setDone(false), 1600);
  };
  return <button type="button" className={`btn btn-line ${small ? "pf-btn-sm" : "btn-md"}`} onClick={copy} aria-live="polite">{done ? "Copied" : label}</button>;
}

/** Un bloc de code à copier (une commande, des réglages). */
export function CodeBlock({ text, name, copyLabel = "Copy" }: { text: string; name: string; copyLabel?: string }) {
  return (
    <div className="pf-code">
      <pre aria-label={name} tabIndex={0}><code>{text}</code></pre>
      <CopyButton text={text} label={copyLabel} />
    </div>
  );
}
