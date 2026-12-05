// Discovery (packages/cli/src/discovery.ts): a fresh clone reaches our live deployment with no setting.
// A fake indexer answers `/api/machines`; nothing touches the network.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_API_BASE_URL, PLACEHOLDER_GATEWAY_URL, configPath, envName, resolveConfig } from "../src/config.ts";
import { discoverMachines, ensureMachines, planDiscovery, readMachineListing } from "../src/discovery.ts";
import { modeOf } from "../src/secureFile.ts";
import { tempDir } from "./helpers.ts";

const API = "https://api.sealcell-test.org";
const GATEWAY = "https://gw.dstack-test.phala.network";
const FLEET = "https://fleet.dstack-test.phala.network";
const VIDEO = "https://video.dstack-test.phala.network";
const SELLER = "https://seller.dstack-test.phala.network";

type Listed = { role: string; verified?: boolean; status?: string; publicUrl?: unknown; admittedAt?: string };

const machine = (role: string, publicUrl: unknown, extra: Partial<Listed> = {}): Listed => ({ role, verified: true, status: "verified", publicUrl, admittedAt: "2026-12-05T02:00:00.000Z", ...extra });

const LIVE: Listed[] = [
  machine("inference", GATEWAY),
  machine("fleet-host", FLEET),
  machine("data-seller", SELLER),
  machine("skill:video-cut", VIDEO),
  machine("skill:trapped-demo", "https://trap.dstack-test.phala.network"),
  machine("fleet-host", "https://old-fleet.dstack-test.phala.network", { verified: false, status: "revoked" }),
];

