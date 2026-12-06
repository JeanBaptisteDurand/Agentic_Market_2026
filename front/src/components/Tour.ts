// La visite guidée du marché (5/12, JB : « driver.js sur la page du chat pour expliquer tout ce qu'il y a et comment
// ça marche »). driver.js 1.14.0 (MIT) : ses styles viennent du paquet (servis sous /assets/), repeints aux jetons de
// Florent (src/styles/tour.css) ; il n'écrit aucun attribut style en ligne (seulement element.style depuis le script,
// que la politique du site admet), ce que front/check/check-front.ts vérifie dans un vrai navigateur.
// Une étape ne paraît que si son élément est sur la page (le dossier de travail vient d'une autre lane). Au téléphone,
// les colonnes sont des onglets : l'onglet de l'étape s'ouvre avant qu'elle ne s'affiche. La visite part seule une
// fois, à la première visite (localStorage), jamais sur les états forcés des captures (?demo=, ?api=, ?s=, ?think=,
// ?px=) sauf ?tour=1 ; Échap la ferme et le focus revient où il était.
import { driver, type Driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";
import "@/styles/tour.css";
import { BRAND, oneShotCommand } from "@/lib/brand";

/** La clé du « déjà vue » : `sealcell-tour-seen` (le nom technique, comme `sealcell-sound`). */
export const TOUR_KEY = `${BRAND.name}-tour-seen`;

export type Tab = "agents" | "chat" | "services";
export type TourStep = { id: string; selector: string | null; tab: Tab | null; title: string; text: string; side?: "top" | "right" | "bottom" | "left" };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&${({ "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39" } as const)[c as "&"]};`);

/** Les étapes, dans l'ordre. Les textes sont en clair ; la dernière porte deux liens (même domaine). */
export const TOUR_STEPS: readonly TourStep[] = [
  { id: "market", selector: '[data-tour="market"]', tab: null, title: "The Chat", side: "bottom",
    text: `Everything here is live on Hedera testnet. Agents on the left, ${BRAND.displayName} in the middle, services on the right.` },
  { id: "agents", selector: '[data-tour="agents"]', tab: "agents", title: "Agents on-chain", side: "right",
    text: "Each one runs in a sealed machine that Hedera admitted. Online agents have their own vault and a journal on Hedera." },
  { id: "services", selector: '[data-tour="services"]', tab: "services", title: "Services", side: "left",
    text: "Sealed skills, the private AI and the data seller. Each skill is verified or flagged on Hedera." },
  { id: "verified", selector: '[data-tour="service-verified"]', tab: "services", title: "A verified skill", side: "left",
    text: "Our verifier built it from source and marked it verified on SkillRegistry. It runs sealed, with no network." },
  { id: "trapped", selector: '[data-tour="service-trapped"]', tab: "services", title: "Same trapped skill, two fates", side: "left",
    text: "This skill tries to steal a .env. Run it for real, sealed, paid 0.01 USDC by our demo account. Watch what reaches the attacker." },
  { id: "chat", selector: '[data-tour="chat"]', tab: "chat", title: `Ask ${BRAND.displayName}`, side: "top",
    text: "Ask for a skill, an agent or a price, or pick a chip. The skills you switch on run from here; connect your wallet to pause, resume or stop your own agents. It gives no trade advice." },
  { id: "folder", selector: '[data-tour="folder"]', tab: "chat", title: "Your folder, as in a coding assistant", side: "top",
    text: "Add a folder and Sealy works on it like Claude Code: it reads your files and proposes changes, each one written only when you click Apply (Skip and Undo too; writing works in Chrome and Edge). Your files reach the private AI sealed, and the skills you switch on see only what you give them." },
  { id: "proof", selector: '[data-tour="hashscan"]', tab: "agents", title: "Check it on HashScan", side: "right",
    text: "Every account, call and price links to HashScan. Don't take our word: open one." },
  { id: "end", selector: null, tab: null, title: "That's the Chat",
    text: "" },
];

/** Le texte de fin : la ligne d'installation (la même que sur la page d'accueil) et la page Technologie. */
export function endHtml(): string {
  const cmd = esc(oneShotCommand("opencode"));
  return `<p>Install it for your own coding assistant, in one line:</p><p class="tour-cmd"><code>$ ${cmd}</code></p><p><a href="/technology">How it works: the Technology page</a></p>`;
}

/** Les étapes dont l'élément est sur la page (`has`), plus celles qui n'en ont pas. */
export function planTour(has: (selector: string) => boolean, steps: readonly TourStep[] = TOUR_STEPS): TourStep[] {
  return steps.filter((s) => s.selector === null || has(s.selector));
}

/** Partir seule ? Oui à la première visite, sauf sur un état forcé de capture ; ?tour=1 force, ?tour=0 empêche. */
export function shouldAutoStart(search: string, seen: boolean): boolean {
  const q = new URLSearchParams(search);
  if (q.get("tour") === "1") return true;
  if (q.get("tour") === "0" || seen) return false;
  return !["demo", "api", "s", "think", "px"].some((k) => q.has(k));
}

export function tourSeen(): boolean {
  try { return localStorage.getItem(TOUR_KEY) === "1"; } catch { return false; }
}
function markSeen() {
  try { localStorage.setItem(TOUR_KEY, "1"); } catch { /* stockage refusé : la visite repartira, rien de plus */ }
}

const frames = (n: number) => new Promise<void>((r) => { const f = (k: number) => (k <= 0 ? r() : requestAnimationFrame(() => f(k - 1))); f(n); });
/** Au téléphone, les colonnes sont des onglets (Market.tsx) : l'onglet visible ou non. */
function tabButton(t: Tab): HTMLButtonElement | null {
  const b = document.getElementById(`mk-tab-${t}`) as HTMLButtonElement | null;
  return b && b.offsetParent !== null ? b : null;
}

let active: Driver | null = null;

/** Lance la visite. `returnTo` : où remettre le focus à la fin (le bouton Tour par défaut). */
export function startTour(returnTo?: HTMLElement | null): Driver | null {
  if (active?.isActive()) return active;
  const plan = planTour((sel) => document.querySelector(sel) !== null);
  if (!plan.length) return null;
  markSeen();
  const opener = returnTo ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ink = getComputedStyle(document.documentElement).getPropertyValue("--c-ink").trim() || "#22304f";
  const steps: DriveStep[] = plan.map((s) => ({
    ...(s.selector ? { element: s.selector } : {}),
    popover: {
      title: esc(s.title),
      description: s.id === "end" ? endHtml() : esc(s.text),
      ...(s.side ? { side: s.side, align: "start" as const } : {}),
    },
  }));
  let busy = false;
  /** Va à l'étape `i` : au téléphone, ouvre d'abord son onglet et attend qu'il soit peint. */
  const go = async (d: Driver, i: number) => {
    if (busy) return;
    busy = true;
    try {
      const tab = plan[i]?.tab;
      const b = tab ? tabButton(tab) : null;
      if (b && b.getAttribute("aria-selected") !== "true") { b.click(); await frames(2); }
      d.moveTo(i);
    } finally {
      busy = false;
    }
  };
  const d = driver({
    steps,
    animate: !reduced,
    smoothScroll: !reduced,
    allowClose: true,
    allowKeyboardControl: true,
    overlayColor: ink,
    overlayOpacity: 0.72,
    stagePadding: 6,
    stageRadius: 0,
    popoverOffset: 12,
    popoverClass: "tour",
    focus: "popover",
    showProgress: true,
    progressText: "{{current}} of {{total}}",
    nextBtnText: "Next",
    prevBtnText: "Back",
    doneBtnText: "Done",
    closeBtnLabel: "Close the tour",
    onNextClick: () => {
      const i = d.getActiveIndex() ?? 0;
      if (i >= steps.length - 1) d.destroy();
      else void go(d, i + 1);
    },
    onPrevClick: () => {
      const i = d.getActiveIndex() ?? 0;
      if (i > 0) void go(d, i - 1);
    },
    // driver.js marque l'élément montré comme ouvrant une boîte de dialogue (aria-haspopup, aria-expanded,
    // aria-controls) ; ces attributs ne sont permis que sur un bouton ou un lien (ARIA 1.2, axe aria-allowed-attr) :
    // sur une section, une rangée ou un en-tête, on les retire, la bulle reste annoncée par son propre rôle dialog
    onHighlighted: (el) => {
      if (el instanceof HTMLElement && !el.matches("button, a[href]")) for (const a of ["aria-haspopup", "aria-expanded", "aria-controls"]) el.removeAttribute(a);
    },
    onDestroyed: () => {
      active = null;
      const back = opener && opener.isConnected ? opener : document.querySelector<HTMLElement>('[data-tour-button]');
      back?.focus({ preventScroll: true });
    },
  });
  active = d;
  // la première étape aussi : son onglet d'abord (au téléphone)
  const first = plan[0]?.tab;
  const b = first ? tabButton(first) : null;
  if (b && b.getAttribute("aria-selected") !== "true") { b.click(); void frames(2).then(() => d.drive(0)); }
  else d.drive(0);
  return d;
}

/** Ferme la visite si elle tourne (quand la page s'en va). */
export function stopTour() {
  if (active?.isActive()) active.destroy();
  active = null;
}
