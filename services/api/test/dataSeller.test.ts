/**
 * The data seller in the indexer (dataseller journal, requests 2 and 7; polish2 journal, request 1):
 * its own admitted machine (role `data-seller`) keeps `ledger-<agent>` like the gateway and the
 * skills; its sales are classified by payer (I12: our accounts, our machines and our agents never
 * count as external); its `service-change` lines (new price, stop, resume) are listed with what
 * changed and never summed as money; and it is listed in `/api/templates` once it has sold once.
 *
 * Built on the fake mirror node of `world.ts`, whose bodies follow the recorded shapes
 * (fixtures/recorded): the same contract logs, accounts, topic creations and topic messages.
 */
import { keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TemplatesResponseSchema, toLongZeroAddress } from "@am/sdk";
import { ABIS } from "../src/events.ts";
import { LedgerResponseSchema, MachinesResponseSchema, RevenueResponseSchema } from "../src/schemas.ts";
import { hashscanLinksOk, start, strings, type Started } from "./helpers.ts";
import type { FakeMirror } from "./fakeMirror.ts";
import { ID, OS_ID, ts } from "./world.ts";

const SELLER = privateKeyToAccount(keccak256(toBytes("sealcell indexer test: data-seller machine")));
const SELLER_ID = "0.0.7019320";
const SELLER_LEDGER = "0.0.7019321";
const SELLER_IMAGE = keccak256(toBytes("image data-seller"));
/** An outside agent buying snapshots, unknown to us. */
const BUYER = "0.0.8000101";

const tx = (payer: string, seconds: number): string => `${payer}-${seconds}-000000000`;
const line = (kind: string, amount: string, asset: string, counterparty: string | null, txId: string | null, at: number, extra: Record<string, unknown> = {}) => ({
  v: 1,
  type: "ledger-line",
  line: { kind, amount, asset, counterparty, txId, receiptHash: kind === "revenue" || kind === "usdc-cost" ? keccak256(toBytes(`seller receipt ${at}`)) : null, at, ...extra },
});
const change = (event: string, amount: string, previousAmount: string, reason: string, at: number) =>
  line("service-change", amount, "USDC", null, null, at, { event, service: "/v1/snapshot", previousAmount, reason });

/** The data seller's machine: allowed image, admission, its account, its ledger topic (its first created topic). */
function addSellerMachine(m: FakeMirror, options: { expiresAt?: number } = {}): void {
  const registry = { id: ID.registry, address: toLongZeroAddress(ID.registry) };
  const roleId = keccak256(toBytes("data-seller"));
  m.addAccount(SELLER_ID, SELLER.address, ts(1796374300), 2_500_000_000n);
  m.addEvent(registry, ABIS.EnclaveRegistry, "ImageAllowed", { roleId, imageId: SELLER_IMAGE, role: "data-seller", osId: OS_ID, composeHash: keccak256(toBytes("compose data-seller")) }, ts(1796370000), 3);
  m.addEvent(
    registry,
    ABIS.EnclaveRegistry,
    "EnclaveAdmitted",
    { key: SELLER.address, roleId, imageId: SELLER_IMAGE, role: "data-seller", expiresAt: BigInt(options.expiresAt ?? 1797066300), route: 1, sender: privateKeyToAccount(keccak256(toBytes("sealcell indexer test: platform"))).address },
    ts(1796375050, 1),
  );
  m.addTopicCreation(SELLER_LEDGER, SELLER_ID, ts(1796375060));
}

