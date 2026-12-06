// Les phrases sous les commandes du CLI, qui tourne depuis un clone du dépôt (l'installeur le fait), avec le lien du
// dépôt. Rien quand le CLI est publié. 6/12 (JB) : on ne parle plus de npm sur le site. `UnpublishedNote` : sous une commande seule (le Market, une compétence). `OneShotNote` : sous les deux lignes
// d'installation (la bande de commande), avec le lien vers la section du README qui les détaille.
import { CLI_PUBLISHED, NODE_MIN, ONE_SHOT_DOCS_URL, REPO_URL } from "@/lib/brand";

export function UnpublishedNote({ className = "" }: { className?: string }) {
  if (CLI_PUBLISHED) return null;
  return (
    <p className={className}>
      Runs from a clone of <a href={REPO_URL} target="_blank" rel="noreferrer">the repository</a> (git and Node {NODE_MIN}+): the one-line install makes it for you, and its README has every step.
    </p>
  );
}

export function OneShotNote({ className = "", short = false }: { className?: string; short?: boolean }) {
  if (CLI_PUBLISHED) return null;
  // en bas de page, la note tient sur une ligne (6/12 : à 720 px de haut, la note entière sortait de l'écran) ; le détail
  // reste sous la commande du haut et dans le guide
  if (short) return <p className={className}>Step by step: <a href={ONE_SHOT_DOCS_URL} target="_blank" rel="noreferrer">How to try it</a>.</p>;
  return (
    <p className={className}>
      Git and Node {NODE_MIN}+ needed: the line clones the repository into ~/.sealy/app. The Claude Code line also installs the panel module when the <code>claude</code> command is there. Step by step:{" "}
      <a href={ONE_SHOT_DOCS_URL} target="_blank" rel="noreferrer">How to try it</a>.
    </p>
  );
}
