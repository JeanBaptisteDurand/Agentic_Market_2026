// Les reçus de la partie « Receipts » (dixième tour : « je les trouve pas très beaux, refais-les »).
// Base : @magicui/animated-list (https://magicui.design/r/animated-list.json, MIT), adaptée : rangée horizontale qui
// défile de côté au défilement sous le titre verrouillé, déformée par la vitesse (DialKit, voir App.tsx) ; un reçu
// entre par la gauche en poussant les autres (ressort Motion stiffness 380, damping 32), un toutes les 5,2 s au plus,
// rien ne bouge hors écran.
// Chaque reçu est un ticket de caisse : bords haut et bas en dents, en-tête, lignes à points de conduite, total en
// USDC avec le vrai symbole, identifiant de transaction au format du mirror node, un code-barres tiré de cet
// identifiant, le lien HashScan. Depuis le 5/12 ce sont les vrais : les derniers appels payés et réglés sur Hedera
// testnet, relus toutes les 12 s (src/data/api.ts, receipts) ; avec ?demo=1, des reçus d'exemple tamponnés « Example ».
import { prefersReduced } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { dayOf, timeOf, type Receipt } from "@/data/feed";
import { api } from "@/data/api";
import { BRAND } from "@/lib/brand";
import { Logo } from "@/components/Logo";

const POLL_MS = 12_000;

/** 6/12 (testeurs : « les boutons couvrent le texte et ne font rien ») : où en est la rangée. Newer ne s'allume que s'il
 *  reste des reçus plus récents à gauche, Older que s'il en reste à droite ; sans débordement, pas de boutons du tout
 *  (jamais un bouton qui ne fait rien). */
export function rowEnds(el: { scrollLeft: number; clientWidth: number; scrollWidth: number }) {
  const overflow = el.scrollWidth - el.clientWidth > 2;
  return { overflow, newer: overflow && el.scrollLeft > 2, older: overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 2 };
}

// bords en dents de 5 px, en haut et en bas (clip-path)
const T = 22;
const zig = (y0: string, sign: 1 | -1) => Array.from({ length: T * 2 + 1 }, (_, i) => `${((i / (T * 2)) * 100).toFixed(3)}% calc(${y0} ${sign > 0 ? "+" : "-"} ${i % 2 ? 0 : 5}px)`);
const TORN = `polygon(${[...zig("0%", 1), ...zig("100%", -1).reverse()].join(", ")})`;
const TILT = [0, 0.6, 0, -0.8, 0, 0.4, 0, -0.5, 0];

/** Un code-barres déterministe tiré de l'identifiant (décor, pas un code lisible). */
function Bars({ seed }: { seed: string }) {
  let h = 2166136261;
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  for (let i = 0; x < 200; i++) {
    h ^= seed.charCodeAt(i % seed.length) + i; h = Math.imul(h, 16777619) >>> 0;
    const w = 1 + (h % 3), gap = 1 + ((h >> 3) % 3);
    bars.push({ x, w }); x += w + gap;
  }
  return (
    <svg className="rc-bars" viewBox="0 0 200 30" preserveAspectRatio="none" aria-hidden="true">
      {bars.map((b, i) => <rect key={i} x={b.x} y="0" width={b.w} height="30" />)}
    </svg>
  );
}

