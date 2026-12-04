/**
 * The indexer (`services/api`) pointed at the LOCAL mirror node: its real `Indexer` and routes,
 * in process. It reads the deployments file through the shared schema, whose literals are
 * testnet's: it gets a copy of the local file with those two fields (`readerCopy`, nothing else
 * changed; written in out/, never in deployments/).
 */
import { writeFileSync } from "node:fs";
import type { LocalAccount, Role } from "./accounts.ts";
import { OUT_DIR, REHEARSAL_ENV } from "./env.ts";
import { sleep } from "./hedera.ts";
import { step } from "./results.ts";

/** The indexer's config on the local mirror node (the accounts file written in out/). */
async function indexerConfig(input: { readerCopy: string; accounts: Record<Role, LocalAccount>; manifestDirs: string[] }) {
  const { configFromEnv } = await import("../../../services/api/src/config.ts");
  const a = input.accounts;
  const accountsFile = `${OUT_DIR}/accounts.local.json`;
  writeFileSync(accountsFile, `${JSON.stringify({ team: [a.platform.accountId, a.creator.accountId, a.operator.accountId, a.skillVerifier.accountId, a.machineVerifier.accountId], platform: [a.platform.accountId], operators: [a.operator.accountId], verifier: [a.skillVerifier.accountId], faucet: [a.treasury.accountId], demoRunner: [a.spare.accountId], testAgents: [] }, null, 2)}\n`);
  return configFromEnv({
    API_DEPLOYMENTS_FILE: input.readerCopy,
    API_ACCOUNTS_FILE: accountsFile,
    API_MANIFEST_DIRS: input.manifestDirs.join(","),
    MIRROR_NODE_URL: REHEARSAL_ENV.MIRROR_NODE_URL,
    API_REFRESH_MS: "5000",
    API_DEMO_OWNER: a.owner.accountId,
  });
}

/** The indexer served over HTTP on 127.0.0.1 (the MCP's `skill_add` reads `/api/skills/<id>/manifest` there). */
export async function startIndexerHttp(input: { readerCopy: string; accounts: Record<Role, LocalAccount>; manifestDirs: string[]; port: number }): Promise<{ url: string; close(): void }> {
  const { Indexer } = await import("../../../services/api/src/indexer.ts");
  const { createApp } = await import("../../../services/api/src/app.ts");
  const { createMirrorNodeClient } = await import("@am/sdk");
  const { serveFetch } = await import("./machines.ts");
  const config = await indexerConfig(input);
  const indexer = new Indexer({ config, mirror: createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl }) });
  indexer.start();
  const app = createApp(indexer);
  const server = await serveFetch((request) => app.fetch(request), input.port);
  return { url: `http://127.0.0.1:${input.port}`, close: () => (indexer.stop(), server.close()) };
}