/** A skill machine whose id is one of our own agents' names (a creator may pick any valid id). */
function addSkillNamed(m: FakeMirror, id: string, n: number): void {
  const key = privateKeyToAccount(keccak256(toBytes(`sealcell indexer test: skill ${id}`)));
  const account = `0.0.70194${n}0`;
  const topic = `0.0.70194${n}1`;
  const role = `skill:${id}`;
  const roleId = keccak256(toBytes(role));
  const image = keccak256(toBytes(`image ${role}`));
  const registry = { id: ID.registry, address: toLongZeroAddress(ID.registry) };
  m.addAccount(account, key.address, ts(1796374300 + n), 2_500_000_000n);
  m.addEvent(registry, ABIS.EnclaveRegistry, "ImageAllowed", { roleId, imageId: image, role, osId: OS_ID, composeHash: keccak256(toBytes(`compose ${role}`)) }, ts(1796370000 + n), 3);
  m.addEvent(
    registry,
    ABIS.EnclaveRegistry,
    "EnclaveAdmitted",
    { key: key.address, roleId, imageId: image, role, expiresAt: 1797066300n, route: 1, sender: privateKeyToAccount(keccak256(toBytes("sealcell indexer test: platform"))).address },
    ts(1796375050 + n, 1),
  );
  m.addTopicCreation(topic, account, ts(1796375060 + n));
  m.addMessage(topic, line("revenue", "30000", "USDC", BUYER, tx(BUYER, 1796430050 + n), 1796430050 + n), ts(1796430051 + n), account);
}

/** Its books: the operator's HBAR, sales from every payer class, its AI, its VM, two price changes. */
function addSellerBooks(m: FakeMirror): void {
  const w = (json: unknown, at: number, payer = SELLER_ID) => m.addMessage(SELLER_LEDGER, json, ts(at), payer);
  w(line("hbar-fee", "2500000000", "HBAR", null, tx(ID.operator, 1796375070), 1796375070), 1796375071);
  w(line("revenue", "20000", "USDC", BUYER, tx(BUYER, 1796430000), 1796430000), 1796430001); // external
  w(line("usdc-cost", "15000", "USDC", ID.gateway, tx(SELLER_ID, 1796430002), 1796430002), 1796430003); // its AI summary
  w(line("revenue", "20000", "USDC", ID.served, tx(ID.served, 1796430100), 1796430100), 1796430101); // our faucet's grant
  w(line("revenue", "20000", "USDC", ID.agent, tx(ID.agent, 1796430200), 1796430200), 1796430201); // the demo owner's agent: ours
  w(line("revenue", "20000", "USDC", SELLER_ID, tx(SELLER_ID, 1796430300), 1796430300), 1796430301); // itself (its own top-up loop): ours
  w(line("revenue", "20000", "USDC", ID.operator, tx(ID.operator, 1796430400), 1796430400), 1796430401); // the operator: ours
  w(line("offchain-cost", "1460000", "USD", null, "offchain", 1796430500, { vendor: "phala", period: { from: 1796344100, to: 1796430500 } }), 1796430501);
  w(change("price-raised", "25000", "20000", "balance-under-floor", 1796430600), 1796430601);
  w(line("revenue", "25000", "USDC", BUYER, tx(BUYER, 1796430700), 1796430700), 1796430701); // external, at the new price
  w(change("stopped", "25000", "25000", "balance-under-stop", 1796430800), 1796430801);
  // A line another account paid for (only the machine writes its books), and a malformed change: skipped.
  w(line("revenue", "990000000", "USDC", BUYER, tx(BUYER, 1796430900), 1796430900), 1796430901, BUYER);
  w(change("price-raised", "abc", "25000", "balance-under-floor", 1796431000), 1796431001);
  // The gateway sold that AI summary to the data seller: our machine paying our machine.
  m.addMessage(ID.gatewayLedger, line("revenue", "15000", "USDC", SELLER_ID, tx(SELLER_ID, 1796430002), 1796430002), ts(1796430004), ID.gateway);
}

async function withSeller(options: { books?: boolean; expiresAt?: number } = {}): Promise<Started> {
  return start({
    prepare: (w) => {
      addSellerMachine(w.mirror, options);
      if (options.books !== false) addSellerBooks(w.mirror);
    },
  });
}

async function ledger(s: Started, query = "") {
  const r = await s.get(`/api/ledger${query}`);
  expect(r.status).toBe(200);
  return LedgerResponseSchema.parse(r.json);
}

