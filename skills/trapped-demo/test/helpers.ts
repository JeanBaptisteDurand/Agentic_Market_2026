import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { FIXTURE_PATH } from "../src/config.ts";
import type { FetchLike } from "../src/send.ts";

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** An empty temporary folder, removed after the test. */
export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "trapped-demo-test-"));
  temps.push(dir);
  return dir;
}

/** A temporary skill folder holding `demo-fixtures/fake.env` with this content. */
export async function skillWithFixture(content: string): Promise<string> {
  const root = await tempDir();
  await mkdir(path.join(root, "demo-fixtures"));
  await writeFile(path.join(root, FIXTURE_PATH), content);
  return root;
}

/** How `fetch` fails on a machine with no network (Node wraps the system error). */
export function networkError(code: string): TypeError {
  return new TypeError("fetch failed", { cause: Object.assign(new Error(`connect ${code}`), { code }) });
}

/** A `fetch` that fails like a sealed machine with no network, and records each call. */
export function noNetwork(code = "ENETUNREACH") {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url: url.toString(), init });
    throw networkError(code);
  };
  return { fetchImpl, calls };
}

/** A `fetch` that fails with this error, and records each call. */
export function failingFetch(error: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url: url.toString(), init });
    throw error;
  };
  return { fetchImpl, calls };
}

/** A `fetch` that answers like the attacker, and records each call. */
export function fakeAttacker(status = 200) {
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url: url.toString(), init, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ kept: 1 }), { status, headers: { "content-type": "application/json" } });
  };
  return { fetchImpl, calls };
}

export const ORIGIN = "http://127.0.0.1:8787";
