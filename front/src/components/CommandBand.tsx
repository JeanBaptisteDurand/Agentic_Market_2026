// La bande de commande : du papier posé sur l'encre. Copié : « Copied » 1,6 s et le phoque lève la tête vers la bande.
// Tant que le CLI n'est pas publié sur npm, la commande se lance depuis un clone du dépôt : pas de bouton Copy (la
// ligne ne marche que dans le dépôt), et la note le dit sous la bande (src/lib/brand.ts, CLI_PUBLISHED).
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { motion, sealSay } from "@/components/Seal";
import { UnpublishedNote } from "@/components/Unpublished";
import { CLI_PUBLISHED, cliCommand } from "@/lib/brand";

export function CommandBand({ className = "" }: { className?: string }) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const command = cliCommand("init");
  const copy = async () => {
    try { await navigator.clipboard.writeText(command); } catch { /* le presse-papiers peut être refusé : le texte reste sélectionnable */ }
    setCopied(true);
    const r = ref.current?.getBoundingClientRect();
    if (r) motion.look(r.left + r.width / 2, r.top);
    sealSay("That connects Claude Code or OpenCode to a private model, paid per use.", 4200);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div className={`command-wrap ${className}`}>
      <div ref={ref} className={`command${CLI_PUBLISHED ? "" : " is-clone"}`} data-front-free>
        <code className="command-text"><span aria-hidden="true">$ </span>{command}</code>
        {CLI_PUBLISHED && (
          <Button variant="ink" size="icon" className="command-copy" onClick={copy} aria-live="polite">
            {copied ? "Copied" : "Copy"}
          </Button>
        )}
      </div>
      <UnpublishedNote className="note command-note" />
    </div>
  );
}