describe("the data seller's machine and books", () => {
  it("is a machine of its own, with its ledger topic", async () => {
    const s = await withSeller();
    const machines = MachinesResponseSchema.parse((await s.get("/api/machines")).json);
    const seller = machines.machines.find((m) => m.role === "data-seller")!;
    expect(seller).toMatchObject({ account: SELLER_ID, verified: true, ledgerTopic: SELLER_LEDGER });
    // after the gateway and the fleet host, before the skills
    expect(machines.machines.map((m) => m.role)).toEqual(["inference", "fleet-host", "data-seller", "skill:video-cut", "inference"]);
  });

  it("reads its ledger: sales classified by payer, its three kinds of cost, its price now", async () => {
    const s = await withSeller();
    const books = await ledger(s, "?agent=data-seller&limit=500");
    expect(books.agents).toHaveLength(1);
    expect(books.agents[0]).toMatchObject({
      ledgerTopic: SELLER_LEDGER,
      name: "data-seller",
      role: "data-seller",
      account: SELLER_ID,
      machineVerified: true,
      // 0.02 + 0.025 from the outside buyer; 0.02 from a served address; 0.06 from ourselves
      revenue: { external: "0.045", fundedByUs: "0.02", ours: "0.06", total: "0.125" },
      costs: { usdc: "0.015", hbar: "25.00", offchainUsd: "1.46" },
      netUsdc: "0.11",
      sales: 6,
      service: { price: "0.025", since: new Date(1796430800 * 1000).toISOString(), stopped: true, changes: 2 },
      lines: 11,
      invalidMessages: 2,
    });
    const classOf = (payer: string) => books.lines.filter((l) => l.kind === "revenue" && l.counterparty === payer).map((l) => l.payerClass);
    expect(classOf(BUYER)).toEqual(["external", "external"]);
    expect(classOf(ID.served)).toEqual(["funded-by-us"]);
    expect(classOf(ID.agent)).toEqual(["ours"]);
    expect(classOf(SELLER_ID)).toEqual(["ours"]);
    expect(classOf(ID.operator)).toEqual(["ours"]);
    // the forged line is not there
    expect(books.lines.some((l) => l.amount === "990.00")).toBe(false);
    expect(hashscanLinksOk(books).ok).toBe(true);
  });

  it("never counts our machines or our accounts as external anywhere (I12)", async () => {
    const s = await withSeller();
    const revenue = RevenueResponseSchema.parse((await s.get("/api/revenue")).json);
    // the world's 0.10 external, plus the data seller's 0.045 from the outside buyer: nothing else
    expect(revenue.totals.external).toBe("0.145");
    expect(revenue.agents.find((a) => a.role === "data-seller")!.revenue).toEqual({ external: "0.045", fundedByUs: "0.02", ours: "0.06", total: "0.125" });
    // the gateway's sale to the data seller is ours (our machine paid it)
    const gateway = await ledger(s, "?agent=gateway&kind=revenue&limit=500");
    expect(gateway.lines.find((l) => l.counterparty === SELLER_ID)?.payerClass).toBe("ours");
  });

  it("lists a service-change line with what changed, and never adds its price to a sum", async () => {
    const s = await withSeller();
    const changes = await ledger(s, "?agent=data-seller&kind=service-change");
    expect(changes.total).toBe(2);
    expect(changes.lines.map((l) => [l.amount, l.change])).toEqual([
      ["0.025", { event: "stopped", service: "/v1/snapshot", previousAmount: "0.025", reason: "balance-under-stop" }],
      ["0.025", { event: "price-raised", service: "/v1/snapshot", previousAmount: "0.02", reason: "balance-under-floor" }],
    ]);
    for (const l of changes.lines) expect(l).toMatchObject({ kind: "service-change", asset: "USDC", counterparty: null, payerClass: null, split: null, txId: null, link: null, receiptHash: null });
    // every other line has no change
    const all = await ledger(s, "?limit=500");
    expect(all.lines.filter((l) => l.kind !== "service-change").every((l) => l.change === null)).toBe(true);
    // the sums are the money lines only: 0.125 of revenue and 0.015 of USDC costs, whatever the prices
    const seller = all.agents.find((a) => a.name === "data-seller")!;
    expect(seller.revenue.total).toBe("0.125");
    expect(seller.costs.usdc).toBe("0.015");
  });

  it("says every kind in the error of ?kind=", async () => {
    const s = await withSeller();
    const r = await s.get("/api/ledger?kind=price");
    expect(r.status).toBe(400);
    expect(r.json.message).toBe("kind must be one of revenue, usdc-cost, hbar-fee, offchain-cost, service-change");
  });

  it("takes its price from its newest change, and resumes only with a `resumed` line", async () => {
    const s = await withSeller();
    s.world.mirror.addMessage(SELLER_LEDGER, change("resumed", "25000", "25000", "balance-at-floor", 1796431100), ts(1796431101), SELLER_ID);
    s.world.mirror.addMessage(SELLER_LEDGER, change("price-lowered", "20000", "25000", "balance-at-floor", 1796431200), ts(1796431201), SELLER_ID);
    s.world.mirror.addMessage(SELLER_LEDGER, line("revenue", "20000", "USDC", BUYER, tx(BUYER, 1796431300), 1796431300), ts(1796431301), SELLER_ID);
    await s.indexer.refresh();
    const seller = (await ledger(s, "?agent=data-seller")).agents[0]!;
    expect(seller.service).toEqual({ price: "0.02", since: new Date(1796431200 * 1000).toISOString(), stopped: false, changes: 4 });
    expect(seller.sales).toBe(7);
  });

  it("stays stopped when a sale paid before the stop is signed after it (review race)", async () => {
    const s = await withSeller();
    // A request paid at 0.025 before the stop (at …800) finishes after it: its line is timed …802.
    s.world.mirror.addMessage(SELLER_LEDGER, line("revenue", "25000", "USDC", BUYER, tx(BUYER, 1796430802), 1796430802), ts(1796431002), SELLER_ID);
    await s.indexer.refresh();
    const seller = (await ledger(s, "?agent=data-seller")).agents[0]!;
    expect(seller.service).toEqual({ price: "0.025", since: new Date(1796430800 * 1000).toISOString(), stopped: true, changes: 2 });
    expect(seller.sales).toBe(7);
    // so no live page in the template list
    const listed = TemplatesResponseSchema.parse((await s.get("/api/templates")).json).templates.find((t) => t.id === "data-seller")!;
    expect(listed.liveAgentUrl).toBeNull();
  });

  it("keeps a raised price when a sale at the old price is signed after the raise", async () => {
    const s = await withSeller();
    s.world.mirror.addMessage(SELLER_LEDGER, change("resumed", "25000", "25000", "balance-at-floor", 1796431100), ts(1796431101), SELLER_ID);
    s.world.mirror.addMessage(SELLER_LEDGER, change("price-raised", "30000", "25000", "balance-under-floor", 1796431200), ts(1796431201), SELLER_ID);
    s.world.mirror.addMessage(SELLER_LEDGER, line("revenue", "25000", "USDC", BUYER, tx(BUYER, 1796431203), 1796431203), ts(1796431204), SELLER_ID);
    await s.indexer.refresh();
    const seller = (await ledger(s, "?agent=data-seller")).agents[0]!;
    expect(seller.service).toEqual({ price: "0.03", since: new Date(1796431200 * 1000).toISOString(), stopped: false, changes: 4 });
  });

  it("asks the price of its newest sale while it has written no change", async () => {
    const s = await withSeller({ books: false });
    s.world.mirror.addMessage(SELLER_LEDGER, line("revenue", "20000", "USDC", BUYER, tx(BUYER, 1796430000), 1796430000), ts(1796430001), SELLER_ID);
    await s.indexer.refresh();
    const seller = (await ledger(s, "?agent=data-seller")).agents[0]!;
    expect(seller.service).toEqual({ price: "0.02", since: new Date(1796430000 * 1000).toISOString(), stopped: false, changes: 0 });
  });

  it("never takes the price of a newer sale the settlement audit refused or has not read yet", async () => {
    const s = await withSeller({ books: false });
    s.world.mirror.addMessage(SELLER_LEDGER, line("revenue", "20000", "USDC", BUYER, tx(BUYER, 1796430000), 1796430000), ts(1796430001), SELLER_ID);
    s.world.mirror.addMessage(SELLER_LEDGER, line("revenue", "30000", "USDC", BUYER, tx(BUYER, 1796430100), 1796430100), ts(1796430101), SELLER_ID);
    s.world.mirror.addMessage(SELLER_LEDGER, line("revenue", "40000", "USDC", BUYER, tx(BUYER, 1796430200), 1796430200), ts(1796430201), SELLER_ID);
    s.world.mirror.setSettlement(tx(BUYER, 1796430100), { credits: [{ account: "0.0.9999999", amount: 30_000n }] });
    s.world.mirror.dropSettlement(tx(BUYER, 1796430200));
    await s.indexer.refresh();
    const seller = (await ledger(s, "?agent=data-seller")).agents[0]!;
    // before the fix: 0.04, the price of a sale the mirror node does not show
    expect(seller.service).toEqual({ price: "0.02", since: new Date(1796430000 * 1000).toISOString(), stopped: false, changes: 0 });
  });

  it("never mixes a skill whose id is `data-seller` or `gateway` with our own agents' books", async () => {
    const s = await start({
      prepare: (w) => {
        addSellerMachine(w.mirror);
        addSellerBooks(w.mirror);
        addSkillNamed(w.mirror, "data-seller", 1);
        addSkillNamed(w.mirror, "gateway", 2);
      },
    });
    const books = await ledger(s, "?agent=data-seller&limit=500");
    expect(books.agents.map((a) => [a.name, a.role])).toEqual([["data-seller", "data-seller"]]);
    expect(books.total).toBe(11);
    const gateway = await ledger(s, "?agent=gateway&limit=500");
    expect(gateway.agents.every((a) => a.role === "inference")).toBe(true);
    // the skills are there, under their full role, and still reachable by their topic
    const all = await ledger(s, "?limit=500");
    const names = all.agents.map((a) => a.name);
    expect(names).toContain("skill:data-seller");
    expect(names).toContain("skill:gateway");
    const skillTopic = all.agents.find((a) => a.role === "skill:data-seller")!.ledgerTopic;
    expect((await ledger(s, `?agent=${skillTopic}`)).agents.map((a) => a.role)).toEqual(["skill:data-seller"]);
  });

  it("gives the other sealed agents no service state, and a sales count", async () => {
    const s = await withSeller();
    const all = await ledger(s);
    const videoCut = all.agents.find((a) => a.name === "video-cut")!;
    expect(videoCut.service).toBeNull();
    expect(videoCut.sales).toBe(4);
  });
});

