/**
 * The small pieces every page uses. Everything that comes from Hedera or from our indexer is
 * rendered as text (React escapes it); a link is drawn only when it is a HashScan testnet link
 * without `@`, or an https URL we check.
 */
import { useContext, useState, type ReactNode } from "react";
import { isHashscanUrl, type AgentRowState } from "@am/sdk";
import type { Loaded } from "../api/client.ts";
import type { Polled } from "../hooks.ts";
import { ApiContext, useNow } from "../hooks.ts";
import { hashGroups, relative, shortHash, utc } from "../lib/format.ts";

// ---------------------------------------------------------------- links

/**
 * A HashScan link, or plain text when the link is not an allowed HashScan testnet link. With the
 * example data of demo mode, plain text marked "(example)": its ids are invented, and a link would
 * open a real HashScan page of someone else's account or transaction.
 */
export function HashscanLink({ href, children, className }: { href: string | null | undefined; children: ReactNode; className?: string }) {
  const api = useContext(ApiContext);
  if (!href || !isHashscanUrl(href)) return <span className={className}>{children}</span>;
  if (api?.demo) {
    return (
      <span className={className} data-example="">
        {children} <span className="text-muted">(example)</span>
      </span>
    );
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className ?? "text-ink"} data-hashscan="">
      {children}
    </a>
  );
}

/** An https link to a page we do not control (a report): shown with its address. */
export function ExternalLink({ href, children }: { href: string; children?: ReactNode }) {
  let safe = false;
  try {
    const url = new URL(href);
    safe = url.protocol === "https:" && !url.username && !url.password;
  } catch {
    safe = false;
  }
  if (!safe) return <span className="font-mono break-all">{href}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-all">
      {children ?? href}
    </a>
  );
}

// ---------------------------------------------------------------- hashes and ids

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1600);
    } catch {
      setDone(false);
    }
  };
  // A short value is part of the name ("Copy: 0x84db…"); a long block keeps its visible label.
  return (
    <>
      <button
        type="button"
        onClick={() => void copy()}
        className="rounded border border-rule px-2 py-0.5 text-sm font-semibold text-muted hover:border-ink hover:text-ink"
        aria-label={text.length <= 80 ? `${label}: ${text}` : undefined}
      >
        {done ? "Copied" : label}
      </button>
      <span role="status" className="sr-only">
        {done ? "Copied" : ""}
      </span>
    </>
  );
}

/** A hash or an address in the monospace face: short, or in groups of 4 to compare by eye. */
export function Hash({ value, full = false, copy = false }: { value: string; full?: boolean; copy?: boolean }) {
  return (
    <span className="inline-flex max-w-full flex-wrap items-baseline gap-x-2 gap-y-1">
      {full ? (
        <span className="font-mono text-[0.92em]" title={value}>
          {hashGroups(value).map((g, i) => (
            <span key={i} className="hash-group inline-block">
              {g}
            </span>
          ))}
        </span>
      ) : (
        <span className="font-mono text-[0.92em]" title={value}>
          {shortHash(value)}
        </span>
      )}
      {copy ? <CopyButton text={value} /> : null}
    </span>
  );
}

/** A Hedera id (`0.0.x`) in the monospace face, linked to HashScan when a link is given. */
export function Id({ value, href }: { value: string; href?: string | null }) {
  return (
    <HashscanLink href={href ?? null} className="font-mono text-[0.92em]">
      {value}
    </HashscanLink>
  );
}

/**
 * A block of code or JSON that may scroll sideways on a phone: it takes the keyboard focus (so
 * that it can be scrolled without a mouse) and is named for screen readers.
 */
export function CodeBlock({ text, label, className = "" }: { text: string; label: string; className?: string }) {
  return (
    <pre tabIndex={0} role="region" aria-label={label} className={`overflow-x-auto rounded border border-rule bg-surface font-mono ${className}`}>
      {text}
    </pre>
  );
}

// ---------------------------------------------------------------- time

export function When({ iso, relativeOnly = false }: { iso: string; relativeOnly?: boolean }) {
  const now = useNow(15_000);
  return (
    <time dateTime={iso} title={utc(iso)}>
      {relativeOnly ? relative(iso, now) : `${utc(iso)} (${relative(iso, now)})`}
    </time>
  );
}

/** "Updated 8 s ago, from our indexer": every page says how fresh its numbers are. */
export function Freshness({ updatedAt, source = "indexer" }: { updatedAt: string; source?: string }) {
  const now = useNow(1000);
  return (
    <p className="flex flex-wrap gap-x-4 text-sm text-muted">
      <span>
        Updated <time dateTime={updatedAt} title={utc(updatedAt)}>{relative(updatedAt, now)}</time>
      </span>
      <span>Source: {source === "indexer" ? "our indexer, which reads the Hedera mirror node" : source}</span>
    </p>
  );
}

// ---------------------------------------------------------------- labels

export type Tone = "seal" | "caution" | "refused" | "neutral" | "quiet";

const TONES: Record<Tone, string> = {
  seal: "bg-seal-soft text-seal",
  caution: "bg-caution-soft text-caution",
  refused: "bg-refused-soft text-refused",
  neutral: "bg-surface text-ink",
  quiet: "bg-surface text-muted",
};

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`inline-block rounded px-2 py-0.5 text-sm font-semibold whitespace-nowrap ${TONES[tone]}`}>{children}</span>;
}

export const STATE_LABEL: Record<AgentRowState, { label: string; tone: Tone }> = {
  starting: { label: "Starting", tone: "caution" },
  running: { label: "Running", tone: "seal" },
  paused: { label: "Paused", tone: "neutral" },
  stopped: { label: "Stopped", tone: "quiet" },
  error: { label: "Error", tone: "refused" },
  offline: { label: "Offline", tone: "refused" },
};

