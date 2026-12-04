/**
 * Serves a fetch handler (a Hono app, a gateway's front door) on 127.0.0.1 with the same Node
 * HTTP server the services use in production (`@hono/node-server`, plain `node:http`), so the
 * load goes through real sockets: keep-alive, client disconnects, slow clients.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";

export type Served = { origin: string; server: Server; close(): Promise<void> };

export async function serveFetch(fetch: (request: Request) => Response | Promise<Response>): Promise<Served> {
  const server = createAdaptorServer({ fetch: (request: Request) => fetch(request), hostname: "127.0.0.1", createServer }) as Server;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
