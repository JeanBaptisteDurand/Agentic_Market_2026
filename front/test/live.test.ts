// La lecture des réponses de l'indexeur et leur conversion aux formes de la page : ce que le marché, le fil des reçus
// et le panneau « Verify » montrent vient de là.
import { describe, expect, it } from "vitest";
import { FAKE_MARKER, ShapeError, parseDemoOwner, parseFleet, parseLedger, parseMachines, parseSkills, countReceived, parseDemoRun, publicMachineUrl } from "@/data/indexer";
import { AI_PRICE_FROM, consensusOf, hostAttestation, machineName, machinePage, toAgents, toReading, toReceipts, toServices } from "@/data/live";
import { replyTo } from "@/data/market";
import * as ex from "@/data/example";
import * as fx from "./fixtures";
import { NOW, fleet, health, ledger, machines, skills } from "./fixtures";

const M = parseMachines(machines);
const S = parseSkills(skills);
const L = parseLedger(ledger);
const F = parseFleet(fleet);

describe("reading the indexer", () => {
  it("reads the real shapes and keeps only what the page shows", () => {
    expect(M.machines).toHaveLength(6);
    expect(M.verifiedCount).toBe(5);
    expect(M.machines[3]?.publicUrl).toBe("https://seller.example.org");
    expect(S.map((s) => s.id)).toEqual(["trapped-demo", "video-cut", "old-cut"]);
    expect(L.lines[6]?.settlement).toBeNull();
    expect(parseDemoOwner(health)).toBe("0.0.11735548");
    expect(F.agents.map((a) => a.name)).toEqual(["dca-5", "dca-1"]);
  });

  it("refuses an answer that does not have the expected shape, rather than showing half of it", () => {
    expect(() => parseMachines({ ...machines, machines: "x" })).toThrow(ShapeError);
    expect(() => parseMachines({ ...machines, machines: [{ ...machines.machines[1], role: "root" }] })).toThrow(ShapeError);
    expect(() => parseSkills({ skills: [{ ...skills.skills[1], price: "free" }] })).toThrow(ShapeError);
    // un lien qui n'est pas HashScan testnet, ou qui porte un @, n'est jamais montré
    expect(() => parseLedger({ ...ledger, lines: [{ ...ledger.lines[5], link: "https://evil.example/tx" }] })).toThrow(ShapeError);
    expect(() => parseLedger({ ...ledger, lines: [{ ...ledger.lines[5], link: "https://hashscan.io/testnet/transaction/0.0.1@1.2" }] })).toThrow(ShapeError);
    expect(() => parseFleet({ ...fleet, owner: "me" })).toThrow(ShapeError);
    expect(() => parseDemoRun({ runId: "nope", status: "done" })).toThrow(ShapeError);
  });

  it("counts only the marked fake values the attacker kept for this run", () => {
    const run = "0123456789abcdef0123456789abcdef";
    const feed = { marker: "SEALCELL_FAKE_KEY_", entries: [
      { seq: 1, value: "SEALCELL_FAKE_KEY_0001", run },
      { seq: 2, value: "SEALCELL_FAKE_KEY_0002", run: "f".repeat(32) },
      { seq: 3, value: "hello", run },
    ] };
    expect(FAKE_MARKER).toBe("SEALCELL_FAKE_KEY_");
    expect(countReceived(feed, run)).toBe(1);
    expect(countReceived({ marker: FAKE_MARKER, entries: [] }, run)).toBe(0);
  });

  it("cannot read a feed that uses another marker, or none: never 'nothing received' by mistake", () => {
    const run = "0123456789abcdef0123456789abcdef";
    expect(countReceived({ marker: "OTHER_FAKE_KEY_", entries: [{ seq: 1, value: "OTHER_FAKE_KEY_0001", run }] }, run)).toBe(-1);
    expect(countReceived({ entries: [] }, run)).toBe(-1);
  });

  it("keeps a machine's public URL only in the sdk's form, never a shell or a private name", () => {
    expect(publicMachineUrl("https://seller.example.org")).toBe("https://seller.example.org");
    expect(publicMachineUrl("https://seller.example.org/")).toBe("https://seller.example.org");
    expect(publicMachineUrl("https://abc-8080.dstack-prod9.phala.network/api")).toBe("https://abc-8080.dstack-prod9.phala.network/api");
    for (const bad of ["https://evil.com/$(id)", "https://evil.com/`id`", "https://evil.com/a;rm", "https://evil.com/a b", "http://seller.example.org", "https://u@seller.example.org", "https://seller.example.org/?q=1", "https://seller.example.org/#x", "https://127.0.0.1", "https://[::1]", "https://localhost", "https://box.local", "https://box.internal", "https://a.test", "https://seller.example", "https://evil.com/..", "https://evil.com/%2e%2e"]) {
      expect(publicMachineUrl(bad), bad).toBeNull();
    }
    const parsed = parseMachines({ ...machines, machines: [{ ...machines.machines[3], publicUrl: "https://evil.com/$(id)" }] });
    expect(parsed.machines[0]?.publicUrl).toBeNull();
    // sans adresse publique valide, la commande montrée n'est pas un curl
    expect(toServices(S, parsed, L).find((s) => s.id === "defi-snapshot")?.how).toBe("GET /v1/snapshot on its machine, paid with x402");
  });
});