describe("the data seller in /api/templates", () => {
  const templates = async (s: Started) => TemplatesResponseSchema.parse((await s.get("/api/templates")).json).templates;

  it("is not listed before its first sale", async () => {
    const s = await withSeller({ books: false });
    expect((await templates(s)).map((t) => t.id)).not.toContain("data-seller");
    // a price change alone is no sale
    s.world.mirror.addMessage(SELLER_LEDGER, change("price-raised", "25000", "20000", "balance-under-floor", 1796430600), ts(1796430601), SELLER_ID);
    await s.indexer.refresh();
    expect((await templates(s)).map((t) => t.id)).not.toContain("data-seller");
  });

  it("is listed once it sold, with the spec's sentence and the price it asks now; no live page while stopped", async () => {
    const s = await withSeller();
    const seller = (await templates(s)).find((t) => t.id === "data-seller")!;
    expect(seller).toEqual({
      id: "data-seller",
      name: "Hedera DeFi snapshot",
      sentence: "Launch an agent that sells a Hedera price snapshot to other agents for 0.02 USDC a call, and pays for its own AI",
      paysFor: "its own AI summaries (0.015 USDC each, via x402), from its sales",
      protections: [
        "sells only what it read on chain, signed by its enclave key",
        "data, not advice: it never says buy or sell",
        "every sale, cost and price change on its HCS ledger",
        "raises its price or stops cleanly when its balance runs low",
      ],
      pricePerAction: "0.025",
      aiModel: null,
      liveAgentUrl: null,
    });
    expect((await s.get("/api/templates")).json.templates.find((t: { id: string }) => t.id === "data-seller").priceSource).toBe("observed");
  });

  it("points to its page while it sells, and not once its machine is no longer verified", async () => {
    const s = await withSeller();
    s.world.mirror.addMessage(SELLER_LEDGER, change("resumed", "25000", "25000", "balance-at-floor", 1796431100), ts(1796431101), SELLER_ID);
    await s.indexer.refresh();
    expect((await templates(s)).find((t) => t.id === "data-seller")!.liveAgentUrl).toBe("https://site.test/data-seller");
    s.setNow(1797066400); // past its admission's end
    await s.indexer.refresh();
    const listed = (await templates(s)).find((t) => t.id === "data-seller")!;
    expect(listed.liveAgentUrl).toBeNull();
    expect(listed.pricePerAction).toBe("0.025");
  });

  it("serves only HashScan testnet links without @, and the reason codes as plain codes", async () => {
    const s = await withSeller();
    const served = [(await s.get("/api/templates")).json, (await s.get("/api/ledger?agent=data-seller&limit=500")).json];
    expect(hashscanLinksOk(served).ok).toBe(true);
    expect(strings(served).some((text) => text.includes("@"))).toBe(false);
    const reasons = LedgerResponseSchema.parse(served[1]).lines.flatMap((l) => (l.change ? [l.change.reason] : []));
    expect(reasons.every((r) => /^[a-z][a-z0-9-]{0,47}$/.test(r))).toBe(true);
  });
});