function indexer(machines: Listed[] | null, status = 200) {
  const asked: string[] = [];
  const fetch = vi.fn(async (url: string | URL | Request) => {
    asked.push(String(url));
    if (machines === null) throw new Error("connection refused");
    return status === 200 ? Response.json({ updatedAt: "2026-12-05T16:00:00Z", machines }) : new Response("no", { status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked };
}

async function home(env: Record<string, string> = {}) {
  const dir = await tempDir("discovery-");
  const full = { HOME: dir, [envName("CONFIG_DIR")]: join(dir, "cfg"), [envName("API_URL")]: API, ...env };
  return { dir, env: full, config: await resolveConfig({ env: full, home: dir }) };
}

describe("the default deployment", () => {
  it("is our live site, with its demo credit; no machine URL is hard-coded", async () => {
    const dir = await tempDir("discovery-");
    const config = await resolveConfig({ env: { HOME: dir }, home: dir });
    expect(DEFAULT_API_BASE_URL).toBe("https://sealy-ia-harness.xyz");
    expect(config.apiBaseUrl).toBe(DEFAULT_API_BASE_URL);
    expect(config.faucetUrl).toBe(`${DEFAULT_API_BASE_URL}/api/demo-credit`);
    expect(config.gatewayUrl).toBe(PLACEHOLDER_GATEWAY_URL);
    expect(new URL(config.fleetHostUrl).hostname.endsWith(".invalid")).toBe(true);
  });

  it("the environment and config.json still override it", async () => {
    const h = await home();
    expect(h.config.apiBaseUrl).toBe(API);
    await mkdir(h.config.configDir, { recursive: true });
    await writeFile(configPath(h.config.configDir, "settings"), JSON.stringify({ version: 1, apiBaseUrl: "https://mine.example-api.org" }));
    const fromFile = await resolveConfig({ env: { HOME: h.dir, [envName("CONFIG_DIR")]: h.config.configDir }, home: h.dir });
    expect(fromFile.apiBaseUrl).toBe("https://mine.example-api.org");
  });
});

describe("reading the listing", () => {
  it("keeps each verified machine's public URL by role, and leaves the rest out", async () => {
    const { fetch, asked } = indexer(LIVE);
    const listing = await readMachineListing(fetch, API);
    expect(asked).toEqual([`${API}/api/machines`]);
    expect(listing).toEqual({
      ok: true,
      found: {
        gatewayUrl: GATEWAY,
        fleetHostUrl: FLEET,
        skillMachines: { "trapped-demo": "https://trap.dstack-test.phala.network", "video-cut": VIDEO },
        others: [{ role: "data-seller", url: SELLER }],
        ignored: 1,
      },
    });
  });

  it("ignores an unverified machine, whatever its status says, and a revoked one", async () => {
    const { fetch } = indexer([machine("inference", GATEWAY, { verified: false }), machine("fleet-host", FLEET, { status: "expired" }), { role: "skill:video-cut", publicUrl: VIDEO }]);
    const listing = await readMachineListing(fetch, API);
    expect(listing.ok && listing.found).toMatchObject({ gatewayUrl: null, fleetHostUrl: null, skillMachines: {}, ignored: 3 });
  });

  it("ignores a URL that is not public https", async () => {
    const bad = ["http://gw.example-test.org", "https://127.0.0.1:8080", "https://localhost:8080", "https://gw.local", "https://gw.invalid", "https://user@gw.example-test.org", "https://gw.example-test.org/?x=1", "https://gw.example-test.org/#f", "javascript:alert(1)", 42, null];
    for (const url of bad) {
      const listing = await readMachineListing(indexer([machine("inference", url)]).fetch, API);
      expect(listing.ok && listing.found.gatewayUrl, String(url)).toBeNull();
    }
  });

  it("takes the newest admission when two verified machines share a role, and refuses a malformed skill id", async () => {
    const { fetch } = indexer([
      machine("inference", "https://older.example-test.org", { admittedAt: "2026-12-04T00:00:00.000Z" }),
      machine("inference", GATEWAY, { admittedAt: "2026-12-05T00:00:00.000Z" }),
      machine("skill:../../etc", VIDEO),
    ]);
    const listing = await readMachineListing(fetch, API);
    expect(listing.ok && listing.found.gatewayUrl).toBe(GATEWAY);
    expect(listing.ok && listing.found.skillMachines).toEqual({});
  });

  it("says why when the indexer is down or answers something else", async () => {
    expect(await readMachineListing(indexer(null).fetch, API)).toEqual({ ok: false, reason: "the indexer did not answer" });
    expect(await readMachineListing(indexer([], 503).fetch, API)).toEqual({ ok: false, reason: "the indexer answered HTTP 503" });
    const notAList = vi.fn(async () => Response.json({ hello: 1 })) as unknown as typeof globalThis.fetch;
    expect(await readMachineListing(notAList, API)).toEqual({ ok: false, reason: "the indexer's answer is not a machine list" });
  });
});

describe("writing what is missing", () => {
  it("fills only what is missing; a value the person set wins", () => {
    const found = { gatewayUrl: GATEWAY, fleetHostUrl: FLEET, skillMachines: { "video-cut": VIDEO }, others: [], ignored: 0 };
    const mine = { version: 1, gatewayUrl: "https://my-gateway.example-test.org", skillMachines: { "video-cut": "https://my-video.example-test.org" }, caps: { perCall: "0.20", daily: "1" }, unknownField: true };
    const plan = planDiscovery(mine, found, {});
    expect(plan.next).toEqual({ ...mine, fleetHostUrl: FLEET, discovered: ["fleetHostUrl"] });
    expect(plan.changes.map((c) => [c.key, c.action])).toEqual([
      ["gatewayUrl", "kept-yours"],
      ["fleetHostUrl", "added"],
      ["skillMachines.video-cut", "kept-yours"],
    ]);
  });

  it("an environment setting wins too, and is not written", () => {
    const found = { gatewayUrl: GATEWAY, fleetHostUrl: null, skillMachines: {}, others: [], ignored: 0 };
    const plan = planDiscovery(null, found, { [envName("GATEWAY_URL")]: "https://env-gateway.example-test.org" });
    expect(plan.changed).toBe(false);
    expect(plan.next).toEqual({ version: 1 });
    expect(plan.changes[0]?.action).toBe("kept-environment");
  });

  it("a value discovery wrote follows the newest listing; one absent from the listing stays", () => {
    const before = { version: 1, gatewayUrl: "https://old-gateway.example-test.org", fleetHostUrl: FLEET, discovered: ["fleetHostUrl", "gatewayUrl"] };
    const plan = planDiscovery(before, { gatewayUrl: GATEWAY, fleetHostUrl: null, skillMachines: {}, others: [], ignored: 0 }, {});
    expect(plan.next).toEqual({ ...before, gatewayUrl: GATEWAY });
    expect(plan.changes).toEqual([{ key: "gatewayUrl", role: "inference", url: GATEWAY, action: "updated" }]);
  });

  it("writes config.json 0600 and resolves the configuration again; a dry run writes nothing", async () => {
    const h = await home();
    const { fetch } = indexer(LIVE);
    const dry = await discoverMachines(h.config, { fetch, env: h.env, write: false });
    expect(dry.config.gatewayUrl).toBe(PLACEHOLDER_GATEWAY_URL);
    expect(dry.lines.join("\n")).toMatch(/inference\s+https:\/\/gw\.dstack-test\.phala\.network {2}\(would be added\)/);
    expect(dry.lines.join("\n")).toMatch(/data-seller\s+https:\/\/seller\.dstack-test\.phala\.network {2}\(listed; not called by the sealcell CLI\)/);
    expect(dry.lines.join("\n")).toMatch(/1 listed machine left out/);
    await expect(readFile(configPath(h.config.configDir, "settings"), "utf8")).rejects.toThrow();

    const real = await discoverMachines(h.config, { fetch, env: h.env, write: true });
    expect(real.config.gatewayUrl).toBe(GATEWAY);
    expect(real.config.fleetHostUrl).toBe(FLEET);
    expect(real.config.skillMachines).toEqual({ "trapped-demo": "https://trap.dstack-test.phala.network", "video-cut": VIDEO });
    expect(await modeOf(configPath(h.config.configDir, "settings"))).toBe(0o600);
    const again = await discoverMachines(real.config, { fetch, env: h.env, write: true });
    expect(again.changed).toBe(false);
    expect(again.lines.join("\n")).toMatch(/already set/);
  });

  it("an indexer that does not answer changes nothing and says so", async () => {
    const h = await home();
    const result = await discoverMachines(h.config, { fetch: indexer(null).fetch, env: h.env, write: true });
    expect(result.ok).toBe(false);
    expect(result.config).toBe(h.config);
    expect(result.lines.join("\n")).toMatch(/Not discovered: the indexer did not answer/);
  });
});

describe("before the bridge starts", () => {
  it("discovers when a machine URL is missing", async () => {
    const h = await home();
    const { fetch, asked } = indexer(LIVE);
    const admitted = vi.fn(async () => true);
    const config = await ensureMachines(h.config, { fetch, env: h.env, log: () => {}, gatewayAdmitted: admitted });
    expect(config.gatewayUrl).toBe(GATEWAY);
    expect(asked).toHaveLength(1);
    expect(admitted).not.toHaveBeenCalled();
  });

  it("reads nothing when every URL is set and the discovered gateway is still admitted", async () => {
    const h = await home();
    const first = await discoverMachines(h.config, { fetch: indexer(LIVE).fetch, env: h.env, write: true });
    const { fetch, asked } = indexer(LIVE);
    const config = await ensureMachines(first.config, { fetch, env: h.env, log: () => {}, gatewayAdmitted: async () => true });
    expect(asked).toEqual([]);
    expect(config).toBe(first.config);
  });

  it("discovers again when the discovered gateway is no longer admitted, but never replaces the person's", async () => {
    const h = await home();
    const first = await discoverMachines(h.config, { fetch: indexer([machine("inference", "https://old-gateway.example-test.org"), machine("fleet-host", FLEET)]).fetch, env: h.env, write: true });
    const moved = indexer([machine("inference", GATEWAY), machine("fleet-host", FLEET)]);
    const config = await ensureMachines(first.config, { fetch: moved.fetch, env: h.env, log: () => {}, gatewayAdmitted: async () => false });
    expect(config.gatewayUrl).toBe(GATEWAY);

    // the person's own gateway: never re-checked against the listing, never replaced
    const settingsPath = configPath(h.config.configDir, "settings");
    const settings = JSON.parse(await readFile(settingsPath, "utf8")) as Record<string, unknown>;
    await writeFile(settingsPath, JSON.stringify({ ...settings, gatewayUrl: "https://my-gateway.example-test.org", discovered: ["fleetHostUrl"] }), { mode: 0o600 });
    const mine = await resolveConfig({ env: h.env, home: h.dir });
    const again = indexer([machine("inference", GATEWAY), machine("fleet-host", FLEET)]);
    const kept = await ensureMachines(mine, { fetch: again.fetch, env: h.env, log: () => {}, gatewayAdmitted: async () => false });
    expect(kept.gatewayUrl).toBe("https://my-gateway.example-test.org");
    expect(again.asked).toEqual([]);
  });
});

describe("init", () => {
  it("a dry run lists the discovered machines and writes nothing; a real run writes them before the gateway proof", async () => {
    const { runInit } = await import("../src/init/index.ts");
    const { readdir } = await import("node:fs/promises");
    const h = await home({ PATH: "/usr/bin:/bin" });
    const { fetch } = indexer(LIVE);
    const lines: string[] = [];
    const checked: string[] = [];
    const deps = {
      config: h.config,
      env: h.env,
      run: async () => ({ found: false, code: null, stdout: "", stderr: "" }),
      fetch,
      mirrorGetJson: async () => null,
      completeAccount: async () => ({ transactionId: "unused" }),
      checkGateway: async (config: { gatewayUrl: string }) => {
        checked.push(config.gatewayUrl);
        return { verified: false, line: "Gateway machine not verified ✗ (test)", gpuLine: "GPU link ✗ (test)" };
      },
      discover: (config: Parameters<typeof discoverMachines>[0], write: boolean) => discoverMachines(config, { fetch, env: h.env, write }),
      log: (l: string) => lines.push(l),
    };
    await runInit(deps, { dryRun: true });
    const text = lines.join("\n");
    for (const role of ["inference", "fleet-host", "data-seller", "skill:trapped-demo", "skill:video-cut"]) expect(text).toContain(role);
    expect(text).toMatch(/would be added/);
    expect(await readdir(h.dir)).toEqual([]);

    lines.length = 0;
    await runInit(deps, { demoCredit: false, waitMs: 0, installPlugin: false, configureOpenCode: false });
    expect(checked).toEqual([GATEWAY]);
    const written = JSON.parse(await readFile(configPath(h.config.configDir, "settings"), "utf8")) as Record<string, unknown>;
    expect(written).toMatchObject({ version: 1, bridgePort: h.config.bridgePort, gatewayUrl: GATEWAY, fleetHostUrl: FLEET, discovered: ["fleetHostUrl", "gatewayUrl", "skillMachines.trapped-demo", "skillMachines.video-cut"] });
  });
});

describe("no indexer", () => {
  it("an indexer address that never resolves is not even tried", async () => {
    const { fetch, asked } = indexer(LIVE);
    expect(await readMachineListing(fetch, "https://domain-not-chosen.invalid")).toEqual({ ok: false, reason: "no indexer is set" });
    expect(asked).toEqual([]);
  });
});
