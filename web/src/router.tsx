/**
 * A small router on the History API: the site's paths are real paths (`/agents/dca-1?owner=…`),
 * so the static host must answer every path with `index.html` (Caddy: `try_files {path} /index.html`).
 */
import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";

const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

if (typeof window !== "undefined") window.addEventListener("popstate", emit);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = (): string => (typeof location === "undefined" ? "/" : `${location.pathname}${location.search}`);

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (options.replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  emit();
  if (options.replace) return;
  const hash = new URL(to, location.href).hash.slice(1);
  if (hash) requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView());
  else window.scrollTo({ top: 0 });
}

export function useLocation(): { path: string; query: URLSearchParams } {
  const current = useSyncExternalStore(subscribe, snapshot, () => "/");
  const url = new URL(current, "http://site.invalid");
  return { path: url.pathname, query: url.searchParams };
}

export type Route =
  | { name: "home" }
  | { name: "proofs" }
  | { name: "skills" }
  | { name: "skill"; id: string }
  | { name: "agents" }
  | { name: "agent"; agent: string }
  | { name: "templates" }
  | { name: "inference" }
  | { name: "data-seller" }
  | { name: "trapped" }
  | { name: "measurement" }
  | { name: "not-found" };

export function matchRoute(path: string): Route {
  const p = path.replace(/\/+$/, "") || "/";
  if (p === "/") return { name: "home" };
  const fixed: Record<string, Route> = {
    "/proofs": { name: "proofs" },
    "/skills": { name: "skills" },
    "/agents": { name: "agents" },
    "/templates": { name: "templates" },
    "/inference": { name: "inference" },
    "/data-seller": { name: "data-seller" },
    "/trapped": { name: "trapped" },
    "/measurement": { name: "measurement" },
  };
  if (fixed[p]) return fixed[p];
  let m: RegExpExecArray | null;
  if ((m = /^\/skills\/([a-z0-9-]{1,40})$/.exec(p))) return { name: "skill", id: m[1]! };
  if ((m = /^\/agents\/([a-z0-9-]{1,32})$/.exec(p))) return { name: "agent", agent: m[1]! };
  return { name: "not-found" };
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { to: string; children: ReactNode };

/** An in-site link: a real `<a href>`, navigated without a reload. */
export function Link({ to, children, onClick, ...rest }: LinkProps) {
  const handle = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={handle} {...rest}>
      {children}
    </a>
  );
}
