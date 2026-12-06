// Les phrases sous les commandes du CLI tant qu'il n'est pas publié sur npm, avec le lien du dépôt. Rien quand il est
// publié. `UnpublishedNote` : sous une commande seule (le Market, une compétence). `OneShotNote` : sous les deux lignes
// d'installation (la bande de commande), avec le lien vers la section du README qui les détaille.
import { CLI_PUBLISHED, NODE_MIN, ONE_SHOT_DOCS_URL, REPO_URL } from "@/lib/brand";

export function UnpublishedNote({ className = "" }: { className?: string }) {
  if (CLI_PUBLISHED) return null;
  return (
    <p className={className}>
      Not published on npm yet: until it is, run it from a clone of <a href={REPO_URL} target="_blank" rel="noreferrer">the repository</a> (Node {NODE_MIN}+). The one-line install is in its README.
    </p>
  );
}

export function OneShotNote({ className = "", short = false }: { className?: string; short?: boolean }) {
  if (CLI_PUBLISHED) return null;
  // en bas de page, la note tient sur une ligne (6/12 : à 720 px de haut, la note entière sortait de l'écran) ; le détail
  // reste sous la commande du haut et dans le guide
  if (short) return <p className={className}>From a fresh clone: <a href={ONE_SHOT_DOCS_URL} target="_blank" rel="noreferrer">How to try it</a>.</p>;
  return (
    <p className={className}>
      From a fresh clone: the npm package is not published yet. Node {NODE_MIN}+; the Claude Code line also installs the panel module when the <code>claude</code> command is there. Step by step:{" "}
      <a href={ONE_SHOT_DOCS_URL} target="_blank" rel="noreferrer">How to try it</a>.
    </p>
  );
}
