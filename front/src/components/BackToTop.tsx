// « Back to the top » (6/12, testeurs : « remonter depuis le bas est trop long ») : un vrai bouton, du style de
// Florent (encre pleine sur la feuille crème du pied de page), posé sous « Verify » là où il y avait un vide. Le focus
// passe d'abord au titre de l'accueil (un lecteur d'écran l'annonce, le clavier repart du haut), puis la page remonte :
// par le défilement verrouillé (un pas, doux), ou d'un coup en mouvement réduit. Sans dépendance au navigateur au
// chargement : les tests le rendent côté serveur et appellent goToTop avec un faux environnement.
import { Button } from "@/components/ui/button";

export type TopEnv = {
  /** le défilement verrouillé tourne (jamais en mouvement réduit) */
  stepsEnabled: boolean;
  toPart: (part: string) => void;
  /** remonte la page, en douceur ou d'un coup */
  scrollTop: (smooth: boolean) => void;
  reduced: boolean;
  focusTarget: { focus: (o?: FocusOptions) => void } | null;
};

export function goToTop(env: TopEnv) {
  env.focusTarget?.focus({ preventScroll: true });
  if (env.stepsEnabled) env.toPart("welcome");
  else env.scrollTop(!env.reduced);
}

export function BackToTop({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" variant="ink" size="md" className="to-top" onClick={onClick}>
      <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="M3 10.5 8 5.5l5 5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
      Back to the top
    </Button>
  );
}
