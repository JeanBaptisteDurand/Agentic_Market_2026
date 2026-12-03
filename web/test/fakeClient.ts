import type { ApiClient } from "../src/api/client.ts";
import { createDemoClient } from "../src/api/demo.ts";

/** The demo data as a live client (demo: false), with some answers replaced. */
export function fakeClient(over: Partial<ApiClient> = {}): ApiClient {
  return { ...createDemoClient(), demo: false, ...over };
}
