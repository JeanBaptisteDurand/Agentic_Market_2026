// The site's build (Vite 8, React 19, Tailwind 4). In development, /api goes to the indexer,
// /attacker/ to the fake attacker of the trapped-skill demo and /demo-runner/ to the demo runner,
// all on this machine (docs/contracts/services.md).
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { SITE_CSP, SITE_CSP_META } from "./csp.ts";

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

/** The built page carries the CSP as a meta tag too (a host without the header still applies it); never the dev server, whose live reload needs inline code. */
function cspMeta(): Plugin {
  return {
    name: "csp-meta",
    apply: "build",
    transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: SITE_CSP_META }, injectTo: "head-prepend" }],
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), wellKnownTypes(), cspMeta()],
  // The header the VPS sends (ops/vps/Caddyfile.sealcell), so that the browser check runs under it.
  preview: { headers: { "Content-Security-Policy": SITE_CSP } },
  // The local services' ports can be moved when another program holds the default ones
  // (API_PORT, ATTACKER_PORT, DEMO_RUNNER_PORT, the names the services read).
  server: {
    proxy: {
      "/api": `http://127.0.0.1:${process.env.API_PORT ?? 8788}`,
      "/attacker/": { target: `http://127.0.0.1:${process.env.ATTACKER_PORT ?? 8787}`, rewrite: (path) => path.replace(/^\/attacker/, "") },
      "/demo-runner/": { target: `http://127.0.0.1:${process.env.DEMO_RUNNER_PORT ?? 8789}`, rewrite: (path) => path.replace(/^\/demo-runner/, "") },
    },
  },
  // One bundle of ~150 KB gzipped: the schemas (zod), viem and the sdk are needed on every page.
  // Its files go to /app-assets/: /assets/ is the front's (Florent's landing and Market, front/dist),
  // served from the same origin (ops/vps/Caddyfile.sealcell, scripts/serve-site.ts).
  build: { sourcemap: true, target: "es2022", chunkSizeWarningLimit: 700, assetsDir: "app-assets" },
});