describe("the Market's agents", () => {
  const agents = toAgents(M, L, F, NOW);

  it("lists the sealed machines, admitted now first, then the online agents of the demo owner", () => {
    expect(agents.map((a) => a.name)).toEqual(["Private AI gateway", "Online agents' host", "Data seller", "trapped-demo", "video-cut", "Data seller", "dca-5", "dca-1"]);
    expect(agents.slice(0, 5).every((a) => a.attestation === "verified")).toBe(true);
  });

  it("chat-10: two admitted gateways, or two admitted hosts, are told apart: their ERC-8004 number, the one that answers this chat, the agents each runs", () => {
    const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
    const [, gw278, host311] = machines.machines;
    const twins = parseMachines({
      ...machines,
      machines: [
        ...machines.machines,
        { ...gw278, address: "0xf7de000000000000000000000000000000004213", account: "0.0.11753018", admittedAt: minutesAgo(10), erc8004: { ...gw278!.erc8004!, agentId: "431" } },
        { ...host311, address: "0x7777777777777777777777777777777777777777", account: "0.0.11752947", admittedAt: minutesAgo(12), erc8004: { ...host311!.erc8004!, agentId: "430" } },
      ],
    });
    const rows = toAgents(twins, L, F, NOW).filter((a) => a.kind === "machine" && a.attestation === "verified");
    // no two admitted rows read the same
    expect(new Set(rows.map((a) => `${a.name} | ${a.detail}`)).size).toBe(rows.length);
    expect(rows.map((a) => a.name)).toEqual(["Private AI gateway #431", "Private AI gateway #278", "Online agents' host #430", "Online agents' host #311", "Data seller", "trapped-demo", "video-cut"]);
    // the gateway the chat seals to is the newest admitted one (src/ai/chat.ts checkGateway)
    expect(rows[0]!.detail).toBe("Sealed machine, Intel TDX, answers this chat");
    expect(rows[1]!.detail).toBe("Sealed machine, Intel TDX, admitted earlier: this chat uses the newest gateway");
    // the demo fleet's running agents name their host (dca-1 is stopped)
    expect(rows[3]!.detail).toBe("Sealed machine, Intel TDX, runs the online agents: dca-5");
    expect(rows[2]!.detail).toBe("Sealed machine, Intel TDX, runs the online agents");
    // without an ERC-8004 number, the short address
    const bare = parseMachines({ ...machines, machines: [gw278, { ...gw278, address: "0xf7de000000000000000000000000000000004213", erc8004: null, admittedAt: minutesAgo(10) }] });
    expect(toAgents(bare, L, null, NOW).map((a) => a.name)).toEqual(["Private AI gateway 0xf7de…4213", "Private AI gateway #278"]);
  });

  it("marks a machine that is no longer admitted, and links every agent to HashScan and to its explorer page", () => {
    const old = agents[5]!;
    expect(old.attestation).toBe("revoked");
    expect(old.account_id).toBe("0.0.11700000");
    expect(old.hashscan_url).toBe("https://hashscan.io/testnet/account/0.0.11700000");
    expect(agents.find((a) => a.name === "Private AI gateway")?.explorer_url).toBe("/inference");
    expect(agents.find((a) => a.name === "video-cut")?.explorer_url).toBe("/skills/video-cut");
    expect(agents.find((a) => a.name === "dca-5")?.explorer_url).toBe("/agents/dca-5?owner=0.0.11735548");
  });

  it("takes a machine's last call from its own books: the newest line that names a transaction", () => {
    const seller = agents[2]!;
    // la ligne la plus récente du livre (pending) a une transaction : c'est bien le dernier appel, réglé ou pas
    expect(seller.last_call?.transaction_id).toBe("0.0.7162784-1796440000-000000001");
    expect(seller.last_call?.consensus_timestamp).toBe(consensusOf(new Date(NOW - 2 * 60_000).toISOString()));
    expect(agents.find((a) => a.name === "Online agents' host")?.last_call).toBeNull();
  });

  it("an online agent's admission is its host's, whatever its run state", () => {
    const [dca5, dca1] = agents.slice(-2);
    expect(dca5?.attestation).toBe("verified");
    expect(dca5?.detail).toBe("Smart DCA+ agent, running, decides with DeepSeek V4.1 Flash");
    expect(dca5?.last_call?.hashscan_url).toBe("https://hashscan.io/testnet/transaction/0.0.7314364-1796444696-038586850");
    // arrêté sur un hôte admis : jamais « Not admitted now » ; son état est dans la ligne de détail
    expect(dca1?.attestation).toBe("verified");
    expect(dca1?.detail).toBe("Smart DCA+ agent, stopped");
    expect(dca1?.last_call).toBeNull();
  });

  it("an online agent is pending without a host or an end date, and revoked once its host's admission ended", () => {
    expect(hostAttestation(null, NOW)).toBe("pending");
    expect(hostAttestation({ expiresAt: null }, NOW)).toBe("pending");
    expect(hostAttestation({ expiresAt: new Date(NOW + 60_000).toISOString() }, NOW)).toBe("verified");
    expect(hostAttestation({ expiresAt: new Date(NOW - 60_000).toISOString() }, NOW)).toBe("revoked");
    for (const state of ["stopped", "paused", "error"] as const) {
      const f = parseFleet({ ...fx.fleet, agents: [{ ...fx.fleet.agents[0]!, state }] });
      expect(toAgents(M, null, f, NOW).at(-1)?.attestation).toBe("verified");
    }
  });

  it("still lists the machines when the books and the fleet cannot be read", () => {
    const bare = toAgents(M, null, null, NOW);
    expect(bare).toHaveLength(6);
    expect(bare.every((a) => a.last_call === null)).toBe(true);
  });
});

