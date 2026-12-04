// The site's build (Vite 8, React 19, Tailwind 4). In development, /api goes to the indexer,
// /attacker/ to the fake attacker of the trapped-skill demo and /demo-runner/ to the demo runner,
// all on this machine (docs/contracts/services.md).
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** `/.well-known/ucp` has no extension: `vite preview` serves it as JSON, as Caddy does in production. */
function wellKnownTypes(): Plugin {
  return {
    name: "well-known-types",
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === "/.well-known/ucp") res.setHeader("Content-Type", "application/json");
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), wellKnownTypes()],
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8788",
      "/attacker/": { target: "http://127.0.0.1:8787", rewrite: (path) => path.replace(/^\/attacker/, "") },
      "/demo-runner/": { target: "http://127.0.0.1:8789", rewrite: (path) => path.replace(/^\/demo-runner/, "") },
    },
  },
  // One bundle of ~150 KB gzipped: the schemas (zod), viem and the sdk are needed on every page.
  build: { sourcemap: true, target: "es2022", chunkSizeWarningLimit: 700 },
});
