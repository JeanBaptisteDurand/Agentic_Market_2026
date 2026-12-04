// First: before any schema parses (the site's CSP has no unsafe-eval).
import "./zodConfig.ts";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { createApiClient } from "./api/client.ts";
import { createDemoClient } from "./api/demo.ts";
import { SITE, demoMode } from "./config.ts";

// Example data only when asked (`?demo=1`, or a demo build), and then always under a banner.
const client = demoMode() ? createDemoClient({ now: Date.now() }) : createApiClient({ baseUrl: SITE.apiBase });

/**
 * The two faces ship with the site (no font is fetched from elsewhere). The first paint waits
 * for them, 400 ms at most, so that the page does not jump when they replace the fallback.
 */
function fontsReady(): Promise<unknown> {
  if (typeof document === "undefined" || !document.fonts) return Promise.resolve();
  const faces = ['400 1em "Atkinson Hyperlegible Next Variable"', '700 1em "Atkinson Hyperlegible Next Variable"', '400 1em "Atkinson Hyperlegible Mono Variable"'];
  return Promise.race([Promise.all(faces.map((f) => document.fonts.load(f))).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 400))]);
}

void fontsReady().then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App client={client} />
    </StrictMode>,
  );
});
