// Le nom du produit et la commande d'installation, au même endroit (une seule constante à changer le jour où le CLI
// est publié sur npm). Le nom vient de `BRAND` de `@am/sdk` (packages/sdk/src/brand.ts) : le front ne l'importe pas
// (il garderait viem et zod dans le paquet de la page), un test vérifie que les deux disent la même chose
// (test/brand.test.ts).
export const BRAND = { name: "sealcell", displayName: "Sealcell" } as const;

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

/** La phrase qui accompagne la commande tant que le CLI n'est pas publié (mêmes mots que le site d'exploration). */
export const UNPUBLISHED_NOTE = "Not published on npm yet: until it is, run it from a clone of the repository (its README says how).";
