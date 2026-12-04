/**
 * The indexer's soak (docs/load.md § 3): the indexer follows the repository's fake mirror node
 * (services/api/test) while a producer keeps adding what the demo writes, several times faster:
 * ledger lines, journal decisions, machines admitted, skills published, new agents with their
 * vault and journal, faucet grants. Visitors read the site's and the panel's routes all along.
 * Every minute: memory after a GC, CPU, the refresh's duration, the routes' latencies, the sizes
 * of the indexer's own maps. `LOAD_SOAK_MINUTES` (default 30).
 */
import { rm } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { encodeAbiParameters, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { buildBirthCertificate, createMirrorNodeClient, signBirthCertificate, templateHash, toLongZeroAddress } from "@am/sdk";
import { createApp, Indexer } from "@am/api";
import { ABIS } from "../../../services/api/src/events.ts";
import { buildWorld, ID, IMAGE, KEYS, NOW, RULES_HASH, RULES_TEXT, ts } from "../../../services/api/test/world.ts";
import { collectGarbage, memory, quantile } from "../src/harness.ts";
import { LOAD, SOAK_MINUTES, record } from "../src/report.ts";
import { serveFetch } from "../src/serve.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const h = (label: string) => keccak256(toBytes(label));
const SAUCER_USDC = "0x0000000000000000000000000000000000001549";
const USDC = "0x0000000000000000000000000000000000068cda";
const WHBAR = "0x0000000000000000000000000000000000003ad2";
const PATH_V2 = `${SAUCER_USDC}000bb8${WHBAR.slice(2)}` as const;
const PATH_V1 = `${SAUCER_USDC}${WHBAR.slice(2)}` as const;
const routeKey = (venue: number, path: `0x${string}`) => keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "bytes" }], [venue, path]));
/** The indexer refreshes every 2 s here (production: 8 s): four times the reads. */
const REFRESH_MS = 2_000;

