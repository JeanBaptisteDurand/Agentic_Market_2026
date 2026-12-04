/** The parent's side of `gatewayChild.ts`: start it, send it commands, stop it. */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Memory } from "./harness.ts";

export type ChildStats = { memory: Memory; peakRssMb: number; largeHeld: number; providerCalls: number; settled: number };

export type GatewayChild = {
  origin: string;
  hpkePublicKey: Uint8Array;
  command(type: "stats" | "hold" | "release" | "gc"): Promise<ChildStats>;
  stop(): Promise<void>;
};

export async function startGatewayChild(options: Record<string, unknown> = {}): Promise<GatewayChild> {
  const child = fork(fileURLToPath(new URL("./gatewayChild.ts", import.meta.url)), [JSON.stringify(options)], { execArgv: ["--expose-gc"], stdio: ["ignore", "inherit", "inherit", "ipc"] });
  let next = 1;
  const pending = new Map<number, (data: unknown) => void>();
  const ready = new Promise<{ origin: string; hpke: string }>((resolve, reject) => {
    pending.set(0, (data) => resolve(data as { origin: string; hpke: string }));
    child.once("exit", (code) => reject(new Error(`the gateway child exited (${code})`)));
  });
  child.on("message", (raw) => {
    const { id, data } = raw as { id: number; data: unknown };
    pending.get(id)?.(data);
    pending.delete(id);
  });
  const { origin, hpke } = await ready;
  return {
    origin,
    hpkePublicKey: new Uint8Array(Buffer.from(hpke, "hex")),
    command(type) {
      const id = next++;
      return new Promise<ChildStats>((resolve) => {
        pending.set(id, (data) => resolve(data as ChildStats));
        child.send({ id, type });
      });
    },
    stop: () =>
      new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        child.disconnect();
        setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
      }),
  };
}
