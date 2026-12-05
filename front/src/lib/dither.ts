// La trame de Bayer 4 × 4 des textures du marché, sans DOM : les cases allumées d'une rampe ou d'une tache. Sert à
// MarketFx.ts (dans une toile) et aux textures fixes de src/assets/tx/ (test/textures.test.ts les écrit et les vérifie),
// qui remplacent les images data: que la politique de sécurité du site refuse (img-src 'self').
export const B4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export type DitherOpts = { w: number; h: number; cell?: number; kind: "v" | "h" | "radial" | "flat"; from?: number; to?: number; max?: number };

/** Les cases allumées, en pixels : [x, y] du coin haut gauche de chaque case de `cell` px. */
export function ditherCells(o: DitherOpts): [number, number][] {
  const cell = o.cell ?? 2;
  const cols = Math.ceil(o.w / cell), rows = Math.ceil(o.h / cell), from = o.from ?? 0, to = o.to ?? 1, max = o.max ?? 1;
  const out: [number, number][] = [];
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    let t: number;
    if (o.kind === "v") t = from + (to - from) * (y / (rows - 1));
    else if (o.kind === "h") t = from + (to - from) * (x / (cols - 1));
    else if (o.kind === "radial") { const dx = x / (cols - 1) - 0.5, dy = y / (rows - 1) - 0.5; t = Math.max(0, 1 - Math.hypot(dx, dy) * 2); t = t * t; }
    else t = from;
    if ((B4[(y % 4) * 4 + (x % 4)] as number) / 16 < t * max) out.push([x * cell, y * cell]);
  }
  return out;
}

/** La même texture en SVG (un fichier servi par le site, pas une image data:). */
export function ditherSvg(color: string, o: DitherOpts): string {
  const cell = o.cell ?? 2;
  const rects = ditherCells(o).map(([x, y]) => `<rect x="${x}" y="${y}" width="${cell}" height="${cell}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${o.w}" height="${o.h}" viewBox="0 0 ${o.w} ${o.h}" shape-rendering="crispEdges"><g fill="${color}">${rects}</g></svg>\n`;
}

/** Les textures fixes du marché : nom du fichier dans src/assets/tx/, jeton de couleur (tokens.css), trame. */
export const FIXED_TEXTURES: { file: string; token: string; opts: DitherOpts }[] = [
  { file: "floor-top.svg", token: "--c-cream", opts: { w: 8, h: 120, kind: "v", from: 0.5, to: 0, cell: 2 } },
  { file: "floor.svg", token: "--c-foam", opts: { w: 8, h: 160, kind: "v", from: 0, to: 0.55, cell: 2 } },
];
