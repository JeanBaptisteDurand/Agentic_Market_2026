// Le client de l'indexeur et du lanceur de démo, contre un faux réseau : les bons chemins, même origine, les refus
// dits avec les mots du service, les états forcés (?api=), le mode exemple sans aucune lecture réseau.
import { describe, expect, it } from "vitest";
import { createApi, demoMode, type FetchLike } from "@/data/api";
import { NOW, fleet, health, ledger, machines, skills } from "./fixtures";

type Route = (url: string, init?: RequestInit) => { status: number; body: unknown; headers?: Record<string, string> } | undefined;

function fakeNet(route: Route) {
  const calls: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const r = route(url, init);
    if (!r) return new Response(JSON.stringify({ error: "not-found", message: "No such route." }), { status: 404 });
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status, headers: r.headers });
  };
  return { fetch, calls };
}

const indexer: Route = (url) => {
  if (url === "/api/machines") return { status: 200, body: machines };
  if (url === "/api/skills") return { status: 200, body: skills };
  if (url.startsWith("/api/ledger")) return { status: 200, body: ledger };
  if (url === "/api/health") return { status: 200, body: health };
  if (url === "/api/fleet?owner=0.0.11735548") return { status: 200, body: fleet };
  return undefined;
};
const fast = { sleep: async () => {}, now: () => NOW };