describe.skipIf(!LOAD)("the indexer's soak", () => {
  it(`follows a mirror node that keeps producing for ${SOAK_MINUTES} minutes: memory follows the chain's history only, refreshes and routes stay fast`, async () => {
    const world = await buildWorld();
    const m = world.mirror;
    const registry = { id: ID.registry, address: toLongZeroAddress(ID.registry) };
    const skills = { id: ID.skillRegistry, address: toLongZeroAddress(ID.skillRegistry) };
    const factory = { id: ID.factory, address: toLongZeroAddress(ID.factory) };
    const started = Date.now();
    const simNow = () => NOW + Math.floor((Date.now() - started) / 1000);
    let nanos = 0;
    const stamp = () => ts(simNow(), ++nanos % 999_999_999);
    const counts = { ledgerLines: 0, decisions: 0, machines: 0, skills: 0, agents: 0, grants: 0 };

    const line = (counterparty: string, at: number) => ({ v: 1, type: "ledger-line", line: { kind: "revenue", amount: "15000", asset: "USDC", counterparty, txId: `${counterparty}-${at}-${String(nanos).padStart(9, "0")}`, receiptHash: h(`receipt ${nanos}`), at } });
    const addLedgerLine = () => {
      const payer = `0.0.${8_200_000 + (counts.ledgerLines % 500)}`;
      const onGateway = counts.ledgerLines % 4 !== 0;
      m.addMessage(onGateway ? ID.gatewayLedger : ID.videoCutLedger, line(payer, simNow()), stamp(), onGateway ? ID.gateway : ID.videoCut);
      counts.ledgerLines++;
    };
    const agents: Array<{ journal: string; account: string; turn: number }> = [{ journal: ID.journal, account: ID.agent, turn: 35 }];
    const addDecision = () => {
      const a = agents[counts.decisions % agents.length]!;
      a.turn++;
      m.addMessage(a.journal, { v: 1, type: "decision", turn: a.turn, decision: "skip", amount: null, tokenId: null, venue: null, reason: "Price 1.2% above its 7-day average.", aiModel: null, aiReceiptHash: null, data: { avg7d: "0.05183" } }, stamp(), a.account);
      counts.decisions++;
    };
    const addMachine = () => {
      const k = counts.machines++;
      const key = privateKeyToAccount(h(`load machine ${k}`));
      m.addEvent(registry, ABIS.EnclaveRegistry, "EnclaveAdmitted", { key: key.address, roleId: h("skill:video-cut"), imageId: IMAGE.videoCut, role: "skill:video-cut", expiresAt: BigInt(simNow() + 86_400 * 8), route: 1, sender: KEYS.platform.address }, stamp());
    };
    const addSkill = () => {
      const k = counts.skills++;
      const id = `load-skill-${k}`;
      m.addEvent(skills, ABIS.SkillRegistry, "SkillPublished", { idKey: h(id), creator: KEYS.creator.address, publication: { id, version: "1.0.0", manifestHash: h(`manifest ${id}`), packageHash: h(`package ${id}`), imageId: h(`image ${id}`), price: 50000n, creatorBps: 8500, operatorBps: 1000, platformBps: 500 } }, stamp());
      m.addEvent(skills, ABIS.SkillRegistry, "SkillStatusChanged", { idKey: h(id), id, version: "1.0.0", status: 2, reportHash: h(`report ${id}`), measuredImageId: h(`image ${id}`) }, stamp());
    };
    const addAgent = async () => {
      const k = counts.agents++;
      const agent = privateKeyToAccount(h(`load agent ${k}`));
      const vaultAddress = `0x${(0x9b000000 + k).toString(16).padStart(40, "9")}`;
      const vault = { id: `0.0.${7_600_000 + k}`, address: vaultAddress };
      const account = `0.0.${7_700_000 + k}`;
      const journal = `0.0.${7_800_000 + k}`;
      // a visitor's own owner account (the demo owner keeps dca-1 only)
      const owner = privateKeyToAccount(h(`load owner ${k}`));
      const ownerAccount = `0.0.${7_950_000 + k}`;
      const at = simNow();
      m.addAccount(ownerAccount, owner.address, ts(at - 100), 50_000_000_000n);
      m.addContract(vault.id, vaultAddress);
      m.addEvent(factory, ABIS.AgentVaultFactory, "VaultCreated", { owner: owner.address, vault: vaultAddress, rulesHash: RULES_HASH }, stamp());
      const v = (name: string, args: Record<string, unknown>, index: number) => m.addEvent(vault, ABIS.AgentVault, name, args, ts(at, 100 + index), index);
      v("TokenLimitSet", { token: SAUCER_USDC, dailyCap: 2000000n, maxPerOp: 500000n }, 0);
      v("TokenLimitSet", { token: USDC, dailyCap: 400000n, maxPerOp: 400000n }, 1);
      v("TopUpSet", { token: USDC, dailyCap: 400000n }, 2);
      v("RoutersSet", { routerV2: "0x0000000000000000000000000000000000159398", routerV1: "0x0000000000000000000000000000000000004b40" }, 3);
      v("SwapRouteSet", { routeKey: routeKey(0, PATH_V2), venue: 0, path: PATH_V2, allowed: true, minRate: 0n }, 4);
      v("SwapRouteSet", { routeKey: routeKey(1, PATH_V1), venue: 1, path: PATH_V1, allowed: true, minRate: 0n }, 5);
      v("EndsAtSet", { endsAt: 1796947200n }, 6);
      v("GuardianSet", { guardian: "0x0000000000000000000000000000000000000000" }, 7);
      v("RulesHashSet", { rulesHash: RULES_HASH }, 8);
      v("AgentRegistered", { agent: agent.address, host: KEYS.host.address, templateHash: templateHash("smart-dca-plus"), rulesHash: RULES_HASH, bornAt: BigInt(at) }, 9);
      const orders = `0.0.${7_900_000 + k}`;
      m.addTopicCreation(orders, ownerAccount, ts(at, 30));
      m.addMessage(orders, { v: 1, type: "set-rules", rulesJson: RULES_TEXT, rulesHash: RULES_HASH }, ts(at, 31), ownerAccount);
      m.addAccount(account, agent.address, ts(at, 50), 2_000_000_000n);
      m.addTopicCreation(journal, account, ts(at, 60));
      const certificate = await signBirthCertificate(buildBirthCertificate({ agent: agent.address, owner: owner.address, templateId: "smart-dca-plus", rulesHash: RULES_HASH, vault: vaultAddress, bornAt: at }), KEYS.host);
      m.addMessage(journal, { v: 1, type: "born", name: `dca-load-${k}`, template: "smart-dca-plus", aiModel: "deepseek/deepseek-v4.1-flash-1017", turnSeconds: 3600, certificate, erc8004AgentId: String(300 + k), ordersTopic: orders }, stamp(), account);
      agents.push({ journal, account, turn: 0 });
    };
    const addGrant = () => {
      m.addTokenTransfer("0.0.429274", ID.faucet, `0.0.${8_300_000 + counts.grants++}`, 500000n, stamp());
    };

    const mirror = createMirrorNodeClient({ baseUrl: world.config.mirrorNodeUrl, fetch: world.mirror.fetch });
    const indexer = new Indexer({ config: world.config, mirror, now: () => simNow() * 1000 });
    await indexer.refresh();
    const served = await serveFetch(createApp(indexer).fetch);
    const routes = ["/api/health", "/api/machines", "/api/skills", "/api/ledger", "/api/revenue", `/api/fleet?owner=${ID.owner}`, `/api/agents/dca-1?owner=${ID.owner}`, "/api/templates", "/api/owners"];

    let stop = false;
    let refreshes = 0;
    let refreshFailures = 0;
    let refreshMax = 0;
    let latencies: number[] = [];
    const statuses: Record<string, number> = {};
    // the producer: ≈ 5 ledger lines and 1 decision a second; a machine, a skill, an agent, a grant every 20 to 30 s
    const producer = (async () => {
      for (let tick = 0; !stop; tick++) {
        for (let i = 0; i < 5; i++) addLedgerLine();
        addDecision();
        if (tick % 20 === 0) addMachine();
        if (tick % 30 === 0) addSkill();
        if (tick % 20 === 10) await addAgent();
        if (tick % 10 === 5) addGrant();
        await sleep(1_000);
      }
    })();
    const refresher = (async () => {
      while (!stop) {
        const t0 = performance.now();
        await indexer.refresh();
        refreshes++;
        if (indexer.lastRefresh?.ok !== true) refreshFailures++;
        refreshMax = Math.max(refreshMax, performance.now() - t0);
        await sleep(REFRESH_MS);
      }
    })();
    const visitors = Array.from({ length: 20 }, async (_, i) => {
      for (let n = 0; !stop; n++) {
        const t0 = performance.now();
        const response = await fetch(`${served.origin}${routes[(i + n) % routes.length]}`);
        await response.arrayBuffer();
        latencies.push(performance.now() - t0);
        statuses[response.status] = (statuses[response.status] ?? 0) + 1;
        await sleep(200);
      }
    });

    const minutes: unknown[] = [];
    const sizes = () => {
      const x = indexer as unknown as Record<string, Map<unknown, unknown> | Set<unknown>>;
      const out: Record<string, number> = {};
      for (const name of ["logStreams", "topicStreams", "accountCache", "contractIds", "createdTopicCache", "balances", "allowances", "ordersTopicOf", "notOrders", "certificates", "faucetStreams", "vaultReadAt", "lastVault", "lastAgent", "sentinelOrdersMiss"]) out[name] = x[name]?.size ?? -1;
      return out;
    };
    const fleetAgents = async () => ((await (await fetch(`${served.origin}/api/fleet?owner=${ID.owner}`)).json()) as { agents: unknown[] }).agents.length;
    const allAgents = async () => ((await (await fetch(`${served.origin}/api/owners`)).json()) as { owners: Array<{ agents: unknown[] }> }).owners.reduce((n, o) => n + o.agents.length, 0);
    collectGarbage();
    const first = memory();
    let cpu = process.cpuUsage();
    let wall = performance.now();
    for (let minute = 1; minute <= SOAK_MINUTES; minute++) {
      await sleep(60_000);
      world.mirror.requests.length = 0; // the double's own log of requests, not the indexer's
      const used = process.cpuUsage(cpu);
      const elapsed = performance.now() - wall;
      cpu = process.cpuUsage();
      wall = performance.now();
      const sorted = latencies.sort((a, b) => a - b);
      latencies = [];
      collectGarbage();
      collectGarbage();
      const row = {
        minute,
        events: { ...counts },
        memory: memory(),
        cpuPercent: Math.round(((used.user + used.system) / 1000 / elapsed) * 100),
        refresh: { count: refreshes, failures: refreshFailures, lastMs: indexer.lastRefresh?.durationMs ?? null, maxMs: Math.round(refreshMax) },
        routes: { requests: sorted.length, p50: Math.round(quantile(sorted, 0.5) * 10) / 10, p99: Math.round(quantile(sorted, 0.99) * 10) / 10, max: Math.round((sorted.at(-1) ?? 0) * 10) / 10, statuses: { ...statuses } },
        demoFleetAgents: await fleetAgents(),
        agentsServed: await allAgents(),
        sizes: sizes(),
      };
      refreshMax = 0;
      minutes.push(row);
      record("soak.minute", row);
    }
    stop = true;
    await Promise.all([producer, refresher, ...visitors]);
    await served.close();
    await rm(world.dir, { recursive: true, force: true });

    if (minutes.length === 0) return;
    type Row = { memory: { heapUsedMb: number }; refresh: { failures: number; maxMs: number }; routes: { p99: number; statuses: Record<string, number> }; events: typeof counts; demoFleetAgents: number };
    const rows = minutes as Row[];
    const last = rows.at(-1)!;
    const weight = (e: typeof counts) => e.ledgerLines + e.decisions + e.machines + e.skills * 2 + e.agents * 13 + e.grants;
    // from the end of the first minute (caches and compiled code warmed up) to the end
    const base = rows[0]!;
    const perEventKb = rows.length < 3 ? null : ((last.memory.heapUsedMb - base.memory.heapUsedMb) * 1024) / Math.max(1, weight(last.events) - weight(base.events));
    record("soak.end", { minutes: SOAK_MINUTES, first, last: last.memory, eventsAdded: weight(last.events), perEventKb: perEventKb === null ? null : Math.round(perEventKb * 100) / 100 });
    expect(last.refresh.failures).toBe(0);
    expect(Object.keys(last.routes.statuses)).toEqual(["200"]);
    expect(rows.every((r) => r.demoFleetAgents === 1)).toBe(true);
    expect(last.routes.p99).toBeLessThan(250);
    // the heap follows the chain's history (each event kept once, decoded), nothing else
    if (perEventKb !== null) expect(perEventKb).toBeLessThan(8);
  });
});
