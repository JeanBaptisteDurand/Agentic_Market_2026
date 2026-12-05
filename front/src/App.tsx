// La feuille à deux encres : une page claire et imprimée, le phoque nage d'une planche à l'autre.
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { startClock, applyScrollParam, lenis, params } from "@/lib/clock";
import { state, emit, subscribe } from "@/lib/store";
import { prefersReduced } from "@/lib/utils";
import { Seal, sealReady } from "@/components/Seal";
import { startWater, water } from "@/components/Water";
import { Welcome, Live, Seal as SealPlanche, Proof, End } from "@/sections/Sections";
import { DemoScene } from "@/components/DemoScene";
import { Args } from "@/sections/Args";
import { SiteNav } from "@/components/SiteNav";
import { startSteps, steps } from "@/lib/steps";
import { sfx } from "@/lib/sound";
import { startPixelTitles } from "@/components/PixelTitle";

declare global { interface Window { __frontReady?: boolean } }

export default function App() {
  const waterCv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    startClock();
    const mm = gsap.matchMedia();
    const reduced = prefersReduced();

    // une seule eau pour toute la page, sur l'horloge GSAP
    const w = waterCv.current && params.get("gl") !== "0" ? startWater(waterCv.current, { reduced }) : null;
    if (!w) document.documentElement.dataset.nowater = "1";
    const wTick = () => w?.frame();
    gsap.ticker.add(wTick);
    // l'ascenseur maison (Oryzo) : une barre crème fine, proportionnelle à l'écran
    const bar = document.querySelector<HTMLElement>(".scrollbar span");
    const barTick = () => {
      if (!bar) return;
      const H = document.documentElement.scrollHeight, h = window.innerHeight;
      const k = h / H, p = window.scrollY / Math.max(1, H - h);
      bar.style.height = `${(k * 100).toFixed(2)}vh`;
      bar.style.top = `${(p * (1 - k) * 100).toFixed(2)}vh`;
    };
    gsap.ticker.add(barTick);

    // chapitre actif = celui qui tient le milieu de l'écran ; la houle change d'humeur par chapitre (Phantom :
    // une ambiance par phase, ici dans l'eau même)
    const sections = gsap.utils.toArray<HTMLElement>(".planche");
    const triggers = sections.map((s) =>
      ScrollTrigger.create({
        trigger: s,
        start: "top 50%",
        end: "bottom 50%",
        onToggle: (self) => {
          if (!self.isActive || state.demoOpen) return;
          state.active = s.dataset.phase!;
          if (document.documentElement.dataset.phase !== "evil") document.documentElement.dataset.phase = state.active;
          gsap.to(water, { swell: parseFloat(s.dataset.swell || "1"), duration: 1.2, ease: "power2.out", overwrite: "auto" });
          emit();
        },
      }),
    );

    // texte révélé mot à mot au défilement (Oryzo) : les mots partent lisibles en encre douce et s'allument
    gsap.utils.toArray<HTMLElement>(".reveal-words").forEach((p) => {
      const ws = Array.from(p.querySelectorAll<HTMLElement>(".rw"));
      if (reduced) { ws.forEach((x) => (x.dataset.on = "1")); return; }
      const ch = p.closest<HTMLElement>(".chapter");
      const inStage = !!p.closest(".stage") && window.innerWidth > 760;
      ScrollTrigger.create({
        trigger: inStage && ch ? ch : p, start: inStage ? "top 55%" : "top 88%", end: inStage ? "top -25%" : "bottom 52%",
        onUpdate: (self) => { const n = Math.round(self.progress * ws.length); ws.forEach((x, i) => { const on = i < n ? "1" : "0"; if (x.dataset.on !== on) x.dataset.on = on; }); },
        onRefresh: (self) => { const n = Math.round(self.progress * ws.length); ws.forEach((x, i) => (x.dataset.on = i < n ? "1" : "0")); },
      });
    });

    mm.add("(prefers-reduced-motion: no-preference)", () => {
      // titres : montée en largeur (wdth 66 à 86) derrière leur ligne de base, une fois
      gsap.utils.toArray<HTMLElement>(".reveal-h").forEach((h) => {
        ScrollTrigger.create({ trigger: h, start: "top 85%", once: true, onEnter: () => {
          gsap.fromTo(h, { "--wdth": 66, yPercent: 26, clipPath: "inset(0 0 26% 0)" }, { "--wdth": 86, yPercent: 0, clipPath: "inset(0 0 -10% 0)", duration: 0.7, ease: "expo.out", clearProps: "clipPath" });
        } });
      });

      // passages de chapitre (Oryzo) : le titre et le paragraphe entrent en glissant, restent pendant que Sealy pose,
      // puis sortent en glissant quand le chapitre suivant arrive
      if (window.innerWidth > 760) gsap.utils.toArray<HTMLElement>(".chapter").forEach((ch) => {
        const parts = ch.querySelectorAll<HTMLElement>(".stage > .ch-left, .stage > .ch-right, .stage > .ch-note, .stage > .hero, .stage > .continue, .stage > .versus, .stage > .live-intro, .stage > .verify, .stage > .arg");
        if (!parts.length) return;
        if (!ch.classList.contains("c-welcome")) {
          gsap.fromTo(parts, { y: 60, opacity: 0 }, { y: 0, opacity: 1, ease: "power2.out", stagger: 0.04, scrollTrigger: { trigger: ch, start: "top 75%", end: "top 15%", scrub: 0.4 } });
        }
        if (!ch.classList.contains("c-end")) {
          gsap.to(parts, { y: -70, opacity: 0, ease: "power2.in", immediateRender: false, scrollTrigger: { trigger: ch, start: "bottom 95%", end: "bottom 55%", scrub: 0.4 } });
        }
      });

      // titres de partie (dixième tour) : ils arrivent en flottant vers la gauche, puis restent en haut à gauche pendant
      // toute la partie ; ils s'en vont avec elle. Le titre du hero ne bouge pas. Au téléphone ils collent sous la
      // navigation (CSS sticky).
      if (window.innerWidth > 760) gsap.utils.toArray<HTMLElement>(".chapter").forEach((ch) => {
        const t = ch.querySelector<HTMLElement>(".lock-title");
        if (!t) return;
        gsap.fromTo(t, { x: () => window.innerWidth * 0.5, opacity: 0 }, { x: 0, opacity: 1, ease: "power3.out", immediateRender: true,
          scrollTrigger: { trigger: ch, start: "top 90%", end: "top 10%", scrub: 0.5, invalidateOnRefresh: true } });
        gsap.to(t, { y: -40, opacity: 0, ease: "power2.in", immediateRender: false, scrollTrigger: { trigger: ch, start: "bottom 70%", end: "bottom 35%", scrub: 0.4 } });
      });

      // We seal : « They detect. » est barré, la porte descend sur la feuille et le sceau tombe
      const tk = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
      const vs = document.querySelector<HTMLElement>(".c-seal");
      if (vs) {
        gsap.timeline({ scrollTrigger: { trigger: vs, start: "top 40%", end: "top -40%", scrub: 0.5 } })
          .fromTo(".vs-strike", { scaleX: 0 }, { scaleX: 1, duration: 1, ease: "power2.inOut" }, 0)
          .fromTo(".vs-detect .vs-big", { color: tk("--c-cream") }, { color: tk("--c-paper-soft"), duration: 1 }, 0)
          .fromTo(".vs-door", { scaleY: 0, transformOrigin: "50% 0%" }, { scaleY: 1, duration: 0.8, ease: "power2.inOut" }, 0.7)
          .fromTo(".vs-stamp", { scale: 2.4, opacity: 0, transformOrigin: "50% 50%" }, { scale: 1, opacity: 1, duration: 0.4, ease: "power4.out" }, 1.4)
          .fromTo(".vs-seal .vs-big", { color: tk("--c-paper-soft") }, { color: tk("--c-cream"), duration: 0.5 }, 1.2);
      }

      // vérifier : la loupe passe sur le chiffre et s'arrête sur le zéro
      const vf = document.querySelector<HTMLElement>(".c-proof");
      const lens = document.querySelector<HTMLElement>(".lens");
      const fig = document.querySelector<HTMLElement>(".c-proof .figure");
      if (vf && lens && fig) {
        gsap.fromTo(lens, { x: () => fig.offsetWidth * 0.5 }, { x: 0, ease: "power2.inOut", immediateRender: true,
          scrollTrigger: { trigger: vf, start: "top 60%", end: "top -30%", scrub: 0.6, invalidateOnRefresh: true } });
      }

      // profondeur : le mot du fond descend lentement, le mot de devant remonte (parallaxe en plusieurs plans)
      gsap.utils.toArray<HTMLElement>(".depth-back").forEach((el) => {
        gsap.fromTo(el, { yPercent: 18 }, { yPercent: -18, ease: "none", scrollTrigger: { trigger: el.closest(".chapter"), start: "top bottom", end: "bottom top", scrub: true } });
      });
      gsap.utils.toArray<HTMLElement>(".depth-front").forEach((el) => {
        gsap.fromTo(el, { yPercent: 60, xPercent: 8 }, { yPercent: -50, xPercent: -6, ease: "none", scrollTrigger: { trigger: el.closest(".chapter"), start: "top bottom", end: "bottom top", scrub: true } });
      });

      // feuilles crème : elles entrent par un masque qui monte, et la réparation passe par nuances (Phantom)
      const tok = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
      gsap.utils.toArray<HTMLElement>(".sheet:not(.arg-sheet)").forEach((sh) => {
        gsap.fromTo(sh, { clipPath: "inset(18% 0% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", ease: "power2.out", scrollTrigger: { trigger: sh, start: "top 95%", end: "top 45%", scrub: 0.4 } });
      });
      // les feuilles des arguments sont dans une scène collante : leur masque suit l'arrivée du chapitre, pas la feuille
      if (window.innerWidth > 760) gsap.utils.toArray<HTMLElement>(".c-arg").forEach((ch) => {
        const sh = ch.querySelector<HTMLElement>(".arg-sheet");
        const fig = ch.querySelectorAll<SVGPathElement>(".arg-schema path");
        if (sh) gsap.fromTo(sh, { clipPath: "inset(30% 0% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", ease: "power2.out", scrollTrigger: { trigger: ch, start: "top 60%", end: "top 0%", scrub: 0.4 } });
        // le schéma se trace : chaque trait apparaît de gauche à droite (un masque, ses tirets restent les siens)
        if (fig.length) gsap.fromTo(ch.querySelector(".arg-schema"), { clipPath: "inset(0% 100% 0% 0%)" }, { clipPath: "inset(0% 0% 0% 0%)", ease: "power1.inOut", scrollTrigger: { trigger: ch, start: "top 55%", end: "top 5%", scrub: 0.5 } });
      });
      const rep = document.querySelector<HTMLElement>(".repair-sheet");
      if (rep) {
        gsap.timeline({ scrollTrigger: { trigger: rep, start: "top 80%", end: "bottom 20%", scrub: 0.6 } })
          .fromTo(rep, { "--paper": tok("--c-cream") }, { "--paper": tok("--c-sand"), ease: "none", duration: 1 })
          .to(rep, { "--paper": tok("--c-cold"), ease: "none", duration: 1 });
      }

      // en direct : la rangée de reçus défile de côté pendant le chapitre et se déforme avec la vitesse (DialKit,
      // analyse § 7 : écrasement 0,15, élargissement 0,12, seuil 0,05)
      const track = document.querySelector<HTMLElement>(".receipts");
      const live = document.querySelector<HTMLElement>(".c-live");
      if (track && live && window.innerWidth > 760) {
        const dist = () => Math.max(0, track.scrollWidth - track.clientWidth);
        const d = { v: 0 };
        const setSk = gsap.quickSetter(track, "skewX", "deg");
        const slide = gsap.to(track, {
          x: () => -dist(), ease: "none",
          scrollTrigger: {
            trigger: live, start: "top 60%", end: "bottom 40%", scrub: 0.4, invalidateOnRefresh: true,
            onUpdate: (self) => { const raw = gsap.utils.clamp(-1, 1, self.getVelocity() / 3000); d.v += ((Math.abs(raw) < 0.05 ? 0 : raw) - d.v) * 0.25; },
          },
        });
        // au clavier : un reçu qui prend le focus hors de l'écran amène la page à la position où la rangée le montre
        // (après le défilement natif du navigateur, qui ne sait pas que la rangée glisse)
        const reveal = (card: HTMLElement) => {
          const st = slide.scrollTrigger;
          if (!st) return;
          const r = card.getBoundingClientRect();
          if (r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight) return;
          const p = gsap.utils.clamp(0, 1, (card.offsetLeft - window.innerWidth * 0.08) / Math.max(1, dist()));
          // la scène est collante : on reste dans la course où la rangée est à l'écran
          const top = live.getBoundingClientRect().top + window.scrollY;
          const y = gsap.utils.clamp(top, top + live.offsetHeight - window.innerHeight, st.start + p * (st.end - st.start));
          window.scrollTo(0, y);
        };
        track.addEventListener("focusin", (e) => {
          const card = (e.target as HTMLElement).closest<HTMLElement>(".receipt");
          if (card) requestAnimationFrame(() => requestAnimationFrame(() => reveal(card)));
        });
        gsap.ticker.add(() => {
          d.v *= 0.9;
          const a = Math.abs(d.v);
          track.style.setProperty("--stx", (1 + 0.12 * a).toFixed(3));
          track.style.setProperty("--sty", (1 - 0.15 * a).toFixed(3));
          setSk(-d.v * 6);
        });
      }

      // preuve : le cadre crème s'ouvre du trapèze au plein cadre puis se resserre (Clay Boan, bords inclinés de
      // 3°, côtés rentrés de 30 à 120 px), le contenu en parallaxe, et le chiffre passe du flou au net (Resend)
      const proof = document.querySelector<HTMLElement>(".c-proof");
      const frame = document.querySelector<HTMLElement>(".proof-frame");
      if (proof && frame) {
        const shape = (p: number) => {
          const open = p < 0.4 ? 1 - gsap.parseEase("power2.out")(p / 0.4) : p > 0.7 ? -gsap.parseEase("power2.in")((p - 0.7) / 0.3) : 0;
          const a = Math.abs(open);
          const side = Math.min(120, Math.max(30, window.innerWidth * 0.06)) * a;
          const tilt = Math.tan((3 * Math.PI) / 180) * frame.offsetWidth * a;
          const up = open >= 0;
          frame.style.clipPath = `polygon(${side.toFixed(1)}px ${(up ? tilt : 0).toFixed(1)}px, calc(100% - ${side.toFixed(1)}px) ${(up ? 0 : tilt).toFixed(1)}px, calc(100% - ${(side * 0.6).toFixed(1)}px) calc(100% - ${(up ? tilt : 0).toFixed(1)}px), ${(side * 0.6).toFixed(1)}px calc(100% - ${(up ? 0 : tilt).toFixed(1)}px))`;
        };
        ScrollTrigger.create({ trigger: proof, start: "top bottom", end: "bottom top", onUpdate: (self) => shape(self.progress), onRefresh: (self) => shape(self.progress) });
        gsap.fromTo(frame.querySelector(".proof-inner"), { yPercent: 6 }, { yPercent: -6, ease: "none", scrollTrigger: { trigger: proof, start: "top bottom", end: "bottom top", scrub: true } });
        gsap.fromTo(frame.querySelectorAll(".figure, .proof-unit"), { filter: "blur(18px)", scale: 1.04 }, { filter: "blur(0px)", scale: 1, ease: "power2.out", scrollTrigger: { trigger: proof, start: "top 80%", end: "top 10%", scrub: 0.5 } });
      }
    });

    // prêt : polices, Sealy surfacé (l'arrivée), puis la position figée de ?s=
    let stopSteps = () => {}, stopPixels = () => {};
    // un petit bruit à chaque bouton (douzième retour) ; Install a le sien
    const onClickSound = (e: MouseEvent) => { const b = (e.target as HTMLElement).closest(".btn, button, .nav-links a"); if (b && !b.classList.contains("install-button") && !b.classList.contains("sound-toggle")) sfx.click(); };
    document.addEventListener("click", onClickSound);
    // le titre du hero se construit en pixels dès que sa police est là, sans attendre Sealy
    document.fonts.ready.then(() => { stopPixels = startPixelTitles(); });
    Promise.all([document.fonts.ready, sealReady]).then(() => {
      ScrollTrigger.refresh();
      applyScrollParam();
      stopSteps = startSteps();
      // une ancre venue d'une autre page (/#demo depuis le marché) : le premier pas de sa partie
      const h = location.hash.slice(1);
      if (h && document.getElementById(h)) window.setTimeout(() => steps.enabled ? steps.toPart(h) : document.getElementById(h)!.scrollIntoView(), 60);
      requestAnimationFrame(() => {
        triggers.forEach((t) => t.isActive && t.vars.onToggle?.(t));
        window.setTimeout(() => (window.__frontReady = true), 300);
      });
    });

    return () => { stopSteps(); stopPixels(); document.removeEventListener("click", onClickSound); mm.revert(); triggers.forEach((t) => t.kill()); gsap.ticker.remove(wTick); gsap.ticker.remove(barTick); w?.dispose(); };
  }, []);

  return (
    <div className="page">
      <canvas ref={waterCv} className="water" aria-hidden="true" />
      <div className="scrollbar" aria-hidden="true"><span /></div>
      <a className="skip" href="#demo">Skip to the demo</a>
      <SiteNav page="landing" />
      {/* Sealy tôt dans l'ordre du clavier : c'est le guide de la page */}
      <Seal />
      <main>
        <Welcome />
        <DemoScene />
        <SealPlanche />
        {/* 5/12 : les trois arguments (l'IA privée, vos règles, le marché ouvert), avant les reçus */}
        <Args />
        <Live />
        <Proof />
        <End />
      </main>
    </div>
  );
}
