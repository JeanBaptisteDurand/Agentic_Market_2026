import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { createApiClient } from "./api/client.ts";
import { createDemoClient } from "./api/demo.ts";
import { SITE, demoMode } from "./config.ts";

// Example data only when asked (`?demo=1`, or a demo build), and then always under a banner.
const client = demoMode() ? createDemoClient() : createApiClient({ baseUrl: SITE.apiBase });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);
