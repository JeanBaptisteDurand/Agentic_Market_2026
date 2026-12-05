// Les pièces des schémas, à la norme de schéma de Florent (design/refs/schemas.md, schémas « type IBM ») : grille de 8,
// objets en multiples de 48, une couleur doublée d'un style de trait par rôle (pointillé crème le flux, tirets verts la
// preuve, trait plein ocre l'argent, pointillé rouge ce qui est bloqué), pastilles mono sur les connecteurs, étiquettes
// de nœud en capitales sous le nœud, une légende. Partagées par la page Technologie et « Built for Hedera » (accueil).
// Styles : scene.css, sous :is(.schema, .schema-kit). Aucun accès au navigateur au chargement (rendu côté serveur testé).
import gsap from "gsap";

export type Role = "code" | "proof" | "threat" | "money";

/** Une pastille sur un connecteur : fond encre plein qui coupe le trait, contour 1 px de la couleur du rôle. */
export function Pill({ x, y, text, role, className = "" }: { x: number; y: number; text: string; role: Role; className?: string }) {
  const w = Math.round(text.length * 9.2 + 20);
  return (
    <g className={`pill pill-${role} ${className}`}>
      <rect x={x - w / 2} y={y - 13} width={w} height="26" rx="4" />
      <text x={x} y={y + 5}>{text}</text>
    </g>
  );
}

/** Une baie de serveur : cadre 2 px, des unités 1 px (trois fentes, un voyant carré). */
export function Rack({ x, y, w, h, uy, uh, pad }: { x: number; y: number; w: number; h: number; uy: number[]; uh: number; pad: number }) {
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

/** La légende : un style de trait par rôle. */
export function Legend({ y, x = 48, step = 216, items }: { y: number; x?: number; step?: number; items?: [Role, string][] }) {
  const list = items ?? [["code", "flow"], ["proof", "verified"], ["money", "payment"], ["threat", "blocked"]];
  return (
    <g className="legend">
      {list.map(([role, t], i) => (
        <g key={role + t}>
          <line x1={x + i * step} y1={y} x2={x + 40 + i * step} y2={y} className={`ln-${role}`} />
          <text x={x + 52 + i * step} y={y + 4}>{t}</text>
        </g>
      ))}
    </g>
  );
}

/** Une puce Intel TDX posée sur une unité (le même dessin que le schéma de l'accueil). */
export function Chip({ x, cy, size = 44, label = "TDX" }: { x: number; cy: number; size?: number; label?: string }) {
  return (
    <g>
      <rect x={x} y={cy - size / 2} width={size} height={size} rx="2" className="chip-body" />
      {[-size * 0.27, 0, size * 0.27].map((o) => <g key={o}><line x1={x - 6} y1={cy + o} x2={x} y2={cy + o} className="pin" /><line x1={x + size} y1={cy + o} x2={x + size + 6} y2={cy + o} className="pin" /></g>)}
      <text x={x + size + 20} y={cy + 5} className="tdx">{label}</text>
    </g>
  );
}

/** Un paquet carré qui circule sur un connecteur. */
export const Packet = ({ role, className = "" }: { role: Role; className?: string }) => <rect className={`pk pk-${role} ${className}`} width="10" height="10" opacity="0" />;

/**
 * Une boucle douce (sans défilement) : chaque connecteur s'allume à son tour, les autres restent à 45 %, un paquet le
 * parcourt ; puis tout se rallume un temps (le récapitulatif). Mouvement réduit : rien ne bouge, tout reste allumé.
 * `steps[i]` : le groupe à allumer et le trajet du paquet, en unités du viewBox.
 */
export function loopSchema(svg: SVGSVGElement, steps: { group: string; path: number[][]; packet: string }[], beat = 1.7) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const q = (sel: string) => Array.from(svg.querySelectorAll<SVGElement>(sel));
  const all = steps.map((s) => s.group).join(", ");
  const tl = gsap.timeline({ repeat: -1, defaults: { ease: "none" } });
  steps.forEach((s, i) => {
    const at = i * beat;
    tl.to(q(all), { opacity: 0.45, duration: 0.25 }, at).to(q(s.group), { opacity: 1, duration: 0.25 }, at);
    const pk = q(s.packet);
    const [first, ...rest] = s.path;
    tl.fromTo(pk, { x: first![0]! - 5, y: first![1]! - 5, opacity: 1 }, { keyframes: [...rest.map((p) => ({ x: p[0]! - 5, y: p[1]! - 5, duration: (beat - 0.5) / rest.length })), { opacity: 0, duration: 0.1 }], immediateRender: false }, at + 0.2);
  });
  tl.to(q(all), { opacity: 1, duration: 0.3 }, steps.length * beat).to({}, { duration: 1.2 });
  return () => { tl.kill(); };
}