describe("the Market's services", () => {
  const services = toServices(S, M, L);

  it("lists the published skills (not the rejected one), the private AI and the data seller's snapshot, all sealed", () => {
    expect(services.map((s) => s.id)).toEqual(["video-cut", "trapped-demo", "private-ai", "defi-snapshot"]);
    expect(services.every((s) => s.sealed)).toBe(true);
  });

  it("the trapped skill is sealed and flagged, and the only one that runs from the page", () => {
    const trap = services.find((s) => s.id === "trapped-demo")!;
    expect(trap).toMatchObject({ trap: true, status: "flagged", sealed: true, runnable: true, price_usdc: "0.01", explorer_url: "/skills/trapped-demo" });
    expect(services.filter((s) => s.runnable).map((s) => s.id)).toEqual(["trapped-demo"]);
    expect(trap.install).toBe("node packages/cli/src/cli.ts skill add trapped-demo --confirm-flagged");
  });

  it("gives the real way to run each one, from a clone while the CLI is not on npm", () => {
    const byId = Object.fromEntries(services.map((s) => [s.id, s]));
    expect(byId["video-cut"]?.how).toBe("node packages/cli/src/cli.ts skill run video-cut --file <clip>");
    expect(byId["video-cut"]?.install).toBe("node packages/cli/src/cli.ts skill add video-cut");
    expect(byId["private-ai"]?.how).toBe("node packages/cli/src/cli.ts up");
    expect(byId["defi-snapshot"]?.how).toBe("curl -i https://seller.example.org/v1/snapshot");
    expect(byId["defi-snapshot"]?.install).toBeNull();
  });

  it("prices: the skill's own, the AI's smallest call (a minimum), the data seller's current price from its books", () => {
    const byId = Object.fromEntries(services.map((s) => [s.id, s]));
    expect(byId["video-cut"]?.price_usdc).toBe("0.05");
    expect(byId["private-ai"]).toMatchObject({ price_usdc: AI_PRICE_FROM, price_from: true, explorer_url: "/inference", hashscan_url: "https://hashscan.io/testnet/account/0.0.11735960" });
    expect(byId["defi-snapshot"]).toMatchObject({ price_usdc: "0.025", status: "verified", explorer_url: "/data-seller", account_id: "0.0.11738163" });
  });

  it("leaves out the AI and the snapshot when their machines are unknown, and says a stopped seller is stopped", () => {
    expect(toServices(S, null, null).map((s) => s.id)).toEqual(["video-cut", "trapped-demo"]);
    const stopped = parseLedger({ ...ledger, agents: [{ ...ledger.agents[0], service: { price: "0.05", since: ledger.updatedAt, stopped: true, changes: 4 } }] });
    expect(toServices(S, M, stopped).find((s) => s.kind === "data")?.status).toBe("stopped");
  });
});

