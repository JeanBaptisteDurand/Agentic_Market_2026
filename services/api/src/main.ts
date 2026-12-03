/**
 * Starts the indexer and its HTTP server: `pnpm --filter @am/api start` (settings: src/config.ts).
 * It prints its start-up line only; it holds no key.
 */
import { serve } from "@hono/node-server";
import { createMirrorNodeClient } from "@am/sdk";
import { createApp } from "./app.ts";
import { configFromEnv } from "./config.ts";
import { Indexer } from "./indexer.ts";

const config = configFromEnv();
const indexer = new Indexer({ config, mirror: createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl }) });
indexer.start();
const server = serve({ fetch: createApp(indexer).fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`indexer listening on http://${config.host}:${info.port} (refresh every ${config.refreshMs} ms)`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    indexer.stop();
    server.close(() => process.exit(0));
  });
}
