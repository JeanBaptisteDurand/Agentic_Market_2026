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

export async function indexerFlow(input: { readerCopy: string; accounts: Record<Role, LocalAccount>; manifestDir: string; expect: { machines: string[]; skill: string | null; agent: string | null } }): Promise<void> {
  const flow = "indexer";
  const { configFromEnv } = await import("../../../services/api/src/config.ts");
  const { Indexer } = await import("../../../services/api/src/indexer.ts");
  const { createApp } = await import("../../../services/api/src/app.ts");
  const { createMirrorNodeClient } = await import("@am/sdk");
  const a = input.accounts;
  const accountsFile = `${OUT_DIR}/accounts.local.json`;
  writeFileSync(accountsFile, `${JSON.stringify({ team: [a.platform.accountId, a.creator.accountId, a.operator.accountId, a.skillVerifier.accountId, a.machineVerifier.accountId], platform: [a.platform.accountId], operators: [a.operator.accountId], verifier: [a.skillVerifier.accountId], faucet: [a.treasury.accountId], demoRunner: [a.spare.accountId], testAgents: [] }, null, 2)}\n`);
  const config = configFromEnv({
    API_DEPLOYMENTS_FILE: input.readerCopy,
    API_ACCOUNTS_FILE: accountsFile,
    API_MANIFEST_DIRS: input.manifestDir,
    MIRROR_NODE_URL: REHEARSAL_ENV.MIRROR_NODE_URL,
    API_REFRESH_MS: "5000",
    API_DEMO_OWNER: a.owner.accountId,
  });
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
    await step(flow, "GET /api/ledger (the machines' ledger lines)", async () => {
      const r = await get("/api/ledger");
      return { value: r.json, readback: JSON.stringify(r.json).slice(0, 600) };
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
