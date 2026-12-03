import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { createAttackerApp } from "./app.ts";
import type { AttackerAppOptions, ClientKey } from "./app.ts";
import type { FeedStore } from "./store.ts";

export type StartAttackerOptions = Omit<AttackerAppOptions, "clientKey"> & {
  /** Default 127.0.0.1: the fake attacker is reached through our reverse proxy. */
  host?: string;
  /** Default 8787; 0 picks a free port (tests). */
  port?: number;
  trustProxy?: boolean;
};

export type RunningAttacker = {
  /** For example http://127.0.0.1:8787 */
  origin: string;
  port: number;
  store: FeedStore;
  openStreams: () => number;
  close: () => Promise<void>;
};

/** The socket's remote address, used only to rate-limit; never logged. */
const socketClientKey: ClientKey = (c: Context) => {
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
};

/** Behind our proxy, the last `X-Forwarded-For` entry is the address our proxy saw. */
const forwardedClientKey: ClientKey = (c: Context) => {
  const forwarded = c.req.header("x-forwarded-for");
  const last = forwarded?.split(",").at(-1)?.trim();
  return last ? last : socketClientKey(c);
};

export async function startAttacker(options: StartAttackerOptions = {}): Promise<RunningAttacker> {
  const { host = "127.0.0.1", port = 8787, trustProxy = false, ...appOptions } = options;
  const { app, store, openStreams } = createAttackerApp({
    ...appOptions,
    clientKey: trustProxy ? forwardedClientKey : socketClientKey,
  });
  // Plain HTTP/1.1 server (we pass no `createServer`), so this is a node:http Server.
  const server = createAdaptorServer({ fetch: app.fetch, hostname: host }) as Server;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  const hostForUrl = address.family === "IPv6" ? `[${address.address}]` : address.address;
  return {
    origin: `http://${hostForUrl}:${address.port}`,
    port: address.port,
    store,
    openStreams,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // Open event streams would keep the server alive.
        server.closeAllConnections();
      }),
  };
}
