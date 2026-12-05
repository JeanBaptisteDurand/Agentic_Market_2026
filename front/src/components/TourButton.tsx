// Le bouton « Tour » de l'en-tête du marché, et le départ seul de la visite à la première visite (Tour.ts) : on
// attend que les deux colonnes aient fini de lire l'indexeur (leur data-state quitte « loading »), pour que les
// rangées dont parle la visite soient là, puis on laisse Sealy dire bonjour.
import { useEffect, useRef } from "react";
import { shouldAutoStart, startTour, stopTour, tourSeen } from "@/components/Tour";

const loaded = () => {
  const cols = document.querySelectorAll<HTMLElement>('[data-tour="agents"], [data-tour="services"]');
  return cols.length > 0 && Array.from(cols).every((c) => c.dataset.state !== "loading");
};

export function TourButton() {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!shouldAutoStart(location.search, tourSeen())) return () => stopTour();
    let t = 0;
    const t0 = performance.now();
    const wait = () => {
      // dix secondes au plus : la visite part avec ce qui est là (une étape sans élément est sautée)
      if (loaded() || performance.now() - t0 > 10_000) t = window.setTimeout(() => startTour(ref.current), 900);
      else t = window.setTimeout(wait, 200);
    };
    wait();
    return () => { window.clearTimeout(t); stopTour(); };
  }, []);
  return (
    <button ref={ref} type="button" className="btn btn-line btn-md mk-tour" data-tour-button onClick={() => startTour(ref.current)} title="A guided tour of this page">
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" shapeRendering="crispEdges">
        <path d="M5 2h6v2H5zM3 4h2v2H3zM11 4h2v4h-2zM9 8h2v2H9zM7 10h2v2H7zM7 13h2v2H7z" fill="currentColor" />
      </svg>
      Tour
    </button>
  );
}
