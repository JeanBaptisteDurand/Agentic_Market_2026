// La bande de commande : du papier posé sur l'encre. Copié : « Copied » 1,6 s et le phoque lève la tête vers la bande.
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { motion, sealSay } from "@/components/Seal";

export function CommandBand({ className = "" }: { className?: string }) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText("npx claudus init"); } catch { /* le presse-papiers peut être refusé : le texte reste sélectionnable */ }
    setCopied(true);
    const r = ref.current?.getBoundingClientRect();
    if (r) motion.look(r.left + r.width / 2, r.top);
    sealSay("That connects Claude Code or OpenCode to a private model, paid per use.", 4200);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div ref={ref} className={`command ${className}`} data-front-free>
      <code className="command-text"><span aria-hidden="true">$ </span>npx claudus init</code>
      <Button variant="ink" size="icon" className="command-copy" onClick={copy} aria-live="polite">
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
