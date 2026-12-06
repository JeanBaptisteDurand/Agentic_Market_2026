// La feuille à deux encres : une page claire et imprimée, le phoque nage d'une planche à l'autre.
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { startClock, applyScrollParam, lenis, params } from "@/lib/clock";
import { state, emit, subscribe } from "@/lib/store";
import { prefersReduced } from "@/lib/utils";
import { Seal, sealReady } from "@/components/Seal";
import { startWater, water } from "@/components/Water";
import { Welcome, Live, Proof, End } from "@/sections/Sections";
import { DemoScene } from "@/components/DemoScene";
import { HederaScene } from "@/components/HederaScene";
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
    // 6/12 : la barre répond à la souris : on la tire, un clic sur le rail y saute ; les arrêts suivent la position
    const rail = document.querySelector<HTMLElement>(".scrollbar");
    let drag: { y0: number; s0: number } | null = null;
    const jump = (y: number) => {
      const t = Math.max(0, Math.min(document.documentElement.scrollHeight - window.innerHeight, y));
      lenis?.scrollTo(t, { immediate: true, force: true });
      window.scrollTo(0, t);
      ScrollTrigger.update();
    };
    const perPx = () => { const H = document.documentElement.scrollHeight, h = window.innerHeight; return (H - h) / Math.max(1, h - (bar?.offsetHeight ?? 0)); };
    const onRailDown = (e: PointerEvent) => {
      // RL-4 : un doigt sur le bord d'une tablette n'est pas un clic sur la barre (elle est pour la souris)
      if (!rail || !bar || e.button !== 0 || e.pointerType === "touch") return;
      e.preventDefault();
      // RL-1 : un pas en cours s'arrête là (Lenis stoppé ne finit pas son animation, qui seule levait le verrou)
      steps.release();
      if (e.target !== bar) jump((e.clientY - bar.offsetHeight / 2) * perPx());
      drag = { y0: e.clientY, s0: window.scrollY };
      rail.setPointerCapture(e.pointerId);
      rail.dataset.drag = "1";
    };
    const onRailMove = (e: PointerEvent) => { if (drag) jump(drag.s0 + (e.clientY - drag.y0) * perPx()); };
    const onRailUp = () => { if (!drag || !rail) return; drag = null; delete rail.dataset.drag; steps.refresh(); };
    rail?.addEventListener("pointerdown", onRailDown);
    rail?.addEventListener("pointermove", onRailMove);
    rail?.addEventListener("pointerup", onRailUp);
    rail?.addEventListener("pointercancel", onRailUp);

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

      // en direct (2026-12-05) : la rangée de reçus ne capture plus le défilement de la page. Un seul arrêt ; la rangée
      // se parcourt d'elle-même (barre fine, boutons Older / Newer, Tab), sans retenir la page.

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

    return () => {
      stopSteps(); stopPixels(); document.removeEventListener("click", onClickSound); mm.revert(); triggers.forEach((t) => t.kill()); gsap.ticker.remove(wTick); gsap.ticker.remove(barTick); w?.dispose();
      rail?.removeEventListener("pointerdown", onRailDown); rail?.removeEventListener("pointermove", onRailMove); rail?.removeEventListener("pointerup", onRailUp); rail?.removeEventListener("pointercancel", onRailUp);
    };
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
        <HederaScene />
        {/* 5/12 : les trois arguments (l'IA privée, vos règles, le marché ouvert), avant les reçus */}
        <Args />
        <Live />
        <Proof />
        <End />
      </main>
    </div>
  );
}
