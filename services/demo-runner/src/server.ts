import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { createDemoRunnerApp, type ClientKey, type DemoRunnerDeps } from "./app.ts";

/** The socket's address; never logged. */
export const socketClient: ClientKey = (c) => {
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
};

/** Behind our reverse proxy only: the last `X-Forwarded-For` entry (the one our proxy wrote). */
export const forwardedClient: ClientKey = (c) => c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() || socketClient(c);

export type RunningDemoRunner = { origin: string; close: () => Promise<void> };

export async function startDemoRunner(deps: Omit<DemoRunnerDeps, "clientKey"> & { host?: string; port?: number; trustProxy?: boolean }): Promise<RunningDemoRunner> {
  const { host = "127.0.0.1", port = 8789, trustProxy = false, ...rest } = deps;
  const app = createDemoRunnerApp({ ...rest, clientKey: trustProxy ? forwardedClient : socketClient });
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
