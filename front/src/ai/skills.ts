// Les compétences allumées dans le chat (5/12 au soir, JB : « il y a auto run, il y a install, mais on devrait aussi
// pouvoir les allumer dans le chat, pour comprendre qu'on peut avoir les skills directement là »). Un interrupteur
// « Use in chat » sur chaque carte de compétence ; l'état est gardé dans ce navigateur (localStorage), rien n'est
// envoyé. Par défaut, les compétences qui tournent d'ici (la compétence piégée) sont allumées. Une compétence allumée
// devient un outil de Sealy : la compétence piégée tourne pour de vrai (après une carte Run / Skip) ; une compétence qui
// ne peut pas tourner dans un navigateur (video-cut : des clips et un appel payé par l'assistant de code) est expliquée,
// avec la vraie façon de la lancer dans OpenCode ou Claude Code ; jamais un faux lancement. Une compétence éteinte
// n'est pas proposée au modèle. Fonctions pures (test/chatpage.test.ts).
import type { Service } from "@/data/market";
import { BRAND, oneShotCommand } from "@/lib/brand";

/** La clé du stockage : `sealcell-chat-skills` (le nom technique, comme `sealcell-tour-seen`). */
export const SKILLS_KEY = `${BRAND.name}-chat-skills`;

export type SwitchStore = { getItem(key: string): string | null; setItem(key: string, value: string): void };
export type Switches = Record<string, boolean>;

const SKILL_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** Le stockage du navigateur, ou null s'il est refusé (navigation privée stricte) : les choix durent alors la page. */
export function browserSwitchStore(): SwitchStore | null {
  try {
    const s = window.localStorage;
    s.getItem(SKILLS_KEY);
    return s;
  } catch {
    return null;
  }
}

/** Les choix gardés ; une entrée mal formée est ignorée. */
export function readSwitches(store: SwitchStore | null): Switches {
  if (!store) return {};
  try {
    const raw = store.getItem(SKILLS_KEY);
    const j = raw ? (JSON.parse(raw) as unknown) : null;
    if (typeof j !== "object" || j === null || Array.isArray(j)) return {};
    const out: Switches = {};
    for (const [k, v] of Object.entries(j)) if (SKILL_ID.test(k) && k.length <= 64 && typeof v === "boolean") out[k] = v;
    return out;
  } catch {
    return {};
  }
}

export function writeSwitches(store: SwitchStore | null, sw: Switches): void {
  try { store?.setItem(SKILLS_KEY, JSON.stringify(sw)); } catch { /* stockage plein ou refusé : le choix dure la page */ }
}

/** Une compétence du magasin (les cartes « skill » ; pas l'IA privée ni les données, qui ne sont pas des compétences). */
export const isSkill = (s: Service): boolean => s.kind === "skill";
/** Allumée par défaut : celles qui tournent d'ici, pour de vrai. */
export const defaultOn = (s: Service): boolean => isSkill(s) && s.runnable;
export const isOn = (sw: Switches, s: Service): boolean => isSkill(s) && (sw[s.id] ?? defaultOn(s));
/** Les compétences que Sealy peut utiliser dans ce chat. */
export const chatSkills = (services: readonly Service[], sw: Switches): Service[] => services.filter((s) => isOn(sw, s));

/**
 * Ce que Sealy dit d'une compétence allumée qui ne tourne pas dans un navigateur : pourquoi, et la vraie façon de la
 * lancer dans OpenCode ou Claude Code (la commande `/sealy-run`, l'outil MCP `skill_run`), avec la ligne d'installation.
 */
export function skillHowTo(s: Service) {
  const file = s.id === "video-cut" ? "clip.mp4" : "your-file";
  return {
    skill: s.id,
    runsInThisBrowser: false,
    why: `${s.id} works on your own files and is paid from your own capped test wallet by your coding assistant, sealed end to end: nothing of it runs from this page, and nothing is pretended here.`,
    whatItDoes: s.description,
    priceUsdc: s.price_usdc,
    status: s.status,
    sealedMachineAdmittedNow: s.machine_ok,
    inOpenCodeOrClaudeCode: `/${BRAND.displayName.toLowerCase()}-run ${s.id} ${file} [what you want]`,
    mcpTool: `skill_run { "id": "${s.id}", "files": ["${file}"] }`,
    installEverythingOpenCode: oneShotCommand("opencode"),
    installEverythingClaudeCode: oneShotCommand("claude"),
    addThisSkill: s.install,
    commandLine: s.how,
    page: s.explorer_url,
  };
}
