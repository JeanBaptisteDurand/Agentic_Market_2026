// « SCROLL TO CONTINUE » avec un chevron dans un cercle pointillé (Oryzo, bas de chaque écran). À part, sans
// navigateur au chargement : les chapitres d'arguments (Args.tsx) le rendent aussi côté serveur dans les tests.
export function Continue() {
  return (
    <p className="continue" aria-hidden="true" data-front-free>
      <span className="continue-ring"><svg viewBox="0 0 12 12" width="12" height="12"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></span>
      Scroll to continue
    </p>
  );
}