export function StateBadge({ state }: { state: AgentRowState }) {
  const s = STATE_LABEL[state];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

// ---------------------------------------------------------------- layout pieces

export function Facts({ items }: { items: Array<[ReactNode, ReactNode] | null | false> }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-[minmax(9rem,max-content)_1fr] sm:gap-y-2">
      {items.filter((x): x is [ReactNode, ReactNode] => Boolean(x)).map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="pt-2 text-sm font-semibold text-muted sm:pt-0">{k}</dt>
          <dd className="m-0 min-w-0">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Spent against a cap, as a bar with its numbers. */
export function Meter({ spent, cap, ratio, unit, warn = 0.8 }: { spent: string; cap: string; ratio: number; unit: string; warn?: number }) {
  const tone = ratio >= 1 ? "bg-refused" : ratio >= warn ? "bg-caution" : "bg-seal";
  return (
    <div className="min-w-0">
      <div className="tabular flex items-baseline justify-between gap-3 text-sm">
        <span>
          <strong className="text-base">{spent}</strong> of {cap} {unit}
        </span>
        <span className="text-muted">{Math.round(ratio * 100)}%</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface" role="presentation">
        <div className={`h-full ${tone}`} style={{ width: `${Math.round(ratio * 100)}%` }} />
      </div>
    </div>
  );
}

export function SplitBar({ split }: { split: { creator: number; operator: number; platform: number } }) {
  const parts: Array<[string, number, string]> = [
    ["Creator", split.creator, "bg-seal"],
    ["Operator", split.operator, "bg-ink"],
    ["Platform", split.platform, "bg-muted"],
  ];
  return (
    <div>
      <div className="flex h-2 overflow-hidden rounded-full" role="img" aria-label={parts.map(([n, v]) => `${n} ${v / 100}%`).join(", ")}>
        {parts.map(([name, value, color]) => (
          <div key={name} className={color} style={{ width: `${value / 100}%` }} />
        ))}
      </div>
      <p className="tabular mt-1 flex flex-wrap gap-x-4 text-sm text-muted">
        {parts.map(([name, value]) => (
          <span key={name}>
            {name} {value / 100}%
          </span>
        ))}
      </p>
    </div>
  );
}

export function Notice({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  const border = tone === "refused" ? "border-refused" : tone === "caution" ? "border-caution" : tone === "seal" ? "border-seal" : "border-rule";
  return <div className={`rounded border ${border} bg-surface px-4 py-3`}>{children}</div>;
}

// ---------------------------------------------------------------- loading states

export function NotDeployed({ message, missing }: { message: string; missing: string[] }) {
  return (
    <Notice tone="caution">
      <p className="font-semibold">Not deployed yet</p>
      <p className="mt-1">{message}</p>
      {missing.length > 0 ? (
        <p className="mt-1 text-sm text-muted">
          Waiting for: <span className="font-mono">{missing.join(", ")}</span>
        </p>
      ) : null}
      <p className="mt-2 text-sm text-muted">Nothing on this page is invented: it fills in from Hedera as soon as our contracts are there.</p>
    </Notice>
  );
}

/** Renders the data, or says plainly why there is none. */
export function Gate<T>({ polled, children, what }: { polled: Polled<T>; children: (data: T) => ReactNode; what: string }) {
  const { latest, data } = polled;
  if (data !== null) {
    return (
      <>
        {latest && latest.kind !== "ok" ? (
          <p className="mb-3 text-sm text-caution">Could not refresh {what}: {messageOf(latest)} The figures below are the last ones read.</p>
        ) : null}
        {children(data)}
      </>
    );
  }
  if (latest === null || latest.kind === "ok") return <p className="text-muted">Reading {what} from Hedera…</p>;
  return <Unavailable result={latest} what={what} retry={polled.refresh} />;
}

function messageOf(result: Exclude<Loaded<unknown>, { kind: "ok" }>): string {
  return result.message;
}

export function Unavailable({ result, what, retry }: { result: Exclude<Loaded<unknown>, { kind: "ok" }>; what: string; retry?: () => void }) {
  if (result.kind === "not-deployed") return <NotDeployed message={result.message} missing={result.missing} />;
  return (
    <Notice tone={result.kind === "failed" ? "refused" : "neutral"}>
      <p className="font-semibold">
        {result.kind === "not-found" ? "Not found" : result.kind === "pending" ? `Our indexer is not ready to show ${what}` : `Cannot show ${what}`}
      </p>
      <p className="mt-1">{result.message}</p>
      {retry && result.kind !== "not-found" ? (
        <button type="button" onClick={retry} className="mt-2 rounded border border-rule px-3 py-1 text-sm font-semibold hover:border-ink">
          Try again
        </button>
      ) : null}
    </Notice>
  );
}

export function PageTitle({ children, lead }: { children: ReactNode; lead?: ReactNode }) {
  return (
    <header className="mb-8">
      <h1 className="text-[1.9rem] leading-tight font-bold tracking-[-0.01em] sm:text-[2.3rem]">{children}</h1>
      {lead ? <div className="mt-3 max-w-[68ch] text-lg text-muted">{lead}</div> : null}
    </header>
  );
}

export function Section({ title, children, id, aside }: { title: ReactNode; children: ReactNode; id?: string; aside?: ReactNode }) {
  return (
    <section id={id} className="mt-12 first:mt-0">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b border-rule pb-2">
        <h2 className="text-xl font-bold">{title}</h2>
        {aside ? <div className="text-sm text-muted">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}
