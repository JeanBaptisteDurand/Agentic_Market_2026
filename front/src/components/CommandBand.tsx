// La bande de commande : du papier posé sur l'encre. Deux onglets, « OpenCode » et « Claude Code » : chacun montre la
// ligne qui installe tout depuis un clone neuf et lance l'assistant (src/lib/brand.ts, oneShotCommand). Elles marchent
// telles quelles, d'où le bouton Copy : « Copied » 1,6 s et le phoque lève la tête vers la bande. La ligne est longue :
// elle passe à la ligne dans la bande, sans jamais déborder de la page. Sous la bande, la note et le lien du README.
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { motion, sealSay } from "@/components/Seal";
import { OneShotNote } from "@/components/Unpublished";
import { ASSISTANTS, CLI_PUBLISHED, oneShotCommand, type AssistantId } from "@/lib/brand";

const SAY: Record<AssistantId, string> = {
  opencode: "One line: it installs, takes a test credit, and opens OpenCode on a private model.",
  claude: "One line: it installs, takes a test credit, and opens Claude Code on a private model.",
};

export function CommandBand({ className = "", shortNote = false }: { className?: string; shortNote?: boolean }) {
  const [assistant, setAssistant] = useState<AssistantId>("opencode");
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const id = useId();
  const command = oneShotCommand(assistant);
  const label = ASSISTANTS.find((a) => a.id === assistant)?.label ?? "";
  const copy = async () => {
    try { await navigator.clipboard.writeText(command); } catch { /* le presse-papiers peut être refusé : le texte reste sélectionnable */ }
    setCopied(true);
    const r = ref.current?.getBoundingClientRect();
    if (r) motion.look(r.left + r.width / 2, r.top);
    sealSay(SAY[assistant], 4200);
    window.setTimeout(() => setCopied(false), 1600);
  };
  // les onglets au clavier : flèches gauche et droite, Début et Fin (motif « tabs » de l'ARIA)
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const i = ASSISTANTS.findIndex((a) => a.id === assistant);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: ASSISTANTS.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const j = (next + ASSISTANTS.length) % ASSISTANTS.length;
    setAssistant(ASSISTANTS[j]!.id);
    setCopied(false);
    tabs.current[j]?.focus();
  };
  return (
    <div className={`command-wrap ${className}`}>
      <div role="tablist" aria-label="Your coding assistant" className="flex gap-6" onKeyDown={onKey}>
        {ASSISTANTS.map((a, i) => (
          <button
            key={a.id}
            ref={(el) => { tabs.current[i] = el; }}
            role="tab"
            id={`${id}-tab-${a.id}`}
            aria-selected={a.id === assistant}
            aria-controls={`${id}-panel`}
            tabIndex={a.id === assistant ? 0 : -1}
            onClick={() => { setAssistant(a.id); setCopied(false); }}
            className="cmd-tab h-11 cursor-pointer border-0 border-b-2 border-solid border-transparent bg-transparent p-0 font-mono text-[15px] text-[var(--c-paper-soft)] aria-selected:border-[var(--c-cream)] aria-selected:text-[var(--c-cream)]"
          >
            {a.label}
          </button>
        ))}
      </div>
      <div ref={ref} id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${assistant}`} className="command mt-2" data-front-free>
        <code className="block min-w-0 flex-1 px-5 py-3 font-mono text-[15px] leading-[1.5] whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span aria-hidden="true">$ </span>{command}
        </code>
        <Button variant="ink" size="icon" className="command-copy" onClick={copy} aria-live="polite" aria-label={copied ? "Copied" : `Copy the ${label} line`}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {CLI_PUBLISHED ? null : <OneShotNote className="note command-note" short={shortNote} />}
    </div>
  );
}