export async function indexerFlow(input: { readerCopy: string; accounts: Record<Role, LocalAccount>; manifestDir: string; manifestDirs?: string[]; expect: { machines: string[]; skill: string | null; agent: string | null; dataSeller?: boolean; skills?: string[] } }): Promise<void> {
  const flow = "indexer";
  const { Indexer } = await import("../../../services/api/src/indexer.ts");
  const { createApp } = await import("../../../services/api/src/app.ts");
  const { createMirrorNodeClient } = await import("@am/sdk");
  const a = input.accounts;
  const config = await indexerConfig({ readerCopy: input.readerCopy, accounts: a, manifestDirs: [input.manifestDir, ...(input.manifestDirs ?? [])] });
  const indexer = new Indexer({ config, mirror: createMirrorNodeClient({ baseUrl: config.mirrorNodeUrl }) });
  indexer.start();
  const app = createApp(indexer);
  const get = async (path: string) => {
    const r = await app.request(path);
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };
  try {
    // a few refreshes (the first one reads everything from the mirror node)
    let health = await get("/api/health");
    for (let i = 0; i < 30 && !(health.json["ready"] ?? health.json["ok"]); i++) {
      await sleep(2000);
      health = await get("/api/health");
    }
    await sleep(12_000);
    await step(flow, "GET /api/health", async () => ({ value: health, readback: JSON.stringify((await get("/api/health")).json).slice(0, 400) }));
    await step(flow, "GET /api/machines lists the admitted machines", async () => {
      const r = await get("/api/machines");
      const text = JSON.stringify(r.json);
      const missing = input.expect.machines.filter((addr) => !text.toLowerCase().includes(addr.toLowerCase()));
      if (missing.length) throw new Error(`missing ${missing.join(", ")}: ${text.slice(0, 500)}`);
      return { value: r.json, readback: text.slice(0, 600) };
    });
    if (input.expect.skill) {
      const skill = input.expect.skill;
      await step(flow, "GET /api/skills lists the skill (status, price, split)", async () => {
        const r = await get("/api/skills");
        const text = JSON.stringify(r.json);
        if (!text.includes(skill)) throw new Error(`no ${skill}: ${text.slice(0, 500)}`);
        return { value: r.json, readback: text.slice(0, 600) };
      });
      await step(flow, "GET /api/skills/<id>/manifest returns the exact registered bytes (I5)", async () => {
        const r = await app.request(`/api/skills/${skill}/manifest`);
        const bytes = new Uint8Array(await r.arrayBuffer());
        const { keccak256 } = await import("viem");
        return { value: r.status, readback: `HTTP ${r.status}, ${bytes.length} bytes, keccak256 ${keccak256(bytes)}` };
      });
    }
    for (const id of input.expect.skills ?? []) {
      await step(flow, `GET /api/skills/${id}/manifest: the exact registered bytes (I5)`, async () => {
        const r = await app.request(`/api/skills/${id}/manifest`);
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        const bytes = new Uint8Array(await r.arrayBuffer());
        const { keccak256 } = await import("viem");
        return { value: r.status, readback: `${bytes.length} bytes, keccak256 ${keccak256(bytes)}` };
      });
    }
    if (input.expect.dataSeller) {
      await step(flow, "GET /api/ledger?agent=data-seller (the site's /data-seller page data): sales, AI costs, price changes", async () => {
        const r = await get("/api/ledger?agent=data-seller");
        const text = JSON.stringify(r.json);
        const problem = r.status === 200 ? dataSellerLedgerProblem(r.json) : `HTTP ${r.status}`;
        if (problem !== null) throw new Error(`${problem}: ${text.slice(0, 500)}`);
        return { value: r.json, readback: text.slice(0, 700) };
      });
      await step(flow, "GET /api/templates lists the data seller once it has sold", async () => {
        const r = await get("/api/templates");
        const text = JSON.stringify(r.json);
        if (!text.includes("data-seller")) throw new Error(text.slice(0, 400));
        return { value: r.json, readback: text.slice(0, 500) };
      });
    }
    await step(flow, "GET /api/ledger (the machines' ledger lines)", async () => {
      const r = await get("/api/ledger");
      return { value: r.json, readback: JSON.stringify(r.json).slice(0, 600) };
    });
    // since PR 70 (HP5): a revenue line counts only once the mirror node shows its settlement; on the
    // local mirror node every one must go from pending to verified, and a refused one is a finding
    await step(flow, "the settlement audit (services/api settlementAudit): every revenue line goes from pending to verified on the local mirror node, none refused", async () => {
      type Row = { ledgerTopic: string; sequence: number; amount: string; settlement?: { status: string; reason: string | null } | null };
      const read = async () => ((await get("/api/ledger?kind=revenue&limit=500")).json["lines"] as Row[] | undefined) ?? [];
      const count = (rows: Row[]) => {
        const c: Record<string, number> = { verified: 0, pending: 0, refused: 0, none: 0 };
        for (const r of rows) c[r.settlement?.status ?? "none"] = (c[r.settlement?.status ?? "none"] ?? 0) + 1;
        return c;
      };
      const first = count(await read());
      let rows = await read();
      // the audit calls a line refused after 180 s without its settlement: wait a little longer than that at most
      for (let i = 0; i < 100 && rows.some((r) => r.settlement?.status === "pending"); i++) {
        await sleep(2000);
        rows = await read();
      }
      const last = count(rows);
      const refused = rows.filter((r) => r.settlement?.status === "refused").map((r) => `${r.ledgerTopic}#${r.sequence} ${r.amount}: ${r.settlement?.reason}`);
      if (rows.length === 0) throw new Error("no revenue line");
      if (refused.length > 0 || last["pending"]! > 0 || last["none"]! > 0) throw new Error(`refused ${refused.join("; ") || 0}; ${JSON.stringify(last)}`);
      return { value: last, readback: `${rows.length} revenue lines; first read ${JSON.stringify(first)}; then ${JSON.stringify(last)}` };
    });
    await step(flow, "GET /api/revenue", async () => {
      const r = await get("/api/revenue");
      return { value: r.json, readback: JSON.stringify(r.json).slice(0, 500) };
    });
    if (input.expect.agent) {
      const agent = input.expect.agent;
      await step(flow, "GET /api/fleet?owner= lists the agent", async () => {
        const r = await get(`/api/fleet?owner=${a.owner.accountId}`);
        const text = JSON.stringify(r.json);
        if (!text.includes(agent)) throw new Error(`no ${agent}: ${text.slice(0, 500)}`);
        return { value: r.json, readback: text.slice(0, 700) };
      });
      await step(flow, "GET /api/agents/<name>?owner= (the agent detail)", async () => {
        const r = await get(`/api/agents/${agent}?owner=${a.owner.accountId}`);
        if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.json).slice(0, 400)}`);
        return { value: r.json, readback: JSON.stringify(r.json).slice(0, 700) };
      });
    }
  } finally {
    indexer.stop();
  }
}

/**
 * The data seller's lines in an `/api/ledger?agent=data-seller` answer, checked by kind (the
 * same lines as the data seller flow's mirror-node step): the agent is listed, and its lines
 * hold a service-change, at least two revenue lines and one usdc-cost. Null when they do.
 */
export function dataSellerLedgerProblem(json: unknown): string | null {
  const body = json as { agents?: Array<{ name?: string; ledgerTopic?: string }>; lines?: Array<{ ledgerTopic?: string; kind?: string }> } | null;
  const agent = body?.agents?.find((a) => a.name === "data-seller");
  if (!agent) return "no data-seller agent";
  const kinds = (body?.lines ?? []).filter((l) => l.ledgerTopic === agent.ledgerTopic).map((l) => l.kind);
  const count = (kind: string) => kinds.filter((k) => k === kind).length;
  if (count("service-change") < 1) return "no service-change line";
  if (count("revenue") < 2) return `${count("revenue")} revenue lines, expected at least 2`;
  if (count("usdc-cost") < 1) return "no usdc-cost line";
  return null;
}
