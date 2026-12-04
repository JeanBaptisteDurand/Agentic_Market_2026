import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { createFaucetApp, type FaucetAppDeps } from "./app.ts";
import { forwardedAddress, socketAddress } from "./clientKey.ts";

export type RunningFaucet = { origin: string; close: () => Promise<void> };

/** Listens on `host:port` (127.0.0.1 by default: reach it through the reverse proxy). */
export async function startFaucet(deps: Omit<FaucetAppDeps, "clientAddress"> & { host?: string; port?: number; trustProxy?: boolean }): Promise<RunningFaucet> {
  const { host = "127.0.0.1", port = 8788, trustProxy = false, ...rest } = deps;
  const app = createFaucetApp({ ...rest, clientAddress: trustProxy ? forwardedAddress : socketAddress });
  const server = createAdaptorServer({ fetch: app.fetch, hostname: host }) as Server;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return {
    origin: `http://${address.family === "IPv6" ? `[${address.address}]` : address.address}:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
