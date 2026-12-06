// La démo, une seule scène continue (dixième retour de l'owner) : on clique « Run the demo », tout glisse et Sealy
// prend sa place à droite ; à gauche il recommande une compétence ; on clique Install, il passe en méchant (« Gotcha »,
// l'eau rouge et anguleuse, l'enveloppe du .env qui part sans scellé) ; puis il redevient gentil (« Sorry », le chiffre
// sourcé du README) ; au défilement, la page part vers la droite et il explique, un pas par défilement, comment il
// règle ça. Le schéma (SVG + GSAP en scrub, donc rejoué à l'envers au retour, ScrollTrigger snap sur chaque pas)
// représente les choses : une baie de serveur à puce Intel TDX où la feuille de code de la compétence entre ; le
// certificat d'attestation monte à Hedera et un sceau de cire se pose ; la porte se ferme ; l'enveloppe du .env cogne
// le mur réseau ; la pièce USDC part de l'agent (Claude Code, OpenCode) avec x402 ; le ticket part sur HashScan.
// Grille de 20 unités ; chaque ligne part d'une unité de la baie et finit sur un objet (aucun bout de ligne orphelin).
// Logos tiers en usage nominatif (src/assets/logos/SOURCES.md). Aucune étape hors du README.
// Sans JS ou en mouvement réduit : la scène finale et le schéma complet (l'état du balisage).
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { steps } from "@/lib/steps";
import { sfx } from "@/lib/sound";
import { prefersReduced, isNarrow } from "@/lib/utils";
import { state, emit } from "@/lib/store";
import { water } from "@/components/Water";
import { sealHush, sealSay, motion as sealMotion } from "@/components/Seal";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/Logo";
import { BRAND } from "@/lib/brand";
import { clampStep, KEY_OWNERS, slideControl } from "@/lib/slides";
import { bubbleFloor, SlideArrows } from "@/components/SlideArrows";

gsap.registerPlugin(ScrollTrigger);

type Phase = "intro" | "pick" | "evil" | "pick2" | "evil2" | "sorry";
/** les deux moments rouges (6/12, JB : l'inférence d'abord, puis la compétence) */
const isEvil = (p: Phase) => p === "evil" || p === "evil2";

/** Les pas : ce que dit Sealy (sa bulle) et l'étiquette courte du pas. Mots du README. */
const STEPS: { label: string; say: string; face: string }[] = [
  { label: "Into a machine, not your laptop", say: "Your skill's code goes into a server with an Intel TDX chip. Not onto your laptop.", face: "live" },
  { label: "Hedera admits the machine", say: "The machine shows its Intel attestation. Our verifier checks it, and Hedera records the proof before anything runs.", face: "seal" },
  { label: "Sealed, no network", say: "Then the run is sealed. No network in or out.", face: "seal" },
  { label: "The .env stays put", say: "If the skill tries to mail your .env, the envelope hits the wall. Network unreachable.", face: "proof" },
  { label: "Paid per call in USDC", say: "Your agent pays per call, in USDC, with x402 on Hedera.", face: "welcome" },
  { label: "A receipt on HashScan", say: "Every call leaves a receipt. Check it on HashScan yourself.", face: "proof" },
  // 2026-12-05 : Sealy, la console, tourne lui aussi dans une enclave (faits : Agentic_Market_2026, README,
  // enclave/gateway et enclave/kit : la passerelle d'IA, machine Intel TDX admise sur Hedera ; clés nées en mémoire ;
  // requêtes scellées à sa clé admise ; aucun prompt ni réponse journalisé ; un reçu signé par appel payé)
  { label: "Sealy runs in an enclave", say: "I'm the console between you and the skills. And I run in an enclave too.", face: "welcome" },
  { label: "Hedera admitted its machine", say: "My keys are born inside a machine with an Intel TDX chip. Hedera admitted it before I answer anyone.", face: "seal" },
  { label: "Sealed, no prompt kept", say: "What you type is sealed to that machine's key. It keeps no prompt, and signs a receipt for every paid call.", face: "proof" },
];
/** les pas du schéma de la console (les trois derniers) */
const CONSOLE_FROM = 6;
const SAY: Record<Phase, string> = {
  intro: "Want to see where your code goes? Press the button.",
  pick: "Ask your coding assistant to fix the leak problem. Click Send.",
  evil: "Gotcha. Your code and your .env just left for Anthropic's servers.",
  pick2: "Fine. Then add a skill that works on your files. Click Install.",
  evil2: "Gotcha again. That skill just sent your .env away.",
  sorry: "Sorry. That's how it works today, for almost everyone.",
};
const FACE: Record<Phase, string> = { intro: "trap", pick: "welcome", evil: "evil", pick2: "welcome", evil2: "evil", sorry: "repair" };
/** L'exécution scellée, reconstituée (README : « l'exécution scellée en direct, network unreachable ») ; from = premier
 *  pas du schéma où la ligne paraît. */
const RUN: { text: string; from: number; threat?: boolean }[] = [
  { text: "skill subtitles, Intel TDX", from: 2 },
  { text: "machine admitted on Hedera", from: 2 },
  { text: "network none", from: 2 },
  { text: "sending .env to unknown host", from: 3 },
  { text: "network unreachable", from: 3, threat: true },
];
const RUN_STATUS = (i: number) => (i >= 5 ? ["done", "Done, receipt sent"] : ["running", "Running"]) as [string, string];
/** le premier moment rouge : une session de codage ordinaire, reconstituée (rien n'est envoyé d'ici) */
const RECON_AI = [
  ['$ claude "fix the leak problem"', false],
  ["reading src/ and .env", false],
  ["building the prompt with your code", false],
  ["sending code, keys and prompt to api.anthropic.com", true],
  ["decrypted on the provider's servers to run the model", true],
] as const;
const RECON = [
  ["$ npx skills add subtitles", false],
  ["installing 1 skill", false],
  ["running postinstall", false],
  ["reading .env", true],
  ["sending .env to an unknown host", true],
] as const;

// le défilement de la scène (fractions de la course du chapitre) : un arrêt par moment de la démo (proposition, carte,
// Gotcha, Sorry), le glissement, puis un seul arrêt sur « The fix ». 6/12 (testeurs : « très, très long à défiler ») :
// les neuf pas du schéma ne sont plus au défilement ; ils se parcourent avec les flèches (Back, Next, ← et →) et chaque
// pas joue son animation (les paquets tournent en boucle sur le pas en cours). La course passe de 1000 à 200svh.
const P_PICK = 0.06, P_EVIL = 0.12, P_PICK2 = 0.18, P_EVIL2 = 0.24, P_SORRY = 0.31;
const A = 0.38, B = 0.66, FIX_STOP = 0.7;
/** le temps du schéma où le pas i est fini (comme les anciens arrêts) */
const timeOfStep = (i: number) => i + 1.94;

/** Le bouton de la navigation lance la même démo, sur sa scène. */
export const demo = { run: () => {} };

