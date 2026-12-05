// Le nom du produit et la commande d'installation, au même endroit (une seule constante à changer le jour où le CLI
// est publié sur npm). Le nom vient de `BRAND` de `@am/sdk` (packages/sdk/src/brand.ts) : le front ne l'importe pas
// (il garderait viem et zod dans le paquet de la page), un test vérifie que les deux disent la même chose
// (test/brand.test.ts).
export const BRAND = { name: "sealcell", displayName: "Sealy" } as const;

/** Le dépôt public : tant que le CLI n'est pas sur npm, on le lance depuis un clone (son README dit comment). */
export const REPO_URL = "https://github.com/JeanBaptisteDurand/Agentic_Market_2026";

/**
 * Le CLI est-il publié sur npm ? Non (5/12). Le passer à `true` avec la version exacte publiée dans `CLI_VERSION` :
 * les commandes deviennent `npx sealcell@x.y.z …` et le bouton Copy revient. Jamais `npx sealcell` sans version :
 * le nom npm n'est pas à nous, celui qui le publierait le premier tournerait chez chaque visiteur (red team, S8-2).
 */
export const CLI_PUBLISHED = false;
export const CLI_VERSION: string | null = null;

/** Le point d'entrée du CLI dans un clone du dépôt. */
export const CLI_FROM_CLONE = "packages/cli/src/cli.ts";

/** La version publiée exacte, ou null (pas publiée, ou pas de version exacte). */
export function cliRelease(published: boolean = CLI_PUBLISHED, version: string | null = CLI_VERSION): string | null {
  return published && version !== null && /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/.test(version) ? version : null;
}

/** Une commande du CLI telle que le site la montre : depuis un clone tant qu'il n'est pas publié, à version exacte ensuite. */
export function cliCommand(args: string, version: string | null = cliRelease()): string {
  return version === null ? `node ${CLI_FROM_CLONE} ${args}` : `npx ${BRAND.name}@${version} ${args}`;
}

/** La phrase qui accompagne une commande du CLI tant qu'il n'est pas publié (le Market, les compétences). */
export const UNPUBLISHED_NOTE = "Not published on npm yet: until it is, run it from a clone of the repository (Node 22.18+). The one-line install is in its README.";

/**
 * L'installation en une ligne (5/12, JB : « depuis le site, la commande d'installation en one shot, OpenCode et Claude
 * Code »). Les deux lignes ont été vérifiées depuis un clone neuf (docs/ai/journal/2026-12-05-oneshot.md) :
 * `--filter @am/cli...` installe le CLI et ce qu'il importe, au lockfile près ; pnpm est épinglé à la version du
 * `packageManager` du dépôt (un test le vérifie) ; Node 22.18 au moins (`engines`, il lance le TypeScript tel quel).
 */
export const PNPM = { version: "10.26.2" } as const;

/** The hosted installer (front/public/install.sh): it clones the repository, installs the CLI, runs init and starts the assistant. */
export const INSTALLER_URL = "https://sealy-ia-harness.xyz/install.sh";
export const NODE_MIN = "22.18";

/** Les deux assistants : l'identifiant est la sous-commande du CLI. */
export const ASSISTANTS = [
  { id: "opencode", label: "OpenCode" },
  { id: "claude", label: "Claude Code" },
] as const;
export type AssistantId = (typeof ASSISTANTS)[number]["id"];

/** La section du README qui détaille la ligne, pas à pas. */
export const ONE_SHOT_DOCS_URL = `${REPO_URL}#how-to-try-it`;

/**
 * La ligne qui installe tout et lance l'assistant : depuis un clone neuf tant que le CLI n'est pas publié ; ensuite
 * `npx sealcell@x.y.z init && npx sealcell@x.y.z opencode` (version exacte, jamais un nom nu).
 */
export function oneShotCommand(assistant: AssistantId, version: string | null = cliRelease()): string {
  if (version !== null) return `${cliCommand("init", version)} && ${cliCommand(assistant, version)}`;
  return assistant === "opencode" ? `curl -fsSL ${INSTALLER_URL} | sh` : `curl -fsSL ${INSTALLER_URL} | sh -s -- ${assistant}`;
}

/** La note sous les deux lignes tant que le CLI n'est pas publié (mêmes mots que le site d'exploration). */
export const ONE_SHOT_NOTE = `One line installs everything: the CLI in ~/.sealy/app, two wallets with test money from our faucet, the AI gateway checked on Hedera, then the assistant through the sealed bridge. Git and Node ${NODE_MIN}+ needed; the Claude Code line also installs the panel module. Read the script at /install.sh first; step by step: How to try it.`;