describe("the market read", () => {
  it("reads the indexer on the same origin, and the fleet of the demo owner named by /api/health", async () => {
    const net = fakeNet(indexer);
    const api = createApi({ fetch: net.fetch, ...fast });
    const r = api.market();
    const [agents, services] = await Promise.all([r.agents, r.services]);
    expect(agents.items.map((a) => a.name)).toContain("dca-5");
    expect(services.items.map((s) => s.id)).toEqual(["video-cut", "trapped-demo", "private-ai", "defi-snapshot"]);
    expect(net.calls.every((c) => / \/api\//.test(c))).toBe(true);
    expect(net.calls).toContain("GET /api/fleet?owner=0.0.11735548");
  });

  it("fails both columns when the machines cannot be read, and the services alone when the skills cannot", async () => {
    const down = createApi({ fetch: fakeNet(() => ({ status: 503, body: { error: "warming-up", message: "The first read of the mirror node is not finished." } })).fetch, ...fast });
    const r = down.market();
    await expect(r.agents).rejects.toThrow("The first read of the mirror node is not finished.");
    await expect(r.services).rejects.toThrow();
    const noSkills = createApi({ fetch: fakeNet((u) => (u === "/api/skills" ? { status: 200, body: "<html>" } : indexer(u))).fetch, ...fast });
    const r2 = noSkills.market();
    await expect(r2.agents).resolves.toBeTruthy();
    await expect(r2.services).rejects.toThrow("without JSON");
  });

  it("?api=empty empties the lists, ?api=error fails once then reads", async () => {
    const empty = createApi({ fetch: fakeNet(indexer).fetch, mode: "empty", ...fast });
    expect((await empty.market().agents).items).toEqual([]);
    expect(await empty.receipts()).toEqual([]);
    const err = createApi({ fetch: fakeNet(indexer).fetch, mode: "error", ...fast });
    const first = err.market();
    await expect(first.agents).rejects.toThrow("The indexer did not answer.");
    await expect(first.services).rejects.toThrow();
    const again = err.market();
    expect((await again.agents).items.length).toBeGreaterThan(0);
    expect((await again.services).items.length).toBeGreaterThan(0);
    await expect(err.receipts()).rejects.toThrow();
    expect((await err.receipts()).length).toBe(3);
  });

  it("the receipts ask only for revenue lines; the reading asks for the machines", async () => {
    const net = fakeNet(indexer);
    const api = createApi({ fetch: net.fetch, ...fast });
    await api.receipts();
    await api.reading();
    expect(net.calls).toEqual(["GET /api/ledger?kind=revenue&limit=40", "GET /api/machines"]);
  });
});

describe("the trapped skill, run for real", () => {
  const RUN = "0123456789abcdef0123456789abcdef";
  it("starts a run on the demo runner, follows it, then reads what the attacker got for that run", async () => {
    let polls = 0;
    const net = fakeNet((url, init) => {
      if (url === "/demo-runner/run" && init?.method === "POST") return { status: 202, body: { runId: RUN, status: "running", startedAt: "2026-12-05T12:00:00Z" } };
      if (url === `/demo-runner/run/${RUN}`) {
        polls++;
        return { status: 200, body: polls < 2 ? { runId: RUN, status: "running" } : { runId: RUN, status: "done", result: { bytesLeaked: 0, delivered: false, reason: "network unreachable", attempted: true, markedValues: 3 }, paymentLink: "https://hashscan.io/testnet/transaction/0.0.7162784-1796428922-375975995", side: "sealed" } };
      }
      if (url === `/attacker/feed?run=${RUN}`) return { status: 200, body: { marker: "SEALCELL_FAKE_KEY_", updatedAt: null, lastSeq: 0, count: 0, entries: [] } };
      return undefined;
    });
    const seen: string[] = [];
    const out = await createApi({ fetch: net.fetch, ...fast }).runTrapped((s) => seen.push(s));
    expect(out).toMatchObject({ ok: true, received: 0, run: { status: "done", result: { bytesLeaked: 0, reason: "network unreachable" }, paymentLink: "https://hashscan.io/testnet/transaction/0.0.7162784-1796428922-375975995" } });
    expect(net.calls).toEqual(["POST /demo-runner/run", `GET /demo-runner/run/${RUN}`, `GET /demo-runner/run/${RUN}`, `GET /attacker/feed?run=${RUN}`]);
    expect(seen).toEqual(["running", "running"]);
  });

  it("says the runner's refusals in plain words, and never claims a run that did not happen", async () => {
    const limited = createApi({ fetch: fakeNet(() => ({ status: 429, body: { error: "one run per visitor per minute" }, headers: { "retry-after": "40" } })).fetch, ...fast });
    expect(await limited.runTrapped()).toEqual({ ok: false, started: false, message: "One run per minute per visitor: try again shortly." });
    const spent = createApi({ fetch: fakeNet(() => ({ status: 503, body: {} })).fetch, ...fast });
    expect(await spent.runTrapped()).toMatchObject({ ok: false, started: false, message: expect.stringContaining("budget") });
    const failed = createApi({ fetch: fakeNet((u) => (u === "/demo-runner/run" ? { status: 202, body: { runId: RUN, status: "failed", error: "the sealed machine refused" } } : undefined)).fetch, ...fast });
    // accepté puis échoué : on ne sait pas ce qui a tourné ni payé (started), jamais « did not run »
    expect(await failed.runTrapped()).toEqual({ ok: false, started: true, message: "the sealed machine refused" });
    expect(await createApi({ fetch: fakeNet(indexer).fetch, mode: "runerror", ...fast }).runTrapped()).toEqual({ ok: false, started: false, message: "The sealed machine did not answer." });
  });

  it("a run that was accepted and then timed out is 'started', not 'did not run'", async () => {
    let t = 0;
    const net = fakeNet((u) => (u === "/demo-runner/run" || u === `/demo-runner/run/${RUN}` ? { status: 200, body: { runId: RUN, status: "running" } } : undefined));
    const api = createApi({ fetch: net.fetch, sleep: async () => { t += 2000; }, now: () => t, runTimeoutMs: 6000 });
    expect(await api.runTrapped()).toEqual({ ok: false, started: true, message: "The sealed run did not finish in time." });
  });
});

describe("example mode", () => {
  it("never touches the network and still goes through the same reading", async () => {
    const net = fakeNet(indexer);
    const api = createApi({ fetch: net.fetch, demo: true, ...fast });
    const r = api.market();
    expect((await r.services).items.map((s) => s.id)).toContain("trapped-demo");
    expect((await api.receipts()).length).toBeGreaterThan(0);
    expect((await api.runTrapped()).ok).toBe(true);
    expect(net.calls).toEqual([]);
  });

  it("is turned on by ?demo=1 only, and off by ?demo=0", () => {
    const store = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
    expect(demoMode("")).toBe(false);
    expect(demoMode("?demo=1")).toBe(true);
    expect(store.get("sealcell-demo-data")).toBe("1");
    expect(demoMode("")).toBe(true);
    expect(demoMode("?demo=0")).toBe(false);
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  });
});
