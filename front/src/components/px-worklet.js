// Le masque des titres en pixels (PixelTitle.ts, qui charge ce fichier par son adresse sous /assets/), dessiné par une worklet de peinture CSS : la même
// trame de Bayer 8 × 8 qui balaie de gauche à droite, le grain de 8, puis 4, puis 2 px. Une worklet est chargée comme
// un script du site (script-src 'self') et ne produit aucune image data: ni blob: : la politique de sécurité du site
// la laisse passer. Entrées : --px-p (avancée, 0 à 1).
const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];

registerPaint(
  "px-mask",
  class {
    static get inputProperties() {
      return ["--px-p"];
    }
    paint(ctx, size, props) {
      const p = parseFloat(String(props.get("--px-p"))) || 0;
      const cell = p < 0.35 ? 8 : p < 0.65 ? 4 : 2;
      const cols = Math.ceil(size.width / cell), rows = Math.ceil(size.height / cell);
      ctx.fillStyle = "#000";
      for (let cy = 0; cy < rows; cy++) {
        for (let cx = 0; cx < cols; cx++) {
          const thr = (BAYER[(cy % 8) * 8 + (cx % 8)] / 64) * 0.45 + (cx / cols) * 0.5;
          if (p * 1.05 > thr) ctx.fillRect(cx * cell, cy * cell, cell, cell);
        }
      }
    }
  },
);
