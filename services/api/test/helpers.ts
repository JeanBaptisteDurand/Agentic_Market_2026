import { createMirrorNodeClient, isHashscanUrl } from "@am/sdk";
import { createApp } from "../src/app.ts";
import { Indexer } from "../src/indexer.ts";
import { NOW, buildWorld, type World } from "./world.ts";

export type Started = {
  world: World;
  indexer: Indexer;
  get(path: string): Promise<{ status: number; json: any; text: string; headers: Headers }>;
  setNow(seconds: number): void;
};

/** Builds the world (then `prepare`), runs one refresh at `NOW`, and serves the app in memory. */
export async function start(options: Parameters<typeof buildWorld>[0] & { /** Changes the world before the first refresh. */ prepare?: (world: World) => void } = {}): Promise<Started> {
  const world = await buildWorld(options);
  options.prepare?.(world);
  let now = NOW;
  const mirror = createMirrorNodeClient({ baseUrl: world.config.mirrorNodeUrl, fetch: world.mirror.fetch });
  const indexer = new Indexer({ config: world.config, mirror, now: () => now * 1000 });
  await indexer.refresh();
  const app = createApp(indexer);
  return {
    world,
    indexer,
    async get(path: string) {
      const response = await app.request(`http://api.test${path}`);
      const text = await response.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: response.status, json, text, headers: response.headers };
    },
    setNow(seconds: number) {
      now = seconds;
    },
  };
}

/** Every string of a JSON value. */
export function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value !== null && typeof value === "object") Object.values(value).forEach((v) => strings(v, out));
  return out;
}

/** Every HashScan link of a JSON value is of an allowed form, without `@`. */
export function hashscanLinksOk(value: unknown): { ok: boolean; bad: string[] } {
  const bad = strings(value).filter((s) => s.includes("hashscan") && !isHashscanUrl(s));
  return { ok: bad.length === 0, bad };
}
