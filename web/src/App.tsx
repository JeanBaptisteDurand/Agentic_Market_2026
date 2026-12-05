import { Component, useContext, useEffect, useState, type ReactNode } from "react";
import type { ApiClient } from "./api/client.ts";
import { Badge } from "./components/ui.tsx";
import { SITE, leaveDemoMode } from "./config.ts";
import { ApiContext, useApi, usePolled } from "./hooks.ts";
import { AgentPage } from "./pages/Agent.tsx";
import { AgentsPage } from "./pages/Agents.tsx";
import { DataSellerPage } from "./pages/DataSeller.tsx";
import { HomePage } from "./pages/Home.tsx";
import { InferencePage } from "./pages/Inference.tsx";
import { MeasurementPage } from "./pages/Measurement.tsx";
import { NotFoundPage } from "./pages/NotFound.tsx";
import { ProofsPage } from "./pages/Proofs.tsx";
import { SkillPage } from "./pages/Skill.tsx";
import { SkillsPage } from "./pages/Skills.tsx";
import { TemplatesPage } from "./pages/Templates.tsx";
import { TrappedPage } from "./pages/Trapped.tsx";
import { Link, matchRoute, useLocation, type Route } from "./router.tsx";

const NAV: Array<[string, string, Route["name"][]]> = [
  ["/proofs", "Proofs", ["proofs"]],
  ["/skills", "Store", ["skills", "skill"]],
  ["/agents", "Agents", ["agents", "agent"]],
  ["/templates", "Agent templates", ["templates"]],
  ["/data-seller", "Data seller", ["data-seller"]],
  ["/inference", "Private inference", ["inference"]],
  ["/trapped", "Trapped skill", ["trapped"]],
  ["/measurement", "Measurement", ["measurement"]],
];

function titleOf(route: Route): string {
  const page = NAV.find(([, , names]) => names.includes(route.name))?.[1];
  if (route.name === "agent") return `${route.agent}: ${SITE.name}`;
  if (route.name === "skill") return `${route.id}: ${SITE.name}`;
  return page ? `${page}: ${SITE.name}` : `${SITE.name}: what is true on Hedera`;
}

export function App({ client }: { client: ApiClient }) {
  const { path, query } = useLocation();
  const route = matchRoute(path);
  useEffect(() => {
    document.title = titleOf(route);
  }, [route]);

  let page: ReactNode;
  switch (route.name) {
    case "home":
      page = <HomePage />;
      break;
    case "proofs":
      page = <ProofsPage />;
      break;
    case "skills":
      page = <SkillsPage />;
      break;
    case "skill":
      page = <SkillPage id={route.id} />;
      break;
    case "agents":
      page = <AgentsPage owner={query.get("owner")} />;
      break;
    case "agent":
      page = <AgentPage name={route.agent} owner={query.get("owner")} />;
      break;
    case "templates":
      page = <TemplatesPage />;
      break;
    case "inference":
      page = <InferencePage />;
      break;
    case "data-seller":
      page = <DataSellerPage />;
      break;
    case "trapped":
      page = <TrappedPage />;
      break;
    case "measurement":
      page = <MeasurementPage />;
      break;
    default:
      page = <NotFoundPage />;
  }

  return (
    <ApiContext.Provider value={client}>
      <div className="flex min-h-screen flex-col">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:bg-paper focus:px-3 focus:py-2">
          Skip to the content
        </a>
        <Header route={route} />
        {client.demo ? <DemoBanner /> : null}
        <ProofStrip />
        {/* At least a screen high: the footer starts below the fold, so it does not jump when the data arrives. */}
        <main id="main" className="mx-auto min-h-svh w-full max-w-[72rem] flex-1 px-4 py-10 sm:px-6">
          <PageBoundary key={path}>{page}</PageBoundary>
        </main>
        <Footer />
      </div>
    </ApiContext.Provider>
  );
}

/**
 * A page that fails to render shows a short message instead of blanking the whole site. It
 * resets on navigation (keyed by the path). The error itself is never shown: it may quote data.
 */
export class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="max-w-[60ch]">
        <h1 className="text-2xl font-bold">This page could not be shown</h1>
        <p className="mt-2 text-muted">
          Something in its address or in the data it read did not fit. The rest of the site still works: <a href={FRONT_LINKS.landing}>go to the home page</a>.
        </p>
      </div>
    );
  }
}

/**
 * The pages of Florent's front (front/), on the same origin: the landing at `/`, the Chat at
 * `/chat` (its old address `/market` still opens it) and the Technology page at `/technology`.
 * Another app, so plain links (a full page load), never the explorer's own router.
 */
export const FRONT_LINKS = { landing: "/", chat: "/chat", technology: "/technology" } as const;