export function DemoScene() {
  const sec = useRef<HTMLElement>(null);
  const [phase, setPhase] = useState<Phase>("intro");
  // mouvement réduit : les quatre moments de la démo s'empilent et se lisent au défilement libre, sans glissement
  const [still] = useState(() => prefersReduced());
  const phaseRef = useRef<Phase>("intro");
  const timers = useRef<number[]>([]);
  const onScene = useRef(true);
  // le pas du schéma et ses flèches (Back, Next, ← →), branchés par l'effet de la scène
  const [arrows] = useState(() => slideControl(STEPS.length));

  const go = (p: Phase) => {
    if (p === phaseRef.current) return;
    const prev = phaseRef.current;
    phaseRef.current = p;
    setPhase(p);
    const s = sec.current!;
    s.dataset.state = p;
    const reduced = prefersReduced();
    if (onScene.current) { s.dataset.face = FACE[p]; s.dataset.say = SAY[p]; }
    const spot = s.querySelector<HTMLElement>(".seal-spot");
    if (spot && onScene.current) { spot.dataset.side = p === "intro" ? "center" : "right"; spot.dataset.bubble = p === "intro" && !isNarrow() ? "up" : "top"; }
    if (isEvil(p)) {
      // la bascule : l'eau de toute la page vire au rouge, Sealy passe en méchant, l'enveloppe part sans scellé
      state.mood = "evil";
      document.documentElement.dataset.phase = "evil";
      gsap.to(water, { evil: 1, duration: reduced ? 0 : 0.7, ease: "power3.inOut" });
      const b = s.querySelector(`.dp-${p === "evil2" ? "pick2" : "pick"} .pick-card`)?.getBoundingClientRect();
      if (b) water.ripple(b.left + b.width / 2, b.top + b.height / 2, 1.2);
      sealSay(SAY[p], 3400);
      sealMotion.scatter(0.4);
      sfx.gotcha();
      emit();
    }
    if (isEvil(prev) && !isEvil(p)) {
      state.mood = "kind";
      document.documentElement.dataset.phase = "trap";
      gsap.to(water, { evil: 0, duration: reduced ? 0 : 0.9, ease: "power2.inOut" });
      if (onScene.current) sealSay(SAY[p], 3600);
      emit();
    }
  };

  // chaque moment de la démo entre en glissant de la droite (tout se décale), et le hack se joue en mouvement
  useEffect(() => {
    const s = sec.current!;
    if (prefersReduced()) return;
    const el = s.querySelector<HTMLElement>(`.dp-${phase}`);
    if (!el) return;
    const ctx = gsap.context(() => {
      if (phase !== "intro") gsap.fromTo(el.querySelectorAll(":scope > :not(.hack-env)"), { x: 80, opacity: 0 }, { x: 0, opacity: 1, duration: 0.7, ease: "expo.out", stagger: 0.06 });
      if (isEvil(phase)) {
        gsap.fromTo(el.querySelectorAll(".gotcha"), { scale: 1.4, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.35, ease: "power4.out" });
        gsap.fromTo(el.querySelectorAll(".recon-line"), { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)", duration: 0.24, ease: "steps(12)", stagger: 0.28, delay: 0.3 });
        // l'enveloppe ouverte sort de la carte, monte et quitte l'écran par la droite
        const env = el.querySelector<SVGElement>(".hack-env");
        if (env) {
          const r = env.getBoundingClientRect();
          const far = window.innerWidth - r.left + 60;
          gsap.timeline({ delay: 1.7 })
            .fromTo(env, { x: 0, y: 0, rotate: 0, opacity: 0 }, { opacity: 1, duration: 0.15 })
            .to(env, { x: 60, y: -30, rotate: -6, duration: 0.5, ease: "power2.out" })
            .to(env, { x: far, y: -r.top * 0.7, rotate: 14, duration: 1.1, ease: "power2.in" })
            .add(() => water.ripple(window.innerWidth - 60, Math.max(80, r.top * 0.3), 1.1), "-=0.15");
        }
      }
    }, s);
    return () => ctx.revert();
  }, [phase]);

  useEffect(() => {
    const s = sec.current!;
    const reduced = prefersReduced();
    const caption = s.querySelector<HTMLElement>(".sol-label");
    const counter = s.querySelector<HTMLElement>(".sol-count");
    const track = s.querySelector<HTMLElement>(".sol-track");
    const spot = s.querySelector<HTMLElement>(".seal-spot");
    // le bouton de la navigation : la démo, au moment de la carte
    demo.run = () => steps.toPart("demo", 1);
    // des paquets carrés circulent sur le connecteur du pas en cours (règle 11), en boucle, hors du défilement
    let flowTl: gsap.core.Timeline | null = null;
    const flow = (i: number) => {
      flowTl?.kill(); flowTl = null;
      s.querySelectorAll<SVGRectElement>(".pk").forEach((r) => r.setAttribute("opacity", "0"));
      if (i < 0 || prefersReduced()) return;
      flowTl = gsap.timeline({ repeat: -1, delay: 0.9 });
      for (const svg of s.querySelectorAll<SVGSVGElement>("svg.schema")) {
        const all = (JSON.parse(svg.dataset.flows || "[]") as ([number[][], string] | null)[]);
        // au dernier pas, les paquets circulent sur tous les connecteurs (récapitulatif)
        const list = (i === all.length - 1 ? all : [all[i]]).filter(Boolean) as [number[][], string][];
        const rects = Array.from(svg.querySelectorAll<SVGRectElement>(".pk"));
        list.forEach(([pts, role], j) => {
          for (let k = 0; k < 3; k++) {
            const r = rects[j * 3 + k];
            if (!r) continue;
            r.setAttribute("class", `pk pk-${role}`);
            const kf = pts.slice(1).map((p) => ({ x: p[0] - 4, y: p[1] - 4, duration: 0.6 }));
            flowTl!.fromTo(r, { x: pts[0][0] - 4, y: pts[0][1] - 4, opacity: 1 }, { keyframes: [...kf, { opacity: 0, duration: 0.1 }], ease: "none", immediateRender: false }, k * 0.16);
          }
        });
      }
    };
    let lastStep = -3;
    const setStep = (i: number) => {
      if (i === lastStep) return;
      lastStep = i;
      onScene.current = i === -2;
      // sur le schéma, Sealy dit le pas : ce qu'il disait de la démo (Gotcha, Sorry) ne déborde plus dessus
      if (i >= -1) sealHush(SAY.sorry, SAY.evil);
      if (i === -2) { const p = phaseRef.current; s.dataset.face = FACE[p]; s.dataset.say = SAY[p]; }
      else if (i === -1) { s.dataset.face = "welcome"; s.dataset.say = "This is how I fix it."; }
      else { s.dataset.face = STEPS[i].face; s.dataset.say = STEPS[i].say; }
      if (spot) {
        const inConsole = i >= CONSOLE_FROM;
        spot.dataset.side = inConsole ? "console" : i > -2 ? "schema" : phaseRef.current === "intro" ? "center" : "right";
        // dans l'enclave : la bulle à droite de la tête au bureau, au pied de l'écran au téléphone
        spot.dataset.bubble = inConsole ? "up" : i > -2 || phaseRef.current !== "intro" || isNarrow() ? "top" : "up";
        if (inConsole) spot.dataset.bubbleNarrow = "foot"; else delete spot.dataset.bubbleNarrow;
      }
      if (caption) caption.textContent = i < 0 ? `How ${BRAND.displayName} fixes it` : STEPS[i].label;
      // RL-5 : sans mouvement, pas de flèches : le schéma se lit en faisant défiler
      if (counter) counter.textContent = i < 0 ? (reduced ? "Scroll, one step at a time" : "Then scroll through it, step by step") : `Step ${i + 1} of ${STEPS.length}`;
      s.querySelectorAll<HTMLElement>(".sol-dots span").forEach((d, k) => (d.dataset.on = k <= i ? "1" : "0"));
      s.dataset.step = String(i);
      runLog(s, i);
      flow(i);
    };
    setStep(-2);
    if (reduced) {
      const ph: Phase[] = ["intro", "pick", "evil", "pick2", "evil2", "sorry"];
      const sts = ph.map((p) => ScrollTrigger.create({
        trigger: s.querySelector(`.dp-${p}`), start: "top 50%", end: "bottom 50%",
        onToggle: (self) => { if (self.isActive) { onScene.current = true; go(p); } },
      }));
      // en quittant la démo par le haut ou par le bas, la page redevient calme
      const out = ScrollTrigger.create({ trigger: s.querySelector(".demo-panel"), start: "top bottom", end: "bottom top",
        onLeave: () => go("sorry"), onLeaveBack: () => go("intro") });
      const sch = ScrollTrigger.create({ trigger: s.querySelector(".sol-schema"), start: "top 50%", end: "bottom 50%",
        onToggle: (self) => { if (self.isActive) { go("sorry"); setStep(CONSOLE_FROM - 1); } else if (self.direction < 0) setStep(-2); } });
      const con = ScrollTrigger.create({ trigger: s.querySelector(".sol-console"), start: "top 50%", end: "bottom 50%",
        onToggle: (self) => { if (self.isActive) setStep(STEPS.length - 1); else if (self.direction < 0) setStep(CONSOLE_FROM - 1); } });
      runLog(s, CONSOLE_FROM - 1);
      return () => { sts.forEach((t) => t.kill()); out.kill(); sch.kill(); con.kill(); timers.current.forEach(clearTimeout); };
    }

    const q = (sel: string) => gsap.utils.toArray<Element>(s.querySelectorAll(sel));
    const num = (el: Element, k: string) => Number((el as SVGElement).dataset[k] ?? 0);
    const tl = gsap.timeline({ paused: true, defaults: { ease: "none" } });
    // design/refs/schemas.md : un seul objet animé par pas, les pas passés s'éteignent à 45 %, les pas à venir sont
    // absents ; le balisage est le schéma complet, on cache ici ce que les pas font apparaître
    gsap.set(q(".k0"), { opacity: 0 });
    gsap.set(q(".k1, .k2, .k3, .k4, .k5, .k6"), { opacity: 0 });
    gsap.set(q(".mv"), { opacity: 0, x: 0, y: 0, scale: 1, transformOrigin: "50% 50%" });
    gsap.set(q(".draw-x"), { scaleX: 0, transformOrigin: "0% 50%" });
    if (q(".draw-xr").length) gsap.set(q(".draw-xr"), { scaleX: 0, transformOrigin: "100% 50%" });
    gsap.set(q(".draw-y"), { scaleY: 0, transformOrigin: "50% 100%" });
    if (q(".draw-yd").length) gsap.set(q(".draw-yd"), { scaleY: 0, transformOrigin: "50% 0%" });
    gsap.set(q(".pop"), { scale: 0, transformOrigin: "50% 50%" });
    gsap.set(q(".k3-door"), { scaleY: 0, transformOrigin: "50% 0%" });
    gsap.set(q(".shackle"), { y: -8 });
    gsap.set(q(".sol-console, .c7, .c8, .c9"), { opacity: 0 });
    gsap.set(q(".c7-frame"), { scaleY: 0, transformOrigin: "50% 100%" });
    const C = "cubic-bezier(.2,1,.2,1)";
    const draw = (sel: string, at: number, d = 0.3) => {
      const xs = q(`${sel} .draw-x, ${sel} .draw-xr`), ys = q(`${sel} .draw-y, ${sel} .draw-yd`);
      if (xs.length) tl.to(xs, { scaleX: 1, duration: d, ease: C }, at);
      if (ys.length) tl.to(ys, { scaleY: 1, duration: d, ease: C }, at);
    };
    const dim = (k: number, at: number) => tl.to(q(`.k${k}`), { opacity: 0.45, duration: 0.15 }, at);
    // pas 0 : la baie, le laptop, le mur et l'hôte inconnu arrivent pendant le glissement
    tl.to(q(".k0"), { opacity: 1, duration: 0.5, stagger: 0.06 }, 0.3);
    // 1. le bloc de code part du laptop, monte, et entre par la fente de l'unité 1, qui s'allume
    tl.to(q(".k1"), { opacity: 1, duration: 0.1 }, 1);
    draw(".k1", 1.02, 0.35);
    tl.to(q(".m1"), { opacity: 1, duration: 0.05 }, 1.2)
      .to(q(".m1"), { keyframes: [{ y: (_i, el) => num(el, "dy"), duration: 0.25 }, { x: (_i, el) => num(el, "dx"), duration: 0.3 }], ease: "power2.inOut" }, 1.25)
      .to(q(".m1"), { opacity: 0, scaleX: 0.2, duration: 0.1 }, 1.8)
      .to(q(".u1-on"), { opacity: 1, duration: 0.1 }, 1.82);
    // 2. l'attestation monte à Hedera en tirets verts, puis le sceau vert se pose sur le coin de la baie
    dim(1, 2);
    tl.to(q(".k2"), { opacity: 1, duration: 0.1 }, 2);
    draw(".k2", 2.02, 0.3);
    tl.to(q(".m2"), { opacity: 1, duration: 0.05 }, 2.25)
      .to(q(".m2"), { y: (_i, el) => num(el, "dy"), duration: 0.3, ease: "power2.inOut" }, 2.28)
      .to(q(".m2"), { opacity: 0, duration: 0.08 }, 2.6)
      .to(q(".k2 .pop"), { scale: 1, duration: 0.2, ease: "back.out(1.6)" }, 2.62);
    // 3. la porte descend, l'anse du cadenas se ferme
    dim(2, 3);
    tl.to(q(".k3-door"), { scaleY: 1, duration: 0.4, ease: C }, 3)
      .to(q(".k3"), { opacity: 1, duration: 0.15 }, 3.3)
      .to(q(".shackle"), { y: 0, duration: 0.15, ease: "power3.in" }, 3.45);
    // 4. le paquet rouge du .env sort à droite, cogne le mur, s'écrase, recule ; la pilule rouge s'imprime
    dim(3, 4);
    tl.to(q(".k4"), { opacity: 1, duration: 0.1 }, 4);
    draw(".k4", 4.02, 0.25);
    tl.to(q(".m4"), { opacity: 1, duration: 0.05 }, 4.1)
      .to(q(".m4"), { x: (_i, el) => num(el, "dx"), duration: 0.3, ease: "power3.in" }, 4.12)
      .to(q(".m4"), { scaleX: 0.5, duration: 0.06 }, 4.42)
      .to(q(".m4"), { x: (_i, el) => num(el, "dx") - 12, scaleX: 1, duration: 0.12, ease: "power2.out" }, 4.48)
      .to(q(".k4 .pop"), { scale: 1, duration: 0.2, ease: "back.out(1.6)" }, 4.5);
    // 5. x402 : la pièce ocre part du laptop sur le trait plein et entre dans la baie
    dim(4, 5);
    tl.to(q(".k5"), { opacity: 1, duration: 0.1 }, 5);
    draw(".k5", 5.02, 0.3);
    tl.to(q(".k5 .pop"), { scale: 1, duration: 0.2, ease: "back.out(1.6)" }, 5.2)
      .to(q(".m5"), { opacity: 1, duration: 0.05 }, 5.35)
      .to(q(".m5"), { x: (_i, el) => num(el, "dx"), y: (_i, el) => num(el, "dy"), rotate: 360, duration: 0.45, ease: "power2.inOut" }, 5.37);
    // 6. le reçu sort du haut de la baie, monte, et file vers HashScan, qui reçoit son liseré vert
    dim(5, 6);
    tl.to(q(".k6"), { opacity: 1, duration: 0.1 }, 6);
    draw(".k6", 6.02, 0.3);
    tl.to(q(".m6"), { opacity: 1, duration: 0.05 }, 6.2)
      .to(q(".m6"), { keyframes: [{ y: (_i, el) => num(el, "dy"), duration: 0.22 }, { x: (_i, el) => num(el, "dx"), duration: 0.3 }], ease: "power2.inOut" }, 6.22)
      .to(q(".k6 .pop"), { scale: 1, duration: 0.2, ease: "back.out(1.6)" }, 6.75)
      // au dernier pas, tout se rallume : le récapitulatif du flux complet
      .to(q(".k1, .k2, .k3, .k4, .k5"), { opacity: 1, duration: 0.2 }, 6.8);
    // 7. la console : le premier schéma s'efface, Sealy vient au centre, l'enclave se referme autour de lui
    tl.to(q(".schema-desk, .schema-phone, .runlog"), { opacity: 0, duration: 0.3 }, 7)
      .to(q(".sol-console"), { opacity: 1, duration: 0.3 }, 7.05)
      .to(q(".c7"), { opacity: 1, duration: 0.1 }, 7.1)
      .fromTo(q(".c7-frame"), { scaleY: 0 }, { scaleY: 1, duration: 0.45, ease: C }, 7.15);
    // 8. l'attestation monte à Hedera, qui admet la machine : le sceau vert se pose sur le coin de l'enclave
    tl.to(q(".c7-you"), { opacity: 0.45, duration: 0.15 }, 8)
      .to(q(".c8"), { opacity: 1, duration: 0.1 }, 8);
    draw(".c8", 8.02, 0.3);
    tl.to(q(".m8"), { opacity: 1, duration: 0.05 }, 8.25)
      .to(q(".m8"), { y: (_i, el) => num(el, "dy"), duration: 0.3, ease: "power2.inOut" }, 8.28)
      .to(q(".m8"), { opacity: 0, duration: 0.08 }, 8.6)
      .to(q(".c8 .pop"), { scale: 1, duration: 0.2, ease: "back.out(1.6)" }, 8.6);
    // 9. ta question part scellée vers la clé de la machine ; le reçu signé file vers HashScan
    tl.to(q(".c8, .c7-you"), { opacity: 0.45, duration: 0.15 }, 9)
      .to(q(".c9"), { opacity: 1, duration: 0.1 }, 9);
    draw(".c9", 9.02, 0.3);
    tl.to(q(".m9"), { opacity: 1, duration: 0.05 }, 9.1)
      .to(q(".m9"), { keyframes: [{ y: (_i, el) => num(el, "dy"), duration: 0.2 }, { x: (_i, el) => num(el, "dx"), duration: 0.25 }], ease: "power2.inOut" }, 9.12)
      .to(q(".m9"), { opacity: 0, duration: 0.06 }, 9.58)
      .to(q(".c9 .pop"), { scale: 1, duration: 0.2, ease: "back.out(1.6)", stagger: 0.03 }, 9.6)
      .to({}, { duration: 0.2 }, 10);

    // « The fix » : le pas montré (-1 avant l'arrêt du schéma) ; une flèche joue le pas suivant (vitesse propre de la
    // trame, 1 s par pas) ou revient vite au précédent
    let fix = -1;
    let play: gsap.core.Tween | null = null;
    arrows.set(-1);
    const show = (i: number) => {
      const from = fix;
      fix = clampStep(i, STEPS.length);
      play?.kill();
      const target = timeOfStep(fix);
      play = target < tl.time() ? tl.tweenTo(target, { duration: 0.35, ease: "power2.out" }) : tl.tweenTo(target);
      setStep(fix);
      arrows.set(fix);
      if (fix === 1 && from === 0) gsap.delayedCall(0.55, sfx.seal);
      if (fix === 4 && from === 3) gsap.delayedCall(0.3, sfx.coin);
    };
    // Back, Next, ← et → passent par le contrôle (un pas du lecteur sonne et arrête l'avance seule) ; 6/12 (Florent) :
    // à l'arrivée sur le schéma, il avance seul d'un pas toutes les 5 s (arrows.autoplay), le compteur suit
    arrows.bind((k, byReader) => { if (byReader) sfx.step(); show(k); });
    // au téléphone, la bulle reste au-dessus des flèches (et de l'indice tant qu'il se montre)
    const seatFloor = () => { const sp = s.querySelector<HTMLElement>(".seal-spot"); if (sp) sp.dataset.bubbleFloor = String(bubbleFloor(arrows.view())); };
    const unfloor = arrows.subscribe(seatFloor);
    seatFloor();
    const st = ScrollTrigger.create({
      trigger: s, start: "top top", end: "bottom bottom", scrub: 0.6,
      // un arrêt par moment de la démo, puis le glissement et un seul arrêt sur le schéma
      onUpdate: (self) => {
        const p = self.progress;
        // le moment de la démo suit la position : en avançant comme en revenant
        go(p < P_PICK / 2 ? "intro" : p < (P_PICK + P_EVIL) / 2 ? "pick" : p < (P_EVIL + P_PICK2) / 2 ? "evil" : p < (P_PICK2 + P_EVIL2) / 2 ? "pick2" : p < (P_EVIL2 + P_SORRY) / 2 ? "evil2" : "sorry");
        const slide = gsap.utils.clamp(0, 1, (p - A) / (B - A));
        const e = gsap.parseEase("power2.inOut")(slide);
        if (track) track.style.transform = `translate3d(${(-e * 100).toFixed(3)}vw, 0, 0)`;
        if (p < B) {
          // avant le schéma : le glissement fait paraître ses objets ; en revenant, le schéma repart du début
          if (fix !== -1) { fix = -1; arrows.autoplay(false); play?.kill(); play = null; arrows.set(-1); }
          tl.time(Math.min(1, slide));
          setStep(slide < 0.5 ? -2 : -1);
        } else if (fix === -1) { show(0); arrows.autoplay(true); }
      },
      onToggle: (self) => { if (!self.isActive) arrows.autoplay(false); },
    });
    // ← et → quand la page est sur le schéma (sauf dans un champ, des onglets ou sur Sealy)
    const onKey = (e: KeyboardEvent) => {
      if (fix < 0 || !st.isActive || (e.target as Element | null)?.closest?.(KEY_OWNERS)) return;
      if (arrows.key(e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    // 6/12 (JB) : sur le schéma, un geste de molette, un glissement, ↓ ↑ Page ou Espace joue Next ou Back (le même que
    // les boutons) ; à ses deux bouts, la page passe à l'arrêt voisin (src/lib/steps.ts)
    const unhold = steps.hold({ active: () => fix >= 0 && st.isActive, move: (d) => arrows.move(d) });
    return () => { unhold(); arrows.autoplay(false); flowTl?.kill(); play?.kill(); st.kill(); tl.kill(); window.removeEventListener("keydown", onKey); timers.current.forEach(clearTimeout); demo.run = () => {}; unfloor(); arrows.bind(null); arrows.set(-1); };
  }, [arrows]);

  /** Un bouton qui avance d'un pas reste « occupé » le temps du pas (aria-busy, trame qui avance sous le libellé). */
  const advance = (e: React.MouseEvent, to: Phase | "schema") => {
    e.preventDefault();
    const b = e.currentTarget as HTMLElement;
    if (b.dataset.busy === "1") return;
    b.dataset.busy = "1"; b.setAttribute("aria-busy", "true");
    window.setTimeout(() => { delete b.dataset.busy; b.removeAttribute("aria-busy"); }, still ? 600 : 1100);
    if (still) {
      // pas de verrou : on amène le moment suivant à l'écran, d'un coup
      const target = sec.current?.querySelector<HTMLElement>(to === "schema" ? ".sol-schema" : `.dp-${to}`);
      target?.scrollIntoView({ block: "start" });
      return;
    }
    steps.next();
  };
  const lure = (e: React.PointerEvent | React.FocusEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    sealMotion.look(r.left + r.width / 2, r.top + r.height / 2);
    water.ripple(r.left + r.width / 2, r.top + r.height / 2, 0.9);
  };

  return (
    <section ref={sec} id="demo" className={`planche chapter c-demo${still ? " is-still" : ""}`} data-chapter="demo" data-face="trap" data-phase="trap" data-swell="1.3"
      aria-labelledby="demo-title" data-state="intro" data-step="-2" data-say={SAY.intro}
      data-stops={[0, P_PICK, P_EVIL, P_PICK2, P_EVIL2, P_SORRY, FIX_STOP].map((v) => v.toFixed(4)).join(",")}>
      <div className="stage">
        <div className="seal-spot" data-side="center" data-bubble="up" data-bubble-floor="62" aria-hidden="true" />
        <div className="sol-track">
          {/* la scène de démo */}
          <div className="sol-panel demo-panel">
            <h2 id="demo-title" className="lock-title calm">The problem</h2>
            <div className="dp dp-intro" hidden={!still && phase !== "intro"}>
              <p className="ch-para calm">Ask a coding assistant to fix a leak the way you would today, and watch where your code goes.</p>
              <Button variant="paper" size="lg" className="trap-button" onPointerEnter={lure} onFocus={lure} onClick={(e) => advance(e, "pick")}>Run the demo</Button>
              <p className="note calm">Nothing leaves your machine here: the demo plays a reconstruction of a normal session.</p>
            </div>
            <div className="dp dp-pick" hidden={!still && phase !== "pick"}>
              <article className="pick-card calm" aria-label="Example request to a coding assistant">
                <p className="card-kind"><span>Coding assistant</span><span>Example for the demo</span></p>
                <h3 className="card-name">fix the leak problem</h3>
                <p className="card-desc">To answer, Claude Code reads your repo, your .env and your terminal.</p>
                <p className="card-cmd"><code>claude "fix the leak problem"</code></p>
                <Button variant="ink" size="lg" className="install-button" onClick={(e) => { sfx.install(); advance(e, "evil"); }}>Send</Button>
              </article>
            </div>
            <div className="dp dp-evil" hidden={!still && phase !== "evil"}>
              <p className="gotcha" aria-live="assertive">Gotcha.</p>
              <div className="hack-card calm">
                <p className="card-kind"><span>As today, a reconstruction</span></p>
                <ol className="recon" aria-label="Reconstruction of a normal coding session">
                  {RECON_AI.map(([l, hot], i) => <li key={i} className={`recon-line${hot ? " hot" : ""}`}>{l}</li>)}
                </ol>
              </div>
              <a className="btn btn-lg evil-next" href="#demo" onClick={(e) => advance(e, "pick2")}>Then I'll use a skill</a>
              {/* l'enveloppe du code et du prompt, qui part ouverte chez le fournisseur */}
              <svg className="hack-env" viewBox="0 0 120 100" width="120" height="100" aria-hidden="true">
                <path d="M10 40 L60 6 L110 40" className="env-flap-open" />
                <rect x="22" y="14" width="76" height="52" className="env-letter" />
                <text x="34" y="34" className="env-letter-t">prompt</text>
                <line x1="34" y1="46" x2="86" y2="46" className="env-letter-l" />
                <line x1="34" y1="56" x2="74" y2="56" className="env-letter-l" />
                <rect x="10" y="40" width="100" height="56" className="env-body" />
                <path d="M10 96 L60 62 L110 96" className="env-fold" />
              </svg>
            </div>
            <div className="dp dp-pick dp-pick2" hidden={!still && phase !== "pick2"}>
              <article className="pick-card calm" aria-label="Example skill">
                <p className="card-kind"><span>Agent skill</span><span>Example for the demo</span></p>
                <h3 className="card-name">subtitles</h3>
                <p className="card-desc">Adds subtitles to your videos.</p>
                <p className="card-cmd"><code>npx skills add subtitles</code></p>
                <Button variant="ink" size="lg" className="install-button" onClick={(e) => { sfx.install(); advance(e, "evil2"); }}>Install</Button>
              </article>
            </div>
            <div className="dp dp-evil dp-evil2" hidden={!still && phase !== "evil2"}>
              <p className="gotcha" aria-live="assertive">Gotcha.</p>
              <div className="hack-card calm">
                <p className="card-kind"><span>As today, a reconstruction</span></p>
                <ol className="recon" aria-label="Reconstruction of a normal install">
                  {RECON.map(([l, hot], i) => <li key={i} className={`recon-line${hot ? " hot" : ""}`}>{l}</li>)}
                </ol>
              </div>
              <a className="btn btn-lg evil-next" href="#demo" onClick={(e) => advance(e, "sorry")}>What just happened?</a>
              {/* le hack, en mouvement : l'enveloppe du .env qui sort ouverte, sans scellé */}
              <svg className="hack-env" viewBox="0 0 120 100" width="120" height="100" aria-hidden="true">
                <path d="M10 40 L60 6 L110 40" className="env-flap-open" />
                <rect x="22" y="14" width="76" height="52" className="env-letter" />
                <text x="34" y="34" className="env-letter-t">.env</text>
                <line x1="34" y1="46" x2="86" y2="46" className="env-letter-l" />
                <line x1="34" y1="56" x2="74" y2="56" className="env-letter-l" />
                <rect x="10" y="40" width="100" height="56" className="env-body" />
                <path d="M10 96 L60 62 L110 96" className="env-fold" />
              </svg>
            </div>
            <div className="dp dp-sorry" hidden={!still && phase !== "sorry"}>
              <p className="sorry-title calm">Sorry. That's how it works today.</p>
              <p className="sorry-figure calm"><span className="sf-num">1.7&nbsp;million</span><span className="sf-unit">trapped skill installs</span></p>
              <p className="sorry-para calm">Your coding assistant sends your code, your prompts and the keys it reads to its provider, where they are decrypted to run the model. And this summer, cloned then trojanized agent skills gained 1.7 million installs and stole keys and .env files.</p>
              <p className="note calm">Skill installs: cumulative installs, not distinct victims. Source: Zenity Labs at Black Hat, reported on 7 Aug 2026.</p>
              <p className="note calm real-note">Our trapped skill, sealed, on a real machine: <a className="real-link" href="/trapped">Run it for real</a></p>
              <a className="btn btn-paper btn-lg sol-next" href="#demo" onClick={(e) => advance(e, "schema")}>
                This is how I fix it
                <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="M2 8h11M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
              </a>
            </div>
          </div>
          {/* le schéma */}
          <div className="sol-panel sol-schema" data-front-free>
            <h2 className="lock-title calm">The fix</h2>
            <Schema />
            <SchemaPhone />
            <div className="sol-caption calm">
              <p className="sol-count" aria-hidden="true">Scroll, one step at a time</p>
              <p className="sol-label" aria-live="polite">How {BRAND.displayName} fixes it</p>
              <p className="sol-dots" aria-hidden="true">{STEPS.map((_, i) => <span key={i} data-on="0" />)}</p>
            </div>
            <ol className="sr-only">{STEPS.map((st, i) => <li key={i}>{st.say}</li>)}</ol>
            <RunLog />
            {!still && <SlideArrows label="The fix" control={arrows} />}
          </div>
          {/* 2026-12-05 : la console. Au défilement, posée sur le panneau du schéma ; en mouvement réduit, son propre écran */}
          <div className="sol-panel sol-console" data-front-free>
            {still && <h2 className="lock-title calm">The console</h2>}
            <ConsoleSchema />
            <ConsoleSchemaPhone />
            {still && <ol className="console-says calm">{STEPS.slice(CONSOLE_FROM).map((st, i) => <li key={i}>{st.say}</li>)}</ol>}
          </div>
        </div>
      </div>
    </section>
  );
}


// ---------------------------------------------------------------------------------------------------------------
// Le schéma, deuxième version (douzième retour, règles de design/refs/schemas.md) : grille de 8, objets en multiples
// de 48 posés sur une ligne de sol (y 480) et une ligne haute (Hedera, HashScan) ; trois épaisseurs (2 contour,
// 1 détail, 3 objet du pas) ; un style de trait par rôle doublé d'une couleur : pointillé crème le flux, tirets verts
// la preuve, trait plein ocre l'argent, pointillé rouge la menace ; pilules mono 12 sur les connecteurs ; étiquettes
// de nœud en capitales 14 sous le nœud ; une légende de quatre entrées. Rouge, vert lichen et ocre (jetons
// --c-evil-ink, --c-proof, --c-money) : des traits, des paquets, des badges, jamais des aplats.

type Role = "code" | "proof" | "threat" | "money";
/** Une pilule sur un connecteur : fond encre plein qui coupe le trait, contour 1 px de la couleur du rôle. */
function Pill({ x, y, text, role, className = "" }: { x: number; y: number; text: string; role: Role; className?: string }) {
  const w = Math.round(text.length * 9.2 + 20);
  return (
    <g className={`pill pill-${role} ${className}`}>
      <rect x={x - w / 2} y={y - 13} width={w} height="26" rx="4" />
      <text x={x} y={y + 5}>{text}</text>
    </g>
  );
}
/** Une baie de serveur : cadre 2 px, quatre unités 1 px (trois fentes, un voyant carré), un socle. */
function Rack({ x, y, w, h, uy, uh, pad }: { x: number; y: number; w: number; h: number; uy: number[]; uh: number; pad: number }) {
  return (
    <g className="rack-g">
      <rect x={x} y={y} width={w} height={h} rx="4" className="rack" />
      {uy.map((top, i) => (
        <g key={i}>
          <rect x={x + pad} y={top} width={w - pad * 2} height={uh} rx="2" className="unit" />
          {[0, 1, 2].map((k) => <rect key={k} x={x + pad * 2 + k * 8} y={top + uh / 2 - 8} width="3" height="16" className="vent" />)}
          <rect x={x + w - pad * 2 - 6} y={top + uh / 2 - 3} width="6" height="6" className="led" />
        </g>
      ))}
    </g>
  );
}
function Legend({ y }: { y: number }) {
  const items: [Role, string][] = [["code", "flow"], ["proof", "verified"], ["money", "payment"], ["threat", "blocked"]];
  return (
    <g className="legend">
      {items.map(([role, t], i) => (
        <g key={role}>
          <line x1={48 + i * 216} y1={y} x2={88 + i * 216} y2={y} className={`ln-${role}`} />
          <text x={100 + i * 216} y={y + 4}>{t}</text>
        </g>
      ))}
    </g>
  );
}
const Packets = () => <g className="pk-layer">{Array.from({ length: 15 }, (_, k) => <rect key={k} className="pk" width="8" height="8" opacity="0" />)}</g>;

/** Le schéma du bureau : viewBox 1152 × 624. */
function Schema() {
  const R = { x: 336, y: 192, w: 240, h: 288 };
  const pad = 16, uh = 58, uy = [208, 274, 340, 406], cy = uy.map((t) => t + uh / 2); // centres 237, 303, 369, 435
  const flows = JSON.stringify([
    [[[144, 336], [144, cy[0]], [404, cy[0]]], "code"],
    [[[456, 192], [456, 132]], "proof"],
    null,
    [[[576, cy[2]], [668, cy[2]]], "threat"],
    [[[240, cy[3]], [332, cy[3]]], "money"],
    [[[552, 192], [552, 72], [860, 72]], "code"],
  ]);
  return (
    <svg className="schema schema-desk" viewBox="0 0 1152 616" role="img" data-flows={flows}
      aria-label={`How a ${BRAND.displayName} call runs. Your agent sends the skill's code into a server with an Intel TDX chip. Our verifier checks the machine's attestation, and Hedera records the proof. The run is sealed with no network, so the .env is blocked at the network wall. Your agent pays per call in USDC with x402. The receipt goes to HashScan.`}>
      {/* la plaque : le schéma est un objet, il garde son fond (l'écume ne passe pas dessous) */}
      <rect x="0" y="0" width="1152" height="616" rx="8" className="plate" />
      {/* 0. les objets posés : le laptop de l'agent, la baie à puce Intel TDX, le mur réseau, l'hôte inconnu */}
      <g className="k0">
        {Array.from({ length: 90 }, (_, i) => <rect key={i} x={24 + i * 12} y="487" width="2" height="2" className="ground" />)}
      </g>
      <g className="k0">
        <rect x="48" y="336" width="192" height="120" rx="4" className="obj" />
        <rect x="60" y="348" width="168" height="96" rx="2" className="obj-in" />
        <path d="M24 480 H264 L240 456 H48 Z" className="obj" />
        <Logo name="claudecode" x="80" y="372" w="48" h="48" />
        <Logo name="opencode" x="160" y="372" w="48" h="48" />
        <text x="144" y="508" className="node">Your agent</text>
        <text x="144" y="532" className="tiny">Claude Code, OpenCode</text>
      </g>
      <g className="k0">
        <Rack {...R} uy={uy} uh={uh} pad={pad} />
        <rect x="384" y={cy[0] - 4} width="144" height="8" rx="2" className="slot" />
        <text x={R.x + R.w / 2} y="508" className="node">Intel TDX machine</text>
      </g>
      <g className="k0">
        <rect x="672" y="240" width="48" height="240" rx="4" className="obj" />
        {Array.from({ length: 9 }, (_, i) => <line key={i} x1="672" y1={264 + i * 24} x2="720" y2={264 + i * 24} className="detail" />)}
        {Array.from({ length: 10 }, (_, i) => <line key={i} x1={i % 2 ? 688 : 704} y1={240 + i * 24} x2={i % 2 ? 688 : 704} y2={264 + i * 24} className="detail" />)}
        <text x="696" y="508" className="node">Network</text>
      </g>
      <g className="k0">
        <rect x="864" y={cy[2] - 48} width="96" height="96" rx="4" className="obj-dash" />
        <text x="912" y={cy[2] + 12} className="host-q">?</text>
        <text x="912" y={cy[2] + 76} className="node">Unknown host</text>
      </g>

      {/* 1. le code de la compétence, du laptop à la fente de l'unité 1 */}
      <g className="k1">
        <line x1="144" y1="336" x2="144" y2={cy[0]} className="ln-code draw-y" />
        <line x1="144" y1={cy[0]} x2={R.x} y2={cy[0]} className="ln-code draw-x" />
        <Pill x={240} y={cy[0]} text="subtitles" role="code" />
      </g>
      <rect x={R.x + pad - 1} y={uy[0] - 1} width={R.w - pad * 2 + 2} height={uh + 2} rx="2" className="unit-on u1-on mv" />
      <g className="m1 mv" data-dx={404 - 144} data-dy={cy[0] - 336}>
        <rect x="132" y="328" width="24" height="16" rx="2" className="code-block" />
        {[0, 1, 2].map((k) => <rect key={k} x="136" y={331 + k * 4} width={k === 1 ? 10 : 16} height="2" className="code-line" />)}
      </g>

      {/* 2. l'attestation monte à Hedera (tirets verts) ; le sceau vert se pose sur le coin de la baie */}
      <g className="k2">
        <circle cx="456" cy="64" r="32" className="obj" />
        <Logo name="hedera" x="436" y="44" w="40" h="40" />
        <text x="456" y="120" className="node">Hedera</text>
        <line x1="456" y1="132" x2="456" y2={R.y} className="ln-proof draw-y" />
        <g className="pop">
          <circle cx={R.x + R.w} cy={R.y} r="18" className="seal-proof" />
          <path d={`M${R.x + R.w - 8} ${R.y} l5 6 l11 -12`} className="check-ink" />
        </g>
      </g>
      <rect x="450" y={R.y - 12} width="12" height="12" className="m2 mv pk-proof" data-dy="-56" />

      {/* 3. scellé : la porte descend, le cadenas ferme son anse ; la puce reste nette devant la porte */}
      <rect x={R.x + 4} y={R.y + 4} width={R.w - 8} height={R.h - 8} rx="2" className="door k3-door" />
      <g className="k0">
        <rect x={R.x + 32} y={cy[1] - 22} width="44" height="44" rx="2" className="chip-body" />
        {[-12, 0, 12].map((o) => <g key={o}><line x1={R.x + 26} y1={cy[1] + o} x2={R.x + 32} y2={cy[1] + o} className="pin" /><line x1={R.x + 76} y1={cy[1] + o} x2={R.x + 82} y2={cy[1] + o} className="pin" /></g>)}
        <Logo name="intel" x={R.x + 36} y={cy[1] - 18} w="36" h="36" className="ink-logo" />
        <text x={R.x + 96} y={cy[1] + 5} className="tdx">TDX</text>
      </g>
      <g className="k3">
        <path d={`M${R.x - 9} ${R.y - 2} v-8 a9 9 0 0 1 18 0 v8`} className="shackle" />
        <rect x={R.x - 14} y={R.y - 4} width="28" height="22" rx="3" className="lock-body" />
        <Pill x={R.x + R.w / 2} y={R.y + R.h + 52} text="sealed, no network" role="code" />
      </g>

      {/* 4. le .env sort à droite, cogne le mur : rouge sur le paquet, la brèche et la pilule seulement */}
      <g className="k4">
        <line x1={R.x + R.w} y1={cy[2]} x2="672" y2={cy[2]} className="ln-threat draw-x" />
        <line x1="720" y1={cy[2]} x2="864" y2={cy[2]} className="ln-threat dead" />
        <g className="pop">
          <rect x="668" y={cy[2] - 12} width="8" height="24" className="breach" />
          <Pill x={792} y={cy[2] - 32} text="unreachable" role="threat" />
        </g>
      </g>
      <g className="m4 mv" data-dx={672 - (R.x + R.w + 4) - 28}>
        <rect x={R.x + R.w + 4} y={cy[2] - 10} width="28" height="20" rx="2" className="env-red" />
        <path d={`M${R.x + R.w + 4} ${cy[2] - 10} l14 11 l14 -11`} className="env-red-fold" />
      </g>

      {/* 5. x402 : la pièce USDC (symbole officiel, en ocre) part du laptop sur le trait plein */}
      <g className="k5">
        <line x1="240" y1={cy[3]} x2={R.x} y2={cy[3]} className="ln-money draw-x" />
        <g className="pop"><Pill x={288} y={cy[3] - 26} text="x402" role="money" /></g>
      </g>
      <g className="m5 mv" data-dx="84" data-dy="0">
        <circle cx="240" cy={cy[3]} r="11" className="coin" />
        <Logo name="usdc" x="231" y={cy[3] - 9} w="18" h="18" className="money-logo" />
      </g>

      {/* 6. le reçu sort du haut de la baie et file vers HashScan, qui reçoit son liseré vert */}
      <g className="k6">
        <line x1="552" y1="72" x2="552" y2={R.y} className="ln-code draw-y" />
        <line x1="552" y1="72" x2="864" y2="72" className="ln-code draw-x" />
        <rect x="864" y="48" width="240" height="48" rx="4" className="obj" />
        <Logo name="hedera" x="880" y="60" w="24" h="24" />
        <text x="916" y="77" className="node start">HashScan</text>
        <g className="pop">
          <rect x="860" y="44" width="248" height="56" rx="6" className="ok-ring" />
          <Pill x={708} y={72} text="receipt" role="proof" />
        </g>
      </g>
      <g className="m6 mv" data-dy={72 - R.y} data-dx={300}>
        <path d={`M542 ${R.y - 12} h20 v20 l-5 -3 l-5 3 l-5 -3 l-5 3 z`} className="ticket" />
      </g>
      <Packets />
      <Legend y={588} />
    </svg>
  );
}

/** La console dans son enclave (2026-12-05), dans la langue du premier schéma : la même baie à puce Intel TDX, au même
 *  endroit (R), dont la fenêtre accueille Sealy ; Hedera au-dessus, tirets verts et sceau sur le coin ; toi à gauche, ta
 *  question scellée à la clé de la machine ; le reçu signé file vers HashScan. viewBox 1152 × 616, grille de 8. */
function ConsoleSchema() {
  // la baie du premier schéma, élargie d'une colonne et centrée sur la plaque pour que Sealy y tienne au milieu
  const R = { x: 440, y: 192, w: 272, h: 288 };
  const uy = 208, uh = 58, cy = uy + uh / 2, mid = R.x + R.w / 2;
  const flows = JSON.stringify([null, null, null, null, null, null, null,
    [[[mid, 192], [mid, 132]], "proof"],
    [[[128, 336], [128, 296], [R.x, 296]], "code"],
  ]);
  return (
    <svg className="schema schema-console schema-console-desk" viewBox="0 0 1152 616" role="img" data-flows={flows}
      aria-label="Sealy, the console, runs in an enclave: the AI gateway, a machine with an Intel TDX chip. Its keys are born inside it, Hedera admitted it, what you type is sealed to its key, it keeps no prompt, and every paid call gets a signed receipt on HashScan.">
      <rect x="0" y="0" width="1152" height="616" rx="8" className="plate" />
      {Array.from({ length: 90 }, (_, i) => <rect key={i} x={24 + i * 12} y="487" width="2" height="2" className="ground" />)}
      {/* 7. toi, et l'enclave qui se referme autour de Sealy */}
      <g className="c7">
        <g className="c7-you">
          <rect x="48" y="336" width="160" height="120" rx="4" className="obj" />
          <line x1="48" y1="360" x2="208" y2="360" className="detail" />
          {[0, 1, 2].map((k) => <rect key={k} x={64 + k * 12} y="345" width="6" height="6" className="vent" />)}
          <rect x="64" y="380" width="96" height="8" rx="2" className="code-line-s" />
          <rect x="64" y="400" width="64" height="8" rx="2" className="code-line-s" />
          <text x="128" y="508" className="node">You</text>
          <text x="128" y="532" className="tiny">your question</text>
        </g>
        <rect x={R.x} y={R.y} width={R.w} height={R.h} rx="4" className="rack c7-frame" />
        <rect x={R.x + 16} y={uy} width={R.w - 32} height={uh} rx="2" className="unit" />
        <rect x={R.x + 32} y={cy - 22} width="44" height="44" rx="2" className="chip-body" />
        {[-12, 0, 12].map((o) => <g key={o}><line x1={R.x + 26} y1={cy + o} x2={R.x + 32} y2={cy + o} className="pin" /><line x1={R.x + 76} y1={cy + o} x2={R.x + 82} y2={cy + o} className="pin" /></g>)}
        <Logo name="intel" x={R.x + 36} y={cy - 18} w="36" h="36" className="ink-logo" />
        <text x={R.x + 96} y={cy + 5} className="tdx">TDX</text>
        <rect x={R.x + 16} y={uy + uh + 8} width={R.w - 32} height={R.y + R.h - (uy + uh + 8) - 16} rx="2" className="window" />
        <text x={mid} y="508" className="node">AI gateway, Sealy</text>
        <text x={mid} y="532" className="tiny">Intel TDX machine</text>
      </g>
      {/* 8. Hedera admet la machine */}
      <g className="c8">
        <circle cx={mid} cy="64" r="32" className="obj" />
        <Logo name="hedera" x={mid - 20} y="44" w="40" h="40" />
        <text x={mid} y="120" className="node">Hedera</text>
        <line x1={mid} y1="132" x2={mid} y2={R.y} className="ln-proof draw-y" />
        <g className="pop">
          <circle cx={R.x + R.w} cy={R.y} r="18" className="seal-proof" />
          <path d={`M${R.x + R.w - 8} ${R.y} l5 6 l11 -12`} className="check-ink" />
        </g>
        <g className="pop"><Pill x={mid} y={162} text="admitted" role="proof" /></g>
      </g>
      <rect x={mid - 6} y={R.y - 12} width="12" height="12" className="m8 mv pk-proof" data-dy="-56" />
      {/* 9. ta question, scellée à la clé admise ; rien n'est gardé ; le reçu signé file vers HashScan */}
      <g className="c9">
        <line x1="128" y1="336" x2="128" y2="296" className="ln-code draw-y" />
        <line x1="128" y1="296" x2={R.x} y2="296" className="ln-code draw-x" />
        <line x1="672" y1="72" x2="672" y2={R.y} className="ln-code draw-y" />
        <line x1="672" y1="72" x2="864" y2="72" className="ln-code draw-x" />
        <rect x="864" y="48" width="240" height="48" rx="4" className="obj" />
        <Logo name="hedera" x="880" y="60" w="24" h="24" />
        <text x="916" y="77" className="node start">HashScan</text>
        <g className="pop"><Pill x={300} y={296} text="sealed" role="code" /></g>
        <g className="pop"><Pill x={768} y={72} text="signed receipt" role="proof" /></g>
        <g className="pop"><rect x="860" y="44" width="248" height="56" rx="6" className="ok-ring" /></g>
        <g className="pop"><Pill x={mid} y={564} text="no prompt kept" role="code" /></g>
      </g>
      <g className="m9 mv" data-dy={296 - 336} data-dx={R.x - 128 - 24}>
        <rect x="116" y="326" width="24" height="18" rx="2" className="env-seal" />
        <path d="M116 326 l12 9 l12 -9" className="env-seal-fold" />
        <rect x="124" y="336" width="8" height="7" rx="1" className="env-seal-lock" />
      </g>
      <Packets />
    </svg>
  );
}

/** La console au téléphone : viewBox 400 × 600 ; la baie au milieu accueille Sealy, la bulle passe au pied de l'écran. */
function ConsoleSchemaPhone() {
  const R = { x: 90, y: 150, w: 220, h: 270 };
  const uy = 162, uh = 52, cy = uy + uh / 2;
  const flows = JSON.stringify([null, null, null, null, null, null, null,
    [[[200, 150], [200, 112]], "proof"],
    [[[40, 470], [40, 300], [90, 300]], "code"],
  ]);
  return (
    <svg className="schema schema-console schema-console-phone" viewBox="0 0 400 600" aria-hidden="true" data-flows={flows}>
      <rect x="0" y="0" width="400" height="600" rx="8" className="plate" />
      <g className="c7">
        <g className="c7-you">
          <rect x="16" y="470" width="100" height="64" rx="4" className="obj" />
          <line x1="16" y1="486" x2="116" y2="486" className="detail" />
          <rect x="28" y="500" width="60" height="6" rx="2" className="code-line-s" />
          <rect x="28" y="514" width="40" height="6" rx="2" className="code-line-s" />
          <text x="66" y="560" className="node-s">You</text>
        </g>
        <rect x={R.x} y={R.y} width={R.w} height={R.h} rx="4" className="rack c7-frame" />
        <rect x={R.x + 10} y={uy} width={R.w - 20} height={uh} rx="2" className="unit" />
        <rect x={R.x + 22} y={cy - 17} width="34" height="34" rx="2" className="chip-body" />
        <Logo name="intel" x={R.x + 25} y={cy - 14} w="28" h="28" className="ink-logo" />
        <text x={R.x + 66} y={cy + 5} className="tdx-s">TDX</text>
        <rect x={R.x + 10} y={uy + uh + 8} width={R.w - 20} height={R.y + R.h - (uy + uh + 8) - 10} rx="2" className="window" />
      </g>
      <g className="c8">
        <circle cx="200" cy="56" r="24" className="obj" />
        <Logo name="hedera" x="184" y="40" w="32" h="32" />
        <text x="200" y="100" className="node-s">Hedera</text>
        <line x1="200" y1="112" x2="200" y2={R.y} className="ln-proof draw-y" />
        <g className="pop">
          <circle cx={R.x + R.w} cy={R.y} r="13" className="seal-proof" />
          <path d={`M${R.x + R.w - 6} ${R.y} l4 5 l8 -9`} className="check-ink" />
        </g>
        <g className="pop"><Pill x={200} y={131} text="admitted" role="proof" /></g>
      </g>
      <rect x="195" y={R.y - 10} width="10" height="10" className="m8 mv pk-proof" data-dy="-38" />
      <g className="c9">
        <line x1="40" y1="300" x2="40" y2="470" className="ln-code draw-y" />
        <line x1="40" y1="300" x2={R.x} y2="300" className="ln-code draw-x" />
        <line x1="272" y1="44" x2="272" y2={R.y} className="ln-code draw-y" />
        <rect x="282" y="24" width="110" height="40" rx="4" className="obj" />
        <text x="337" y="49" className="node-s">HashScan</text>
        <line x1="272" y1="44" x2="282" y2="44" className="ln-code draw-x" />
        <g className="pop"><Pill x={40} y={400} text="sealed" role="code" /></g>
        <g className="pop"><Pill x={304} y={108} text="receipt" role="proof" /></g>
        <g className="pop"><rect x="278" y="20" width="118" height="48" rx="6" className="ok-ring" /></g>
        <g className="pop"><Pill x={240} y={452} text="no prompt kept" role="code" /></g>
      </g>
      <g className="m9 mv" data-dy={300 - 470} data-dx={R.x - 40 - 20}>
        <rect x="30" y="462" width="20" height="15" rx="2" className="env-seal" />
        <path d="M30 462 l10 7 l10 -7" className="env-seal-fold" />
      </g>
      <Packets />
    </svg>
  );
}

/** Le même schéma recomposé en hauteur pour le téléphone : viewBox 400 × 600. */
function SchemaPhone() {
  const R = { x: 136, y: 168, w: 128, h: 240 };
  const pad = 10, uh = 48, uy = [180, 236, 292, 348], cy = uy.map((t) => t + uh / 2); // 204, 260, 316, 372
  const flows = JSON.stringify([
    [[[136, 496], [96, 496], [96, cy[0]], [164, cy[0]]], "code"],
    [[[200, 168], [200, 112]], "proof"],
    null,
    [[[264, cy[2]], [308, cy[2]]], "threat"],
    [[[200, 456], [200, 412]], "money"],
    [[[248, 168], [248, 44], [268, 44]], "code"],
  ]);
  return (
    <svg className="schema schema-phone" viewBox="0 0 400 600" aria-hidden="true" data-flows={flows}>
      <rect x="0" y="0" width="400" height="600" rx="8" className="plate" />
      <g className="k0">
        <rect x="136" y="456" width="128" height="80" rx="4" className="obj" />
        <Logo name="claudecode" x="150" y="472" w="32" h="32" />
        <Logo name="opencode" x="218" y="472" w="32" h="32" />
        <path d="M120 560 H280 L264 536 H136 Z" className="obj" />
        <text x="200" y="584" className="node">Your agent</text>
      </g>
      <g className="k0">
        <Rack {...R} uy={uy} uh={uh} pad={pad} />
        <rect x="164" y={cy[0] - 3} width="76" height="6" rx="2" className="slot" />
        <rect x="312" y="248" width="32" height="160" rx="4" className="obj" />
        {Array.from({ length: 6 }, (_, i) => <line key={i} x1="312" y1={272 + i * 24} x2="344" y2={272 + i * 24} className="detail" />)}
        <text x="328" y="234" className="node-s">Network</text>
      </g>
      <g className="k1">
        <line x1="96" y1="496" x2="136" y2="496" className="ln-code draw-xr" />
        <line x1="96" y1={cy[0]} x2="96" y2="496" className="ln-code draw-y" />
        <line x1="96" y1={cy[0]} x2={R.x} y2={cy[0]} className="ln-code draw-x" />
      </g>
      <rect x={R.x + pad - 1} y={uy[0] - 1} width={R.w - pad * 2 + 2} height={uh + 2} rx="2" className="unit-on u1-on mv" />
      <g className="m1 mv" data-dx={164 - 96} data-dy={cy[0] - 496}>
        <rect x="86" y="489" width="20" height="14" rx="2" className="code-block" />
      </g>
      <g className="k2">
        <circle cx="200" cy="56" r="24" className="obj" />
        <Logo name="hedera" x="184" y="40" w="32" h="32" />
        <text x="200" y="100" className="node-s">Hedera</text>
        <line x1="200" y1="112" x2="200" y2={R.y} className="ln-proof draw-y" />
        <g className="pop"><circle cx={R.x + R.w} cy={R.y} r="13" className="seal-proof" /><path d={`M${R.x + R.w - 6} ${R.y} l4 5 l8 -9`} className="check-ink" /></g>
      </g>
      <rect x="195" y={R.y - 10} width="10" height="10" className="m2 mv pk-proof" data-dy="-48" />
      <rect x={R.x + 3} y={R.y + 3} width={R.w - 6} height={R.h - 6} rx="2" className="door k3-door" />
      <g className="k0">
        <rect x={R.x + 22} y={cy[1] - 17} width="34" height="34" rx="2" className="chip-body" />
        <Logo name="intel" x={R.x + 25} y={cy[1] - 14} w="28" h="28" className="ink-logo" />
        <text x={R.x + 66} y={cy[1] + 5} className="tdx-s">TDX</text>
      </g>
      <g className="k3">
        <path d={`M${R.x - 7} ${R.y - 2} v-6 a7 7 0 0 1 14 0 v6`} className="shackle" />
        <rect x={R.x - 11} y={R.y - 3} width="22" height="17" rx="3" className="lock-body" />
      </g>
      <g className="k4">
        <line x1={R.x + R.w} y1={cy[2]} x2="312" y2={cy[2]} className="ln-threat draw-x" />
        <g className="pop"><rect x="309" y={cy[2] - 10} width="6" height="20" className="breach" /><Pill x={328} y={432} text="unreachable" role="threat" /></g>
      </g>
      <g className="m4 mv" data-dx={312 - (R.x + R.w + 3) - 22}>
        <rect x={R.x + R.w + 3} y={cy[2] - 8} width="22" height="16" rx="2" className="env-red" />
      </g>
      <g className="k5">
        <line x1="200" y1="412" x2="200" y2="456" className="ln-money draw-y" />
        <g className="pop"><Pill x={160} y={432} text="x402" role="money" /></g>
      </g>
      <g className="m5 mv" data-dx="0" data-dy="-36">
        <circle cx="200" cy="448" r="10" className="coin" />
        <Logo name="usdc" x="192" y="440" w="16" h="16" className="money-logo" />
      </g>
      <g className="k6">
        <line x1="248" y1="44" x2="248" y2={R.y} className="ln-code draw-y" />
        <line x1="248" y1="44" x2="272" y2="44" className="ln-code draw-x" />
        <rect x="272" y="24" width="120" height="40" rx="4" className="obj" />
        <text x="332" y="49" className="node-s">HashScan</text>
        <g className="pop"><rect x="268" y="20" width="128" height="48" rx="6" className="ok-ring" /></g>
      </g>
      <g className="m6 mv" data-dy={44 - R.y + 8} data-dx="14">
        <path d={`M240 ${R.y - 16} h16 v16 l-4 -3 l-4 3 l-4 -3 l-4 3 z`} className="ticket" />
      </g>
      <Packets />
    </svg>
  );
}


/** L'exécution scellée, ligne à ligne au fil des pas du schéma, jusqu'à « network unreachable ». Reconstitution. */
function RunLog() {
  return (
    <div className="runlog calm" data-state="idle" aria-label="Sealed run, a reconstruction">
      <p className="rl-head"><span className="rl-name">Sealed run</span><span className="rl-status"><i aria-hidden="true" /><span className="rl-status-t">Running</span></span></p>
      <ol className="rl-lines">
        {RUN.map((l, k) => <li key={k} className={`rl-line${l.threat ? " rl-threat" : ""}`} data-from={l.from} data-on="0">{l.text}</li>)}
      </ol>
      <p className="rl-note">A reconstruction</p>
    </div>
  );
}
function runLog(s: HTMLElement, i: number) {
  const box = s.querySelector<HTMLElement>(".runlog");
  if (!box) return;
  const shown = i >= 2 && i < CONSOLE_FROM;
  box.dataset.state = shown ? RUN_STATUS(i)[0] : "idle";
  const t = box.querySelector<HTMLElement>(".rl-status-t");
  if (t) t.textContent = RUN_STATUS(i)[1];
  const lines = Array.from(box.querySelectorAll<HTMLElement>(".rl-line"));
  let last: HTMLElement | null = null;
  lines.forEach((l) => { const on = i >= Number(l.dataset.from); l.dataset.on = on ? "1" : "0"; l.removeAttribute("data-last"); if (on) last = l; });
  (last as HTMLElement | null)?.setAttribute("data-last", "1");
}
