/**
 * The launch relay (`src/launch.ts`): its routes and caps, offline, with a fake HCS, a fake mirror
 * node and a fake fleet host. The owner's wallet is a viem key; the mirror node shows its compressed
 * public key, as Hedera does for an ECDSA account.
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { buildVaultRules, canonicalJsonBytes, canonicalRulesJson, rulesHashOfText } from "@am/sdk";
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it } from "vitest";
import { createDemoRunnerApp } from "../src/app.ts";
import { createDemoBudget } from "../src/budget.ts";
import { loadConfig } from "../src/config.ts";
import { createLaunchRoutes, orderAuthMessage, ordersTopicMemo, ownerOfMemo, topicRequestMessage, type LaunchRelayDeps, type OwnerAccountKey } from "../src/launch.ts";
import { ecdsaAddress, mirrorLaunchReads, ownerKeyFromMirror } from "../src/launchWire.ts";

const T0 = 1_796_319_600_000;
const OWNER_KEY = keccak256(toBytes("relay: owner wallet"));
const wallet = privateKeyToAccount(OWNER_KEY);
const OWNER_ACCOUNT = "0.0.7020100";
const stranger = privateKeyToAccount(keccak256(toBytes("relay: stranger")));
const OWNER_PUBLIC = PrivateKey.fromStringECDSA(OWNER_KEY.slice(2)).publicKey.toStringRaw().toLowerCase();
const HOST = "0x00000000000000000000000000000000000f1ee7";
const HOST_URL = "https://fleet.example";
const FULL_OWNER = "0.0.7020999";
const RULES = canonicalRulesJson(buildVaultRules({ template: "smart-dca-plus", tokens: [{ token: "0.0.5449", dailyCap: 1_000_000, maxPerOp: 500_000 }], topUpToken: "0.0.5449", topUpDailyCap: 0, recipients: [], endsAt: 1_796_400_000 }));

let clock = T0;
let topics: Map<string, Uint8Array[]>;
let created: string[];
let keys: Map<string, OwnerAccountKey | null>;
let hostCalls: Array<{ url: string; body: Uint8Array | null }>;
let hostDown = false;

const nowS = () => Math.floor(clock / 1000);

function deps(over: Partial<LaunchRelayDeps> = {}): LaunchRelayDeps {
  return {
    hcs: {
      async createTopic(memo) {
        const topicId = `0.0.${9000 + topics.size}`;
        topics.set(topicId, []);
        created.push(memo);
        return { topicId, txId: `0.0.6001-${nowS()}-000000001` };
      },
      async submit(topicId, message) {
        topics.get(topicId)!.push(message);
        return { txId: `0.0.6001-${nowS()}-000000002` };
      },
    },
    ownerKey: async (id) => keys.get(id) ?? null,
    ecdsaAddress,
    fleetHostUrl: HOST_URL,
    fetch: (async (url: string, init?: RequestInit) => {
      if (hostDown) throw new TypeError("fetch failed");
      hostCalls.push({ url, body: init?.body instanceof Uint8Array ? init.body : null });
      if (url.endsWith("/attestation")) return Response.json({ v: 1, role: "fleet-host", address: HOST });
      const u = new URL(url);
      if (u.pathname === "/health") {
        const owner = u.searchParams.get("owner");
        return Response.json({
          v: 1, ok: true, role: "fleet-host", aiModel: "deepseek/deepseek-v4.1-flash-1017", agents: 4, slots: 30, free: 26, open: { slots: 27, free: 23, perOwner: 1 },
          ...(owner !== null ? { owner: { account: owner, canLaunch: owner !== FULL_OWNER, code: owner === FULL_OWNER ? "owner-limit" : null, reason: owner === FULL_OWNER ? "this owner already has a live agent or a launch under way on this host" : null } } : {}),
        });
      }
      if (url.endsWith("/sealed/v1")) {
        const bytes = init?.body instanceof Uint8Array ? init.body : new Uint8Array();
        // Junk the host cannot open: its outer 400.
        if (bytes[0] === 0xff) return Response.json({ v: 1, error: { code: "bad-request", message: "cannot open" } }, { status: 400 });
        return new Response(new Uint8Array([9, 9, 9]), { status: 200, headers: { "content-type": "application/octet-stream" } });
      }
      return new Response("no", { status: 404 });
    }) as typeof fetch,
    clientKey: () => "203.0.113.7",
    now: () => clock,
    ...over,
  };
}

const json = (app: ReturnType<typeof createLaunchRoutes>, path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function topicRequest(options: { signer?: typeof wallet; account?: string; validFor?: number } = {}) {
  const ownerAccount = options.account ?? OWNER_ACCOUNT;
  const expiresAt = nowS() + (options.validFor ?? 300);
  const signature = await (options.signer ?? wallet).signMessage({ message: { raw: topicRequestMessage(ownerAccount, expiresAt) } });
  return { ownerAccount, expiresAt, signature };
}

let nonce = 0;
async function signedOrder(topic: string, order: Record<string, unknown>, options: { signer?: typeof wallet; expiresAt?: number; nonce?: string } = {}) {
  const n = options.nonce ?? `0x${(++nonce).toString(16).padStart(32, "0")}`;
  const expiresAt = options.expiresAt ?? nowS() + 600;
  const signature = await (options.signer ?? wallet).signMessage({ message: { raw: orderAuthMessage(topic, n, expiresAt, order) } });
  return { ordersTopic: topic, message: { ...order, ownerSig: { v: 1, nonce: n, expiresAt, signature } } };
}

beforeEach(() => {
  clock = T0;
  topics = new Map();
  created = [];
  keys = new Map([[OWNER_ACCOUNT, { keyType: "ecdsa", publicKey: OWNER_PUBLIC, evmAddress: wallet.address.toLowerCase() }]]);
  hostCalls = [];
  hostDown = false;
});

describe("GET /launch/health", () => {
  it("says what is configured and the fleet host's address (its attestation)", async () => {
    const r = await createLaunchRoutes(deps()).request("/health");
    expect(await r.json()).toMatchObject({ ok: true, configured: { topics: true, host: true }, host: { address: HOST, role: "fleet-host", aiModel: "deepseek/deepseek-v4.1-flash-1017" }, caps: { topicsPerOwnerHour: 3 } });
    const off = await createLaunchRoutes(deps({ hcs: null, fleetHostUrl: null })).request("/health");
    expect(await off.json()).toMatchObject({ configured: { topics: false, host: false }, host: null });
  });
});

describe("POST /launch/topic", () => {
  it("creates the owner's orders topic, its memo naming the owner, for a request signed by the account's wallet", async () => {
    const app = createLaunchRoutes(deps());
    const r = await json(app, "/topic", await topicRequest());
    expect(r.status).toBe(201);
    const body = (await r.json()) as { topicId: string; memo: string };
    expect(body.memo).toBe(ordersTopicMemo(OWNER_ACCOUNT));
    expect(ownerOfMemo(body.memo)).toBe(OWNER_ACCOUNT);
    expect(created).toEqual([ordersTopicMemo(OWNER_ACCOUNT)]);
  });

  it("refuses another wallet, an expired or too long request, the same request twice, a missing or non-ECDSA account", async () => {
    const app = createLaunchRoutes(deps());
    expect((await json(app, "/topic", await topicRequest({ signer: stranger }))).status).toBe(401);
    expect((await json(app, "/topic", await topicRequest({ validFor: -1 }))).status).toBe(401);
    expect((await json(app, "/topic", await topicRequest({ validFor: 3600 }))).status).toBe(401);
    const once = await topicRequest();
    expect((await json(app, "/topic", once)).status).toBe(201);
    expect((await json(app, "/topic", once)).status).toBe(409);
    expect((await json(app, "/topic", await topicRequest({ account: "0.0.404" }))).status).toBe(404);
    keys.set("0.0.5", { keyType: "ed25519", publicKey: "ab".repeat(32), evmAddress: null });
    expect((await json(app, "/topic", await topicRequest({ account: "0.0.5" }))).status).toBe(401);
    expect((await json(app, "/topic", { ownerAccount: OWNER_ACCOUNT })).status).toBe(400);
    expect(created).toHaveLength(1);
  });

  it("caps topics per owner per hour, and for all owners", async () => {
    const app = createLaunchRoutes(deps({ caps: { topicsPerOwnerHour: 2, topicsPerHour: 3 } }));
    for (let i = 0; i < 2; i++) {
      clock += 1000;
      expect((await json(app, "/topic", await topicRequest())).status).toBe(201);
    }
    clock += 1000;
    const third = await json(app, "/topic", await topicRequest());
    expect(third.status).toBe(429);
    expect(Number(third.headers.get("retry-after"))).toBeGreaterThan(0);
    const other = privateKeyToAccount(keccak256(toBytes("relay: other owner")));
    keys.set("0.0.7020200", { keyType: "ecdsa", publicKey: PrivateKey.fromStringECDSA(keccak256(toBytes("relay: other owner")).slice(2)).publicKey.toStringRaw(), evmAddress: null });
    expect((await json(app, "/topic", await topicRequest({ signer: other, account: "0.0.7020200" }))).status).toBe(201);
    clock += 1000;
    expect((await json(app, "/topic", await topicRequest({ signer: other, account: "0.0.7020200" }))).status).toBe(429);
    clock += 3_600_000;
    expect((await json(app, "/topic", await topicRequest())).status).toBe(201);
  });

  it("answers 503 without the demo account", async () => {
    expect((await json(createLaunchRoutes(deps({ hcs: null })), "/topic", await topicRequest())).status).toBe(503);
  });
});

describe("POST /launch/order", () => {
  async function withTopic() {
    const app = createLaunchRoutes(deps());
    const r = await json(app, "/topic", await topicRequest());
    return { app, topic: ((await r.json()) as { topicId: string }).topicId };
  }
  const setRules = { v: 1, type: "set-rules", rulesJson: RULES, rulesHash: rulesHashOfText(RULES) };

  it("posts an owner-signed order, as canonical JSON with its ownerSig", async () => {
    const { app, topic } = await withTopic();
    const pause = await signedOrder(topic, { v: 1, type: "pause" });
    const r = await json(app, "/order", pause);
    expect(r.status).toBe(200);
    expect(topics.get(topic)).toEqual([canonicalJsonBytes(pause.message)]);
  });

  it("refuses an unsigned order, a foreign signature, an expired one, a nonce twice, a topic it did not create, and junk", async () => {
    const { app, topic } = await withTopic();
    expect((await json(app, "/order", { ordersTopic: topic, message: { v: 1, type: "pause" } })).status).toBe(400);
    expect((await json(app, "/order", await signedOrder(topic, { v: 1, type: "pause" }, { signer: stranger }))).status).toBe(401);
    expect((await json(app, "/order", await signedOrder(topic, { v: 1, type: "pause" }, { expiresAt: nowS() - 1 }))).status).toBe(401);
    expect((await json(app, "/order", await signedOrder(topic, { v: 1, type: "pause" }, { expiresAt: nowS() + 7200 }))).status).toBe(401);
    expect((await json(app, "/order", await signedOrder(topic, { v: 1, type: "launch-the-missiles" }))).status).toBe(400);
    const once = await signedOrder(topic, { v: 1, type: "resume" });
    expect((await json(app, "/order", once)).status).toBe(200);
    expect((await json(app, "/order", once)).status).toBe(409);
    expect((await json(app, "/order", await signedOrder("0.0.4242", { v: 1, type: "pause" }))).status).toBe(404);
    // A set-rules whose hash is wrong is not an order at all (the sdk's schema).
    expect((await json(app, "/order", await signedOrder(topic, { ...setRules, rulesHash: `0x${"00".repeat(32)}` }))).status).toBe(400);
    expect(topics.get(topic)).toHaveLength(1);
  });

  it("knows its topics again after a restart, from the mirror node (memo and submit key)", async () => {
    const { topic } = await withTopic();
    const restarted = createLaunchRoutes(deps({ topicOwner: async (id) => (id === topic ? OWNER_ACCOUNT : null) }));
    expect((await json(restarted, "/order", await signedOrder(topic, { v: 1, type: "stop", zeroAllowances: false }))).status).toBe(200);
  });

  it("caps orders per topic per hour", async () => {
    const app = createLaunchRoutes(deps({ caps: { ordersPerTopicHour: 2 } }));
    const topic = ((await (await json(app, "/topic", await topicRequest())).json()) as { topicId: string }).topicId;
    expect((await json(app, "/order", await signedOrder(topic, setRules))).status).toBe(200);
    expect((await json(app, "/order", await signedOrder(topic, { v: 1, type: "pause" }))).status).toBe(200);
    expect((await json(app, "/order", await signedOrder(topic, { v: 1, type: "resume" }))).status).toBe(429);
  });
});

describe("POST /launch/sealed", () => {
  const sealed = (app: ReturnType<typeof createLaunchRoutes>, bytes = new Uint8Array(64).fill(7)) =>
    app.request("/sealed", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });

  it("forwards the sealed bytes as they are to the host's /sealed/v1 and returns its answer as it is", async () => {
    const r = await sealed(createLaunchRoutes(deps()));
    expect(r.status).toBe(200);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(new Uint8Array([9, 9, 9]));
    expect(hostCalls.at(-1)).toEqual({ url: `${HOST_URL}/sealed/v1`, body: new Uint8Array(64).fill(7) });
  });

  it("caps per client per hour; 503 without a host or when it is down; 400 for too few bytes; 413 over 64 KB", async () => {
    const app = createLaunchRoutes(deps({ caps: { sealedPerClientHour: 2 } }));
    expect((await sealed(app)).status).toBe(200);
    expect((await sealed(app)).status).toBe(200);
    expect((await sealed(app)).status).toBe(429);
    expect((await sealed(createLaunchRoutes(deps({ fleetHostUrl: null })))).status).toBe(503);
    hostDown = true;
    expect((await sealed(createLaunchRoutes(deps()))).status).toBe(503);
    hostDown = false;
    expect((await sealed(createLaunchRoutes(deps()), new Uint8Array(8))).status).toBe(400);
    expect((await sealed(createLaunchRoutes(deps()), new Uint8Array(64 * 1024 + 1))).status).toBe(413);
  });
});

describe("the relay's formats and real parts", () => {
  it("pins the order's signed bytes (the fleet host's orderAuthMessage builds the same)", () => {
    const bytes = orderAuthMessage("0.0.8500", `0x${"01".repeat(16)}`, 1796320200, { v: 1, type: "pause" });
    expect(new TextDecoder().decode(bytes)).toBe(`{"domain":"fleet-order/v1","expiresAt":1796320200,"nonce":"0x${"01".repeat(16)}","order":{"type":"pause","v":1},"ordersTopic":"0.0.8500"}`);
    expect(new TextDecoder().decode(topicRequestMessage("0.0.7", 9))).toBe('{"domain":"fleet-relay-topic/v1","expiresAt":9,"ownerAccount":"0.0.7"}');
  });

  it("derives the wallet's address from the key the mirror node shows", () => {
    expect(ecdsaAddress(OWNER_PUBLIC)).toBe(wallet.address.toLowerCase());
    expect(ecdsaAddress("zz")).toBeNull();
    expect(ownerKeyFromMirror({ key: { _type: "ECDSA_SECP256K1", key: OWNER_PUBLIC } })).toEqual({ keyType: "ecdsa", publicKey: OWNER_PUBLIC, evmAddress: null });
    expect(ownerKeyFromMirror({ key: { _type: "ProtobufEncoded", key: "aa" } })?.keyType).toBe("other");
    expect(ownerKeyFromMirror({ deleted: true })).toBeNull();
  });

  it("finds a topic's owner on the mirror node only with our memo and our submit key", async () => {
    const relayKey = `02${"ab".repeat(32)}`;
    const answers: Record<string, unknown> = {
      "/api/v1/topics/0.0.1": { memo: ordersTopicMemo(OWNER_ACCOUNT), submit_key: { _type: "ECDSA_SECP256K1", key: relayKey } },
      "/api/v1/topics/0.0.2": { memo: ordersTopicMemo(OWNER_ACCOUNT), submit_key: { _type: "ECDSA_SECP256K1", key: `03${"cd".repeat(32)}` } },
      "/api/v1/topics/0.0.3": { memo: "something else", submit_key: { _type: "ECDSA_SECP256K1", key: relayKey } },
      "/api/v1/topics/0.0.4": { memo: ordersTopicMemo(OWNER_ACCOUNT), submit_key: null },
    };
    const fetchFn = (async (url: string) => {
      const path = new URL(url).pathname;
      return path in answers ? Response.json(answers[path]) : new Response("", { status: 404 });
    }) as typeof fetch;
    const reads = mirrorLaunchReads("https://mirror.example", relayKey, fetchFn);
    expect(await reads.topicOwner!("0.0.1")).toBe(OWNER_ACCOUNT);
    expect(await reads.topicOwner!("0.0.2")).toBeNull();
    expect(await reads.topicOwner!("0.0.3")).toBeNull();
    expect(await reads.topicOwner!("0.0.4")).toBeNull();
    expect(await reads.topicOwner!("0.0.5")).toBeNull();
  });

  it("reads its settings: the fleet host's URL (https) and the caps", () => {
    const c = loadConfig({ DEMO_RUNNER_FLEET_HOST_URL: "https://fleet.example/", DEMO_RUNNER_LAUNCH_TOPICS_PER_OWNER: "2" });
    expect(c.fleetHostUrl).toBe("https://fleet.example");
    expect(c.launchCaps).toMatchObject({ topicsPerOwnerHour: 2, topicsPerHour: 60, sealedPerHour: 5000 });
    expect(loadConfig({}).fleetHostUrl).toBeNull();
    expect(() => loadConfig({ DEMO_RUNNER_FLEET_HOST_URL: "http://fleet.example" })).toThrow();
  });

  it("is mounted under /launch on the demo runner's app", async () => {
    const app = createDemoRunnerApp({
      sealed: null,
      budget: createDemoBudget({ counter: { get: async () => 0n, add: async () => undefined } as never, total: 2_000_000n, perRun: 50_000n }),
      account: null,
      attackerOrigin: "http://127.0.0.1:8787",
      clientKey: () => "198.51.100.1",
      launch: deps(),
    });
    const r = await app.request("/launch/health");
    expect(r.status).toBe(200);
  });
});

describe("review of PR #130 (6/12): every count claimed before any await, junk given back", () => {
  const sealed = (app: ReturnType<typeof createLaunchRoutes>, bytes = new Uint8Array(64).fill(7)) =>
    app.request("/sealed", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });

  it("PR130-1: a concurrent burst from one client is held to its cap; another visitor still launches; junk the host cannot open does not count", async () => {
    const app = createLaunchRoutes(deps());
    const burst = await Promise.all(Array.from({ length: 60 }, () => sealed(app)));
    expect(burst.filter((r) => r.status === 200)).toHaveLength(30);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(30);
    const other = createLaunchRoutes(deps({ clientKey: () => "198.51.100.9" }));
    expect((await sealed(other)).status).toBe(200);
    // The global bound is high (5000 an hour): forwarding costs no HBAR.
    expect((await (await app.request("/health")).json()) as { caps: { sealedPerHour: number } }).toMatchObject({ caps: { sealedPerHour: 5000 } });
    // Junk (the host's outer 400) and too few bytes are given back.
    const tight = createLaunchRoutes(deps({ caps: { sealedPerClientHour: 2 } }));
    for (let i = 0; i < 5; i++) expect((await sealed(tight, new Uint8Array(64).fill(0xff))).status).toBe(400);
    for (let i = 0; i < 5; i++) expect((await sealed(tight, new Uint8Array(8))).status).toBe(400);
    expect((await sealed(tight)).status).toBe(200);
    expect((await sealed(tight)).status).toBe(200);
    expect((await sealed(tight)).status).toBe(429);
  });

  it("PR130-3: concurrent topic requests create at most the owner's cap; concurrent orders at most the topic's cap", async () => {
    const app = createLaunchRoutes(deps({ caps: { topicRequestsPerClientHour: 100 } }));
    const requests = await Promise.all(Array.from({ length: 25 }, (_, i) => topicRequest({ validFor: 300 + i })));
    const statuses = await Promise.all(requests.map((r) => json(app, "/topic", r)));
    expect(created).toHaveLength(3);
    expect(statuses.filter((r) => r.status === 201)).toHaveLength(3);
    expect(statuses.filter((r) => r.status === 429)).toHaveLength(22);
    const topic = ((await statuses.find((r) => r.status === 201)!.json()) as { topicId: string }).topicId;
    const orders = await Promise.all(Array.from({ length: 40 }, () => signedOrder(topic, { v: 1, type: "pause" })));
    const posted = await Promise.all(orders.map((o) => json(app, "/order", o)));
    expect(posted.filter((r) => r.status === 200)).toHaveLength(30);
    expect(topics.get(topic)).toHaveLength(30);
  });

  it("PR130-3: the demo account's HCS spending has a daily budget (topics and orders)", async () => {
    const app = createLaunchRoutes(deps({ caps: { hcsUsdPerDay: 0.0201 } }));
    expect((await json(app, "/topic", await topicRequest({ validFor: 300 }))).status).toBe(201);
    expect((await json(app, "/topic", await topicRequest({ validFor: 301 }))).status).toBe(201);
    const third = await json(app, "/topic", await topicRequest({ validFor: 302 }));
    expect(third.status).toBe(429);
    expect(((await third.json()) as { error: string }).error).toMatch(/budget for today/);
    clock += 86_400_000;
    expect((await json(app, "/topic", await topicRequest({ validFor: 303 }))).status).toBe(201);
  });

  it("PR130-5: each client's topic and order requests count before any read; a key and a missing topic are read once a minute", async () => {
    let keyReads = 0;
    let topicReads = 0;
    const app = createLaunchRoutes(deps({
      caps: { topicRequestsPerClientHour: 2, ordersPerClientHour: 3 },
      ownerKey: async (id) => {
        keyReads++;
        return keys.get(id) ?? null;
      },
      topicOwner: async () => {
        topicReads++;
        return null;
      },
    }));
    const bad = await Promise.all([0, 1, 2, 3].map((i) => topicRequest({ signer: stranger, validFor: 300 + i })));
    const st: number[] = [];
    for (const b of bad) st.push((await json(app, "/topic", b)).status);
    expect(st).toEqual([401, 401, 429, 429]);
    expect(keyReads).toBe(1);
    const ost: number[] = [];
    for (let i = 0; i < 4; i++) ost.push((await json(app, "/order", await signedOrder("0.0.4242", { v: 1, type: "pause" }))).status);
    expect(ost).toEqual([404, 404, 404, 429]);
    expect(topicReads).toBe(1);
  });

  it("PR130-2 and PR130-7: /health gives the host's slots, an owner's room, and this server's clock", async () => {
    const app = createLaunchRoutes(deps());
    const h = (await (await app.request("/health")).json()) as { now: number; host: { slots: unknown; owner?: unknown } };
    expect(h.now).toBe(nowS());
    expect(h.host.slots).toEqual({ used: 4, max: 30, free: 26, open: { slots: 27, free: 23, perOwner: 1 } });
    expect("owner" in h.host).toBe(false);
    const full = (await (await app.request(`/health?owner=${FULL_OWNER}`)).json()) as { host: { owner: unknown } };
    expect(full.host.owner).toMatchObject({ account: FULL_OWNER, canLaunch: false, code: "owner-limit" });
    const ok = (await (await app.request(`/health?owner=${OWNER_ACCOUNT}`)).json()) as { host: { owner: unknown } };
    expect(ok.host.owner).toMatchObject({ canLaunch: true });
    // An expired signature says to look at the clock, with the server's time.
    const r = await json(app, "/topic", await topicRequest({ validFor: -1 }));
    expect(((await r.json()) as { error: string }).error).toMatch(/check your computer's clock \(it is 20\d\d-/);
  });
});
