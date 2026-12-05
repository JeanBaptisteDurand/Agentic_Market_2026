// Les flèches d'un schéma de l'accueil (6/12) : « Back » et « Next », au trait crème de Florent (comme les boutons des
// reçus). Leur état (éteint aux deux bouts) est posé par la scène, qui pilote aussi ← et → du clavier (src/lib/slides.ts).
export function SlideArrows({ label, onPrev, onNext }: { label: string; onPrev: () => void; onNext: () => void }) {
  return (
    <div className="slide-arrows" role="group" aria-label={`${label}, step by step`} data-front-free>
      <button type="button" className="slide-arrow" data-dir="prev" aria-label="Previous step" disabled onClick={onPrev}>
        <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
        <span>Back</span>
      </button>
      <button type="button" className="slide-arrow" data-dir="next" aria-label="Next step" onClick={onNext}>
        <span>Next</span>
        <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
      </button>
    </div>
  );
}

/** Pose l'état des deux flèches d'une scène (éteintes aux deux bouts). */
export function setArrows(root: HTMLElement, prev: boolean, next: boolean) {
  root.querySelectorAll<HTMLButtonElement>(".slide-arrow").forEach((b) => { b.disabled = b.dataset.dir === "prev" ? !prev : !next; });
}