export function Receipts() {
  const [items, setItems] = useState<Receipt[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const box = useRef<HTMLOListElement>(null);
  const visible = useRef(false);
  const [ends, setEnds] = useState({ overflow: false, newer: false, older: false });
  const measure = () => { if (box.current) { const e = rowEnds(box.current); setEnds((o) => (o.overflow === e.overflow && o.newer === e.newer && o.older === e.older ? o : e)); } };
  // la rangée change (un reçu entre, la fenêtre change de taille, la rangée défile) : les boutons suivent
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    const t = window.setTimeout(measure, 700); // après l'entrée des reçus (ressort de Motion)
    return () => { ro.disconnect(); el.removeEventListener("scroll", measure); window.clearTimeout(t); };
  }, [items]);
  const slide = (dir: 1 | -1) => box.current?.scrollBy({ left: dir * box.current.clientWidth * 0.8, behavior: prefersReduced() ? "auto" : "smooth" });

  useEffect(() => {
    let alive = true;
    const load = () => api.receipts().then(
      (xs) => {
        if (!alive) return;
        // une même transaction peut porter deux lignes de livre (2026-12-05) : un reçu par transaction
        const seen = new Set<string>();
        const one = xs.filter((r) => (seen.has(r.transaction_id) ? false : (seen.add(r.transaction_id), true)));
        setItems(one.slice(0, 9)); setStatus(one.length ? "ready" : "empty");
      },
      // une lecture manquée garde les reçus déjà montrés ; sans rien encore, l'état le dit
      () => { if (alive) setStatus((s) => (s === "ready" ? s : "error")); },
    );
    void load();
    const io = new IntersectionObserver(([e]) => (visible.current = e.isIntersecting));
    if (box.current) io.observe(box.current);
    const id = window.setInterval(() => {
      if (!visible.current || document.hidden) return;
      // au clavier ou au survol, la rangée ne bouge pas sous la main (un reçu en focus ne disparaît pas)
      if (box.current?.matches(":hover, :focus-within")) return;
      void load();
    }, POLL_MS);
    return () => { alive = false; io.disconnect(); window.clearInterval(id); };
  }, []);

  return (
    <div className="receipts-block">
    {status !== "ready" && (
      <p className="note calm receipts-state" role={status === "error" ? "alert" : "status"}>
        {status === "loading" ? "Reading the newest paid calls from Hedera…" : status === "empty" ? "No paid call is settled on Hedera yet. They appear here as they happen." : "Our indexer cannot be reached right now. Every call stays on HashScan."}
      </p>
    )}
    {/* 2026-12-05 : la rangée défile d'elle-même, à la souris (boutons, barre fine) et au clavier ; la page ne s'y arrête plus.
        6/12 : les boutons sont posés au-dessus de la rangée, dans le flux (ils ne recouvrent plus rien), et s'éteignent au bout
        (RL-2 : par aria-disabled, le focus du clavier reste sur le bouton au lieu de tomber sur la page) */}
    {status === "ready" && ends.overflow && (
      <div className="receipts-nav" data-front-free>
        <button type="button" className="rc-nav" aria-controls="receipts-row" aria-disabled={!ends.newer} onClick={() => { if (ends.newer) slide(-1); }}>
          <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>Newer
        </button>
        <button type="button" className="rc-nav" aria-controls="receipts-row" aria-disabled={!ends.older} onClick={() => { if (ends.older) slide(1); }}>
          Older<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
        </button>
      </div>
    )}
    <ol ref={box} id="receipts-row" className="receipts" aria-label={api.demo ? "Recent calls, example data" : "Recent paid calls on Hedera testnet"}>
      <AnimatePresence initial={false}>
        {items.slice(0, 9).map((r, i) => (
          <motion.li
            key={r.transaction_id}
            layout
            className="receipt"
            style={{ clipPath: TORN, rotate: TILT[i % TILT.length] }}
            initial={{ x: "-110%" }}
            animate={{ x: 0 }}
            exit={{ x: "40%", y: "30%" }}
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
          >
            <a className="rc-card" href={r.hashscan_url} target="_blank" rel="noreferrer" aria-label={`${r.skill}: ${r.amount_usdc} USDC, ${timeOf(r)} UTC. View the payment on HashScan`}>
            <div className="rc-head">
              <span className="rc-brand">{BRAND.displayName}<span className="rc-kind">call receipt</span></span>
              {api.demo && <span className="rc-sim">Example</span>}
            </div>
            <hr className="rc-rule" />
            <dl className="rc-rows">
              <dt>Skill</dt><dd>{r.skill}</dd>
              <dt>Machine</dt><dd>{r.machine}</dd>
              <dt>Sealed in</dt><dd>Intel TDX</dd>
              <dt>Checked by</dt><dd>Hedera</dd>
              <dt>Network</dt><dd>{r.network}</dd>
              <dt>Time</dt><dd>{dayOf(r) ? `${dayOf(r)}, ` : ""}{timeOf(r)} UTC</dd>
            </dl>
            <hr className="rc-rule" />
            <div className="rc-total">
              <span className="rc-total-l">Paid</span>
              <span className="rc-amount"><Logo name="usdc" x={0} y={0} w={22} h={22} className="rc-usdc" standalone />{r.amount_usdc}<small>USDC</small></span>
            </div>
            <p className="rc-tx">{r.transaction_id}</p>
            <Bars seed={r.transaction_id} />
            <span className="rc-link">View on HashScan</span>
            </a>
          </motion.li>
        ))}
      </AnimatePresence>
    </ol>
    </div>
  );
}