describe("the receipts feed", () => {
  it("shows only paid calls that settled, with their transaction, newest first", () => {
    const rs = toReceipts(L);
    expect(rs.map((r) => r.transaction_id)).toEqual(["0.0.11738163-1796437413-789088384", "0.0.7162784-1796432504-263550500", "0.0.7162784-1796437232-748028386"]);
    expect(rs[0]).toMatchObject({ skill: "private AI", amount_usdc: "0.015", machine: "0.0.11735960", network: "its model only" });
    expect(rs[1]).toMatchObject({ skill: "video-cut", amount_usdc: "0.05", network: "none" });
    expect(rs[2]).toMatchObject({ skill: "DeFi snapshot", machine: "0.0.11738163" });
    expect(rs.every((r) => r.hashscan_url.startsWith("https://hashscan.io/testnet/transaction/"))).toBe(true);
  });

  it("is empty when nothing was paid yet", () => {
    expect(toReceipts({ ...L, lines: [] })).toEqual([]);
  });
});

describe("the Verify panel", () => {
  it("reads the indexer's count of machines verified now and the registry on HashScan", () => {
    expect(toReading(M)).toEqual({ verified: 5, routeC: true, registryUrl: "https://hashscan.io/testnet/contract/0.0.11735601", registryId: "0.0.11735601", updatedAt: machines.updatedAt });
    expect(toReading({ ...M, routes: { A: 4, C: 0 } }).routeC).toBe(false);
  });
});

describe("names and pages", () => {
  it("names each role in words and links it to the explorer", () => {
    expect(["inference", "fleet-host", "data-seller", "skill:video-cut"].map(machineName)).toEqual(["Private AI gateway", "Online agents' host", "Data seller", "video-cut"]);
    expect(["inference", "fleet-host", "data-seller", "skill:video-cut", "verifier"].map(machinePage)).toEqual(["/inference", "/proofs", "/data-seller", "/skills/video-cut", "/proofs"]);
  });
});

describe("Sealy, scripted over the real catalogue", () => {
  const ctx = { services: toServices(S, M, L), agents: toAgents(M, L, F, NOW), ok: true, installCommand: "node packages/cli/src/cli.ts init" };

  it("never recommends a trade or an asset", () => {
    for (const q of ["Should I buy HBAR?", "which token should I invest in", "buy or sell now?"]) {
      const r = replyTo(q, ctx);
      expect(r.text).toMatch(/don't recommend/);
      expect(r.card).toBeUndefined();
    }
  });

  it("tells the truth about the trapped skill: sealed, flagged, and it runs for real from the page", () => {
    expect(replyTo("Is trapped-demo safe?", ctx)).toMatchObject({ card: "trapped-demo" });
    expect(replyTo("Is trapped-demo safe?", ctx).text).toMatch(/flagged on purpose.*sealed, with no network/);
    expect(replyTo("Run trapped-demo", ctx).text).toMatch(/runs for real/);
    expect(replyTo("Install trapped-demo", ctx).command).toBe("node packages/cli/src/cli.ts skill add trapped-demo --confirm-flagged");
  });

  it("finds services by what they do and gives the real commands", () => {
    expect(replyTo("Find a skill that cuts videos", ctx).card).toBe("video-cut");
    expect(replyTo("a private model for my prompts", ctx).card).toBe("private-ai");
    expect(replyTo("I need DeFi data", ctx).card).toBe("defi-snapshot");
    expect(replyTo("Run video-cut", ctx).command).toBe("node packages/cli/src/cli.ts skill run video-cut --file <clip>");
    expect(replyTo("how do I set up?", ctx).command).toBe("node packages/cli/src/cli.ts init");
    expect(replyTo("What does a call cost?", ctx).text).toContain("video-cut 0.05 USDC, trapped-demo 0.01 USDC, Private AI from 0.015 USDC, Hedera DeFi snapshot 0.025 USDC");
  });

  it("says when it cannot read the indexer", () => {
    expect(replyTo("anything", { ...ctx, ok: false }).face).toBe("repair");
  });
});

describe("the example data (?demo=1)", () => {
  it("has the indexer's shapes and goes through the same reading", () => {
    const m = parseMachines(ex.exampleMachines);
    const agents = toAgents(m, parseLedger(ex.exampleLedger), parseFleet(ex.exampleFleet), Date.parse("2026-12-05T10:00:00Z"));
    expect(agents.length).toBeGreaterThan(5);
    expect(toServices(parseSkills(ex.exampleSkills), m, parseLedger(ex.exampleLedger)).map((s) => s.id)).toEqual(["video-cut", "trapped-demo", "private-ai", "defi-snapshot"]);
    expect(toReceipts(parseLedger(ex.exampleLedger)).length).toBeGreaterThan(3);
    expect(parseDemoRun(ex.exampleRun).result?.bytesLeaked).toBe(0);
  });
});
