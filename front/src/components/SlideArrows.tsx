// Les flèches d'un schéma de l'accueil (6/12) : « Back » et « Next », au style de Florent (Back au trait crème, Next
// plein, comme les boutons crème de la page), le compteur « 3 / 11 » entre les deux (il suit aussi les pas joués
// seuls), et un indice : tant que le schéma avance seul (Florent, 6/12), « Plays by itself » et ce qui prend la main ;
// s'il attend le lecteur, « Scroll, Next or the arrows to step » (au téléphone : « Swipe or Next to step » ; 6/12, JB :
// la molette et le glissement font les pas, src/lib/steps.ts). L'indice se tait dès que le lecteur a pris la main.
// 6/12, bug « Back ne fait rien » (JB, une testeuse) : Back était écrit `disabled` dans le JSX puis rallumé à la main
// dans le DOM ; React lit ses propres props et jetait donc chaque clic sur Back. L'état vient maintenant du contrôle du
// schéma (src/lib/slides.ts, slideControl), rendu par React. RL-2 : éteinte, une flèche est `aria-disabled` (pas
// `disabled`), donc le focus du clavier reste sur elle au bout du schéma au lieu de tomber sur la page ; le contrôle
// ignore un pas impossible. RL-6 : leur nom est leur texte visible, « Back » et « Next ».
import { useSyncExternalStore } from "react";
import { arrowsState, slideHint, type SlideControl, type SlideView } from "@/lib/slides";

/** Au téléphone, la bulle de Sealy garde libre le bas de l'écran (data-bubble-floor, en px) : les flèches, et l'indice
 *  tant qu'il se montre. La scène l'applique à sa place de Sealy. */
export function bubbleFloor(v: SlideView): number {
  return slideHint(v) ? 96 : 62;
}

export function SlideArrows({ label, control }: { label: string; control: SlideControl }) {
  const v = useSyncExternalStore(control.subscribe, control.view, control.view);
  const on = v.step >= 0;
  const a = arrowsState(Math.max(0, v.step), v.count);
  const hint = slideHint(v);
  return (
    <div className="slide-arrows" role="group" aria-label={`${label}, step by step`} data-front-free data-on={on ? "1" : "0"}>
      <p className="slide-hint" hidden={!hint}>
        {hint === "auto" ? (
          <>
            <span className="hint-wide">Plays by itself · Scroll, Next or the arrows take over</span>
            <span className="hint-narrow">Plays by itself · Swipe or Next take over</span>
          </>
        ) : (
          <>
            <span className="hint-wide">Scroll, Next or the arrows to step</span>
            <span className="hint-narrow">Swipe or Next to step</span>
          </>
        )}
      </p>
      <div className="slide-row">
        <button type="button" className="slide-arrow" data-dir="prev" aria-disabled={!on || !a.prev} onClick={() => control.move(-1)}>
          <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
          <span>Back</span>
        </button>
        <span className="slide-count" aria-live="polite" aria-label={`Step ${Math.max(0, v.step) + 1} of ${v.count}`}>{Math.max(0, v.step) + 1} / {v.count}</span>
        <button type="button" className="slide-arrow" data-dir="next" aria-disabled={!on || !a.next} onClick={() => control.move(1)}>
          <span>Next</span>
          <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
        </button>
      </div>
    </div>
  );
}