function Header({ route }: { route: Route }) {
  return (
    <header className="border-b border-rule">
      <div className="mx-auto max-w-[72rem] px-4 pt-4 pb-3 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <p className="flex items-baseline gap-2">
            <a href={FRONT_LINKS.landing} className="wordmark text-xl no-underline">
              {SITE.name}
            </a>
            <span className="text-sm font-semibold text-muted">on Hedera testnet</span>
          </p>
          <ThemeToggle />
        </div>
        <nav aria-label="Main" className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
          <a href={FRONT_LINKS.chat} className="nav-link text-muted no-underline hover:text-ink">
            Chat
          </a>
          <a href={FRONT_LINKS.technology} className="nav-link text-muted no-underline hover:text-ink">
            Technology
          </a>
          {NAV.map(([to, label, names]) => (
            <Link
              key={to}
              to={to}
              className={
                names.includes(route.name)
                  ? "nav-link text-ink underline decoration-seal decoration-dotted decoration-2 underline-offset-[6px]"
                  : "nav-link text-muted no-underline hover:text-ink"
              }
              aria-current={names.includes(route.name) ? "page" : undefined}
            >
              {label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}

const THEMES = ["system", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const THEME_KEY = `${SITE.cli}-theme`;

function readTheme(): Theme {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") delete root.dataset.theme;
    else root.dataset.theme = theme;
    try {
      if (theme === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, theme);
    } catch {
      // kept for this page only
    }
  }, [theme]);
  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]!;
  return (
    <button type="button" onClick={() => setTheme(next)} className="nav-link rounded border border-rule px-2 py-1 text-muted hover:text-ink" title={`Switch to the ${next} theme`}>
      Theme: {theme}
    </button>
  );
}

/** The same page without the example data (`/` is now the front's landing, not this page). */
export function liveDataHref(loc: { pathname: string; search: string } = location): string {
  const query = new URLSearchParams(loc.search);
  query.set("demo", "0");
  return `${loc.pathname}?${query.toString()}`;
}

function DemoBanner() {
  return (
    <div className="bg-caution-soft text-caution" role="status">
      <div className="mx-auto flex max-w-[72rem] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
        <p className="font-semibold">Demo data: these figures are examples written by us, not read from Hedera.</p>
        {SITE.demoBuild ? null : (
          <a
            href={liveDataHref()}
            onClick={() => leaveDemoMode()}
            className="rounded border border-caution px-2 py-0.5 text-sm font-semibold no-underline"
          >
            Show live data
          </a>
        )}
      </div>
    </div>
  );
}

/** The live strip under the header: what Hedera says now, on every page. */
function ProofStrip() {
  const api = useApi();
  const machines = usePolled(() => api.machines(), "strip-machines");
  const revenue = usePolled(() => api.revenue(), "strip-revenue");
  const m = machines.data;
  const r = revenue.data;
  const notDeployed = machines.latest?.kind === "not-deployed";
  const routeC = m !== null && m.routes.C > 0 && m.routes.A === 0;
  return (
    <section aria-label="What Hedera says now" className="border-b border-rule bg-surface">
      <div className="tabular mx-auto flex max-w-[72rem] flex-wrap items-center gap-x-8 gap-y-1 px-4 py-2 text-sm sm:px-6">
        {notDeployed ? (
          <span>Not deployed on Hedera testnet yet: the figures appear here as soon as our contracts are.</span>
        ) : (
          <>
            <Link to="/proofs" className="no-underline hover:underline">
              {routeC ? "Machines verified, proofs public on Hedera" : "Machines verified on Hedera"}:{" "}
              <strong>{m ? m.verifiedCount : "…"}</strong>
            </Link>
            <Link to="/agents#books" className="no-underline hover:underline">
              External revenue of our agents:{" "}
              <strong>{r ? (r.classification.complete && r.totals.external !== null ? `${r.totals.external} USDC` : "not published yet") : "…"}</strong>
            </Link>
            {r && !r.classification.complete ? <Badge tone="caution">Classification incomplete</Badge> : null}
          </>
        )}
      </div>
    </section>
  );
}

function Footer() {
  // with the example data of demo mode, nothing is read from the mirror node and nothing links to HashScan
  const demo = useContext(ApiContext)?.demo === true;
  return (
    <footer className="border-t border-rule">
      <div className="mx-auto grid max-w-[72rem] gap-4 px-4 py-8 text-sm text-muted sm:grid-cols-2 sm:px-6">
        <div>
          <p className="font-semibold text-ink">Hedera testnet only. Not investment advice.</p>
          <p>An online agent executes the rules its owner wrote, within caps the chain enforces. It recommends nothing. Our reading of the rules on automated agents is an EU analysis only, not legal advice.</p>
        </div>
        <div>
          {demo ? (
            <p>These figures are examples, not read from Hedera testnet. The proofs say what a machine runs, not that its code has no bug.</p>
          ) : (
            <p>Every figure here is read from the Hedera mirror node by our indexer, and links to its proof on HashScan. The proofs say what a machine runs, not that its code has no bug.</p>
          )}
          <p className="mt-2">
            <a href={SITE.repoUrl} target="_blank" rel="noopener noreferrer">
              The code, the specs and how we used AI
            </a>
          </p>
        </div>
      </div>
    </footer>
  );
}
