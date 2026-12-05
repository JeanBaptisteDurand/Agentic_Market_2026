// La phrase sous une commande du CLI tant qu'il n'est pas publié sur npm (mêmes mots que l'explorateur,
// web/src/pages/Home.tsx), avec le lien du dépôt. Rien quand il est publié.
import { CLI_PUBLISHED, REPO_URL } from "@/lib/brand";

export function UnpublishedNote({ className = "" }: { className?: string }) {
  if (CLI_PUBLISHED) return null;
  return (
    <p className={className}>
      Not published on npm yet: until it is, run it from a clone of <a href={REPO_URL} target="_blank" rel="noreferrer">the repository</a> (its README says how).
    </p>
  );
}
