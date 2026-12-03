// The site's build (Vite 8, React 19, Tailwind 4). In development, /api goes to the indexer and
// /attacker/ to the fake attacker of the trapped-skill demo, both on this machine.
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8788",
      "/attacker/": { target: "http://127.0.0.1:8787", rewrite: (path) => path.replace(/^\/attacker/, "") },
    },
  },
  // One bundle of ~150 KB gzipped: the schemas (zod), viem and the sdk are needed on every page.
  build: { sourcemap: true, target: "es2022", chunkSizeWarningLimit: 700 },
});