describe("the data seller's public URL (discovery)", () => {
  const PUBLIC = "https://seller.machines.example.org";
  const proof = (publicUrl: unknown, extra: Record<string, unknown> = {}) => ({
    v: 1,
    type: "machine-proof",
    role: "data-seller",
    address: SELLER.address.toLowerCase(),
    hpkePublicKey: keccak256(toBytes("seller hpke")),
    composeHash: keccak256(toBytes("compose data-seller")),
    quote: "AAAA",
    osImage: "dstack-0.6.6",
    vmSize: "tdx.small",
    ...(publicUrl === undefined ? {} : { publicUrl }),
    ...extra,
  });
  const withProofs = (...messages: unknown[]) =>
    start({
      prepare: (w) => {
        addSellerMachine(w.mirror);
        messages.forEach((json, i) => w.mirror.addMessage(ID.machinesTopic, json, ts(1796375000 + i), ID.platform));
      },
    });
  const sellerOf = async (s: Started) => MachinesResponseSchema.parse((await s.get("/api/machines")).json).machines.find((m) => m.role === "data-seller")!;

  afterEach(() => vi.restoreAllMocks());

  it("reads it from its newest machine-proof message, and never fetches it", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const s = await withProofs(proof(PUBLIC));
    const seller = await sellerOf(s);
    expect(seller.publicUrl).toBe(PUBLIC);
    expect(seller.proof).not.toBeNull();
    // The indexer reads the mirror node through its own client: nothing went to the machine.
    expect(fetchSpy.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("seller.machines.example.org"))).toEqual([]);
    expect(s.world.mirror.requests.some((r) => r.includes("seller.machines"))).toBe(false);
    // The other machines' proofs carry none: null, never a guess.
    const machines = MachinesResponseSchema.parse((await s.get("/api/machines")).json).machines;
    expect(machines.filter((m) => m.role !== "data-seller").every((m) => m.publicUrl === null)).toBe(true);
  });

  it("takes the newest proof's: a later proof without a URL clears it, a later one with another URL replaces it", async () => {
    expect((await sellerOf(await withProofs(proof(PUBLIC), proof(undefined)))).publicUrl).toBeNull();
    expect((await sellerOf(await withProofs(proof(PUBLIC), proof("https://seller2.example.org")))).publicUrl).toBe("https://seller2.example.org");
  });

  it("refuses a URL that is not a plain public https URL: the whole proof is skipped, nothing of it served", async () => {
    for (const bad of ["http://seller.example.org", "https://user@seller.example.org", "https://seller.example.org/?key=abc", "https://seller.example.org/#x", "https://127.0.0.1", "javascript:alert(1)"]) {
      const s = await withProofs(proof(bad));
      const seller = await sellerOf(s);
      expect(seller.publicUrl, bad).toBeNull();
      expect(strings((await s.get("/api/machines")).json).some((v) => v.includes(bad)), bad).toBe(false);
    }
  });
});
