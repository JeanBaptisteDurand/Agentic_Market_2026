/**
 * Phase 2 of the rehearsal: the product's real code against the local network (after `setup`).
 * The local network profile is applied first (profile.ts), then every product module is imported.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Deployments } from "@am/sdk";
import { localAccounts } from "./accounts.ts";
import { LOCAL_DEPLOYMENTS, OUT_DIR, REHEARSAL_ENV } from "./env.ts";
import { createLocalFacilitator, pointX402SdkAtLocalNode } from "./facilitator.ts";
import { applyLocalProfile, refusedUrls } from "./profile.ts";
import { record } from "./results.ts";
import type { LocalStandIns } from "./setup.ts";

/** The local file with the shared schema's two literals (`hedera-testnet`, 296), for the readers that parse it. */
export function readerCopy(): { path: string; deployments: Deployments } {
  const doc = JSON.parse(readFileSync(LOCAL_DEPLOYMENTS, "utf8")) as Record<string, unknown>;
  const copy = { ...doc, network: "hedera-testnet", chainId: 296 };
  const path = `${OUT_DIR}/reader-copy.hedera-local.json`;
  writeFileSync(path, `${JSON.stringify(copy, null, 2)}\n`);
  return { path, deployments: copy as unknown as Deployments };
}

/** Runs one flow; an unexpected throw is recorded as a failed step and the next flow still runs. */
async function guarded(flow: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    record({ flow, step: "unexpected error (the flow stopped here)", ok: false, detail: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 600) : String(error) });
  }
}

export async function runFlows(only: string[] = []): Promise<void> {
  const want = (name: string) => only.length === 0 || only.includes(name);
  const standIns = JSON.parse(readFileSync(`${OUT_DIR}/stand-ins.json`, "utf8")) as LocalStandIns;
  await applyLocalProfile(standIns);
  pointX402SdkAtLocalNode();
  const accounts = await localAccounts(REHEARSAL_ENV.MIRROR_NODE_URL);
  const reader = readerCopy();
  const facilitator = createLocalFacilitator(accounts.facilitator);
  const { fleetHostFlow, fleetFlow } = await import("./fleet.ts");
  const { skillFlow, x402Flow } = await import("./skill.ts");
  const { indexerFlow } = await import("./indexer.ts");
  const machines: string[] = [];
  let skillName: string | null = null;
  let agentName: string | null = null;
  const closers: Array<() => void> = [];
  try {
    if (want("skill") || want("x402")) await guarded("skill", async () => {
      const ctx = { accounts, deployments: reader.deployments as never, facilitator };
      const m = await skillFlow(ctx, 18_101);
      if (m) {
        closers.push(m.close);
        machines.push(m.machine.keys.address);
        skillName = m.role.slice("skill:".length);
        if (want("x402")) await x402Flow(ctx, m);
      }
    });
    if (want("fleet")) await guarded("fleet", async () => {
      const ctx = { accounts, deployments: reader.deployments, standIns, facilitators: [facilitator as never] };
      const host = await fleetHostFlow(ctx, 18_102);
      if (host) {
        closers.push(host.close);
        machines.push(host.machine.keys.address);
        await fleetFlow(ctx, host);
        const last = `${OUT_DIR}/last-agent.json`;
        agentName = existsSync(last) ? ((JSON.parse(readFileSync(last, "utf8")) as { id?: string }).id ?? null) : null;
      }
    });
    if (want("indexer")) await guarded("indexer", () => indexerFlow({ readerCopy: reader.path, accounts, manifestDir: `${OUT_DIR}/skill`, expect: { machines, skill: skillName, agent: agentName } }));
  } finally {
    // a refused URL is a finding: product code tried to leave the machine
    record({ flow: "guard", step: "remote URLs the product code tried (refused by the fetch guard)", ok: refusedUrls.length === 0, readback: refusedUrls.length ? [...new Set(refusedUrls)].join(", ") : "none" });
    for (const close of closers) {
      try {
        close();
      } catch {
        // best effort
      }
    }
  }
}
