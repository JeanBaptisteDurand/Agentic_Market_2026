// La construction du front (Vite 7, React 19, Tailwind 4). La politique de sécurité est celle du site entier
// (web/csp.ts : une seule liste, que le Caddy du serveur envoie aussi) : `vite preview` l'envoie en en-tête, pour que
// la vérification dans un vrai navigateur (front/check/) tourne sous la politique servie, et la page construite la
// porte aussi en balise meta (sans frame-ancestors, qu'une balise meta ne peut pas porter).
// En développement, /api va à l'indexeur, /demo-runner/ au lanceur de démo et /attacker/ au faux attaquant, sur cette
// machine (mêmes ports et mêmes variables que web/vite.config.ts).
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import { SITE_CSP, SITE_CSP_META } from "../web/csp.ts";

/** La page construite porte la politique en balise meta ; jamais le serveur de développement (son rechargement à chaud a besoin de code en ligne). */
function cspMeta(): Plugin {
  return {
    name: "csp-meta",
    apply: "build",
    transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: SITE_CSP_META }, injectTo: "head-prepend" }],
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), cspMeta()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    host: "0.0.0.0", port: 5321, strictPort: true, allowedHosts: true,
    proxy: {
      "/api": `http://127.0.0.1:${process.env.API_PORT ?? 8788}`,
      "/attacker/": { target: `http://127.0.0.1:${process.env.ATTACKER_PORT ?? 8787}`, rewrite: (path) => path.replace(/^\/attacker/, "") },
      "/demo-runner/": { target: `http://127.0.0.1:${process.env.DEMO_RUNNER_PORT ?? 8789}`, rewrite: (path) => path.replace(/^\/demo-runner/, "") },
    },
  },
  preview: { headers: { "Content-Security-Policy": SITE_CSP } },
  // aucune ressource en data: (les polices, les images) : la politique du site les refuse
  build: { assetsInlineLimit: 0, chunkSizeWarningLimit: 1400 },
});
