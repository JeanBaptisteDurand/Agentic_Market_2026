// La page Technologie (5/12, JB : « il manque peut-être une page Technologie, en gardant le style de Florent
// partout »). Mêmes verrous que le marché : l'eau tramée, la navigation partagée, les titres en pixels, les panneaux de
// verre ; le schéma reprend le vocabulaire de celui de l'accueil. Les chiffres et les identifiants sont lus dans
// l'indexeur (src/data/tech.ts), relus toutes les 30 s ; ?demo=1 montre les données d'exemple et le dit.
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { startClock } from "@/lib/clock";
import { prefersReduced } from "@/lib/utils";
import { startWater } from "@/components/Water";
import { SiteNav } from "@/components/SiteNav";
import { startPixelTitles } from "@/components/PixelTitle";
import { CommandBand } from "@/components/CommandBand";
import { TechBody } from "@/components/tech/TechBody";
import { readTech, type TechLive } from "@/data/tech";
import { DEMO } from "@/data/api";

declare global { interface Window { __frontReady?: boolean } }

export default function Technology() {
  const waterCv = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState<TechLive | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    startClock();
    const w = waterCv.current && new URLSearchParams(location.search).get("gl") !== "0" ? startWater(waterCv.current, { reduced: prefersReduced() }) : null;
    if (!w) document.documentElement.dataset.nowater = "1";
    const tick = () => w?.frame();
    gsap.ticker.add(tick);
    document.documentElement.dataset.phase = "proof";
    let stopPx = () => {};
    document.fonts.ready.then(() => { stopPx = startPixelTitles(); window.setTimeout(() => (window.__frontReady = true), 300); });
    return () => { gsap.ticker.remove(tick); w?.dispose(); stopPx(); };
  }, []);

  useEffect(() => {
    let alive = true;
    const mode = new URLSearchParams(location.search).get("api") ?? "";
    const load = () => readTech({ demo: DEMO, mode }).then((x) => {
      if (!alive) return;
      const none = !x.machines && !x.skills && !x.paid && !x.deployment;
      setFailed(none);
      setLive(none ? null : x);
    });
    if (mode !== "loading") void load();
    const id = window.setInterval(() => { if (!document.hidden && mode !== "loading") void load(); }, 30_000);
    return () => { alive = false; window.clearInterval(id); };
  }, []);

  return (
    <div className="page tech-page">
      <canvas ref={waterCv} className="water" aria-hidden="true" />
      <a className="skip" href="#tk-main">Skip to the content</a>
      <SiteNav page="technology" />
      <main id="tk-main" className="tk">
        <TechBody live={live} failed={failed} />
        <section className="tk-end" aria-labelledby="tk-end-h">
          <h2 id="tk-end-h" className="tk-h2" data-pixel>Try it</h2>
          <p className="ch-para tk-end-para">Run the trapped skill sealed from the <a href="/market">Market</a>, or install it for your own agent.</p>
          <CommandBand className="tk-command" />
        </section>
      </main>
    </div>
  );
}
