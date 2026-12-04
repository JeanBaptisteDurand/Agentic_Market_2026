/**
 * Phase 2 of the rehearsal: the product's real code against the local network (after `setup`).
 * The local network profile is applied first (profile.ts), then every product module is imported.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Deployments } from "@am/sdk";
import { localAccounts } from "./accounts.ts";
import { LOCAL_DEPLOYMENTS, OUT_DIR, REHEARSAL_ENV } from "./env.ts";
import { createLocalFacilitator, pointX402SdkAtLocalNode } from "./facilitator.ts";
import { applyLocalProfile, refusedUrls } from "./profile.ts";
import { record, step } from "./results.ts";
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

/** The flows of the second rehearsal that need the gateway running. */
const NEEDS_GATEWAY = ["gateway", "bridge", "fleet-ai", "data-seller", "video-cut", "clients"];

/**
 * Flows run only when named (`run.ts flows clients`): they download the real clients (OpenCode from npm
 * and from its GitHub release) and run the coding assistant's binary of this machine.
 */
const ONLY_WHEN_NAMED = new Set(["clients"]);

export async function runFlows(only: string[] = []): Promise<void> {
  const want = (name: string) => (only.length === 0 ? !ONLY_WHEN_NAMED.has(name) : only.includes(name));
  const standIns = JSON.parse(readFileSync(`${OUT_DIR}/stand-ins.json`, "utf8")) as LocalStandIns;
  await applyLocalProfile(standIns);
  pointX402SdkAtLocalNode();
  const accounts = await localAccounts(REHEARSAL_ENV.MIRROR_NODE_URL);
  const reader = readerCopy();
  // the agents launched by an earlier invocation (or another network) must never stand for this one's
  // (B13 compares with the agent the fleet flow launched now; the payers' audit reads the AI agent)
  for (const f of ["last-agent.json", "last-ai-agent.json"]) rmSync(`${OUT_DIR}/${f}`, { force: true });
  const facilitator = createLocalFacilitator(accounts.facilitator);
  const { fleetHostFlow, fleetFlow, fleetAiFlow } = await import("./fleet.ts");
  const { skillFlow, x402Flow } = await import("./skill.ts");
  const { indexerFlow, startIndexerHttp } = await import("./indexer.ts");
  const { gatewayFlow, bridgeFlow } = await import("./gateway.ts");
  const { dataSellerFlow } = await import("./dataSeller.ts");
  const { videoCutFlow, trappedFlow, removeRehearsalContainers, buildWorkerImages } = await import("./skillMachine.ts");
  const { localChainReads } = await import("./machines.ts");
  const machines: string[] = [];
  let skillName: string | null = null;
  let agentName: string | null = null;
  let dataSellerSold = false;
  const skillsRun: string[] = [];
  /** The payers whose HBAR the costs step reads (label, account, EVM address). */
  const payers: Array<[string, () => string | null, string | null]> = [];
  const closers: Array<() => void> = [];
  const contracts = reader.deployments.contracts;
  try {
    let gateway: Awaited<ReturnType<typeof gatewayFlow>> = null;
    if (NEEDS_GATEWAY.some(want)) await guarded("gateway", async () => {
      gateway = await gatewayFlow({ accounts, deployments: reader.deployments as never, facilitator }, { machine: 18_103, provider: 18_110 });
      if (gateway) {
        closers.push(gateway.close);
        machines.push(gateway.machine.keys.address);
        const g = gateway;
        payers.push(["gateway machine", () => g.machine.state.account, g.machine.keys.address]);
      }
    });
    const gw = gateway as Awaited<ReturnType<typeof gatewayFlow>>;
    const gatewayUp = gw !== null && gw.machine.state.erc8004AgentId !== null;
    if (want("bridge") && gatewayUp) await guarded("bridge", () => bridgeFlow({ accounts, deployments: reader.deployments as never, facilitator }, gw!, reader.path));
    if (want("clients") && gatewayUp) {
      const { clientsFlow } = await import("./clients.ts");
      await guarded("clients", () => clientsFlow({ accounts, deployments: reader.deployments as never, facilitator }, gw!, reader.path));
    }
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
    if (want("fleet") || want("fleet-ai")) await guarded("fleet", async () => {
      // the MCP's fleet_plan reads the owner's agent names from the indexer (B13): one on the local mirror node
      const fleetApi = await startIndexerHttp({ readerCopy: reader.path, accounts, manifestDirs: [`${OUT_DIR}/skill`], port: 18_121 });
      closers.push(fleetApi.close);
      const ctx = { accounts, deployments: reader.deployments, standIns, facilitators: [facilitator as never], apiBaseUrl: fleetApi.url };
      const chain = gatewayUp ? await localChainReads({ enclaveRegistry: contracts["EnclaveRegistry"]!.address, skillRegistry: contracts["SkillRegistry"]?.address ?? null, receiptVotes: contracts["ReceiptVotes"]?.address ?? null }) : null;
      const host = await fleetHostFlow(ctx, 18_102, gatewayUp && chain ? { url: gw!.url, chain } : null);
      if (host) {
        closers.push(host.close);
        machines.push(host.machine.keys.address);
        payers.push(["fleet host machine", () => host.machine.state.account, host.machine.keys.address]);
        if (want("fleet")) {
          await fleetFlow(ctx, host);
          const last = `${OUT_DIR}/last-agent.json`;
          agentName = existsSync(last) ? ((JSON.parse(readFileSync(last, "utf8")) as { id?: string }).id ?? null) : null;
        }
        if (want("fleet-ai") && gatewayUp) {
          await guarded("fleet-ai", () => fleetAiFlow(ctx, host, { account: gw!.machine.state.account, address: gw!.machine.keys.address }, agentName));
          const last = `${OUT_DIR}/last-ai-agent.json`;
          if (existsSync(last)) {
            const a = JSON.parse(readFileSync(last, "utf8")) as { account: string };
            payers.push(["Smart DCA+ agent with AI", () => a.account, null]);
          }
        }
      }
    });
    if (want("data-seller") && gatewayUp) await guarded("data-seller", async () => {
      const m = await dataSellerFlow({ accounts, deployments: reader.deployments as never, facilitator }, 18_104, gw!.url);
      if (m) {
        closers.push(m.close);
        machines.push(m.machine.keys.address);
        dataSellerSold = true;
        payers.push(["data seller machine", () => m.machine.state.account, m.machine.keys.address]);
      }
    });
    const manifestDirs = [`${OUT_DIR}/manifests`];
    if ((want("video-cut") && gatewayUp) || want("trapped")) {
      const api = await startIndexerHttp({ readerCopy: reader.path, accounts, manifestDirs: [`${OUT_DIR}/skill`, ...manifestDirs], port: 18_120 });
      closers.push(api.close);
      const ctx = { accounts, deployments: reader.deployments as never, facilitator, readerCopy: reader.path };
      await step("skill-images", "the worker images built from the repository's Dockerfiles (video-cut base + supervisor wrapper, trapped-demo), labelled am.rehearsal=rehearsal2", async () => {
        const ids = buildWorkerImages();
        return { value: ids, readback: `video-cut ${ids.videoCut.slice(0, 19)}…, trapped-demo ${ids.trapped.slice(0, 19)}…` };
      });
      if (want("video-cut") && gatewayUp) await guarded("video-cut", async () => {
        const m = await videoCutFlow(ctx, 18_105, gw!.url, api, () => gw!.provider.completions.map((c) => c.kind));
        if (m) {
          closers.push(m.close);
          machines.push(m.machine.keys.address);
          skillsRun.push("video-cut");
          payers.push(["video-cut machine", () => m.machine.state.account, m.machine.keys.address]);
        }
      });
      if (want("trapped")) await guarded("trapped", async () => {
        const m = await trappedFlow(ctx, 18_106, api);
        if (m) {
          closers.push(m.close);
          machines.push(m.machine.keys.address);
          skillsRun.push("trapped-demo");
          payers.push(["trapped-demo machine", () => m.machine.state.account, m.machine.keys.address]);
        }
      });
    }
    if (gw !== null) {
      const kinds = new Map<string, number>();
      for (const c of gw.provider.completions) kinds.set(c.kind, (kinds.get(c.kind) ?? 0) + 1);
      record({ flow: "gateway", step: "what the gateway forwarded to the provider stand-in over the whole run, by kind of prompt", ok: true, readback: `${[...kinds.entries()].map(([k, n]) => `${k} ×${n}`).join(", ")}; attestations read ${gw.provider.attestations}` });
    }
    if (want("indexer")) await guarded("indexer", () => indexerFlow({ readerCopy: reader.path, accounts, manifestDir: `${OUT_DIR}/skill`, manifestDirs, expect: { machines, skill: skillName, agent: agentName, dataSeller: dataSellerSold, skills: skillsRun } }));
    if (payers.length > 0) await guarded("costs", async () => {
      const { costOf } = await import("./costs.ts");
      payers.push(["client (init wallet)", () => accounts.client.accountId, accounts.client.evmAddress], ["facilitator (fee payer)", () => accounts.facilitator.accountId, null], ["machine operator", () => accounts.operator.accountId, accounts.operator.evmAddress], ["owner", () => accounts.owner.accountId, accounts.owner.evmAddress]);
      for (const [label, account, evm] of payers) {
        const id = account();
        if (id === null) continue;
        const c = await costOf(label, id, evm);
        record({ flow: "costs", step: `${label} (${id}): HBAR fees of the transactions it paid`, ok: true, readback: `${c.transactions} tx, ${c.hbar} HBAR (${c.byType}); EVM ${c.evmGas}; balance now ${c.balance} HBAR` });
      }
    });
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
    const removed = removeRehearsalContainers();
    record({ flow: "cleanup", step: "this rehearsal's containers removed (by label am.rehearsal=rehearsal2 only)", ok: true, readback: `${removed.length} removed` });
  }
}
