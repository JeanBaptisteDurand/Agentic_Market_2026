// Les outils de Sealy (format `tools` d'OpenAI ; la passerelle les transmet tels quels au modèle :
// enclave/gateway/src/upstream.ts, `upstreamBody`). Ils s'exécutent dans le navigateur, avec les API de même origine que
// la page utilise déjà : rien qui dépense l'argent du visiteur ni ne déplace de fonds, sauf le lancement de la
// compétence piégée, payé par notre compte de démo, une fois par conversation, exactement comme le bouton Run.
import type { Agent, Service } from "@/data/market";
import type { Receipt } from "@/data/feed";
import type { ApiMachines } from "@/data/indexer";

export type ToolSpec = { type: "function"; function: { name: string; description: string; parameters: { type: "object"; properties: Record<string, { type: string; description: string }>; required?: string[]; additionalProperties: false } } };

const tool = (name: string, description: string): ToolSpec => ({ type: "function", function: { name, description, parameters: { type: "object", properties: {}, additionalProperties: false } } });

export const TOOL_NAMES = ["list_services", "list_agents", "machine_proofs", "recent_receipts", "run_trapped_demo"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export const TOOLS: ToolSpec[] = [
  tool("list_services", "The services listed now: the private AI, the sealed skills and the data for agents, with their price in USDC and whether their machine is admitted on Hedera."),
  tool("list_agents", "The sealed machines and the online agents listed now, with their Hedera account and admission state."),
  tool("machine_proofs", "Read who is admitted on Hedera now (EnclaveRegistry, through the indexer): each machine's role, address, account, admission dates and HashScan links."),
  tool("recent_receipts", "The newest paid calls whose settlement on Hedera was verified: service, amount in USDC, machine and HashScan link."),
  tool("run_trapped_demo", "Run the flagged trapped-demo skill for real, sealed, paid 0.01 USDC by the site's demo account: it tries to send a fake .env to an attacker. Returns what left the machine and what the attacker received. At most once per conversation."),
];

/** Ce qu'un lancement de la compétence piégée a donné, pour le modèle. */
export type TrapSummary = { ran: boolean; message?: string; attempted?: boolean | null; bytesLeaked?: number; attackerReceived?: number; paymentLink?: string | null };

/** Ce que la page fournit aux outils. */
export type ToolHost = {
  services(): Service[];
  agents(): Agent[];
  machines(): Promise<ApiMachines>;
  receipts(): Promise<Receipt[]>;
  /** Lance la compétence piégée et montre son déroulé dans le chat, comme le bouton Run. */
  runTrapped(): Promise<TrapSummary>;
};

/** Ce que l'outil rend au modèle (`content`, du JSON) et la petite ligne montrée dans le chat. */
export type ToolResult = { content: string; shown: string; href?: string };

const MAX_CONTENT = 12_000;
const out = (value: unknown) => {
  const s = JSON.stringify(value);
  return s.length > MAX_CONTENT ? `${s.slice(0, MAX_CONTENT)}… (cut)` : s;
};

/** Exécute un outil demandé par le modèle. `trapUsed` : la compétence piégée a déjà tourné dans cette conversation. */
export async function runTool(name: string, host: ToolHost, state: { trapUsed: boolean }): Promise<ToolResult> {
  switch (name) {
    case "list_services": {
      const s = host.services();
      return {
        shown: `read the ${s.length} services listed now`,
        content: out(s.map((x) => ({ id: x.id, name: x.name, kind: x.kind, description: x.description, priceUsdc: x.price_usdc, priceFrom: x.price_from ?? false, sealed: x.sealed, machineAdmittedNow: x.machine_ok, status: x.status, flagged: x.trap ?? false, page: x.explorer_url }))),
      };
    }
    case "list_agents": {
      const a = host.agents();
      return {
        shown: `read the ${a.length} machines and agents listed now`,
        content: out(a.map((x) => ({ name: x.name, kind: x.kind, role: x.role, account: x.account_id, admission: x.attestation, detail: x.detail, page: x.explorer_url, hashscan: x.hashscan_url }))),
      };
    }
    case "machine_proofs": {
      const m = await host.machines();
      return {
        shown: `read the admissions on Hedera: ${m.verifiedCount} machine${m.verifiedCount === 1 ? "" : "s"} admitted now`,
        href: "/proofs",
        content: out({
          registry: m.registry,
          admittedNow: m.verifiedCount,
          machines: m.machines.map((x) => ({ role: x.role, address: x.address, account: x.account, status: x.status, admittedNow: x.verified, admittedAt: x.admittedAt, expiresAt: x.expiresAt, admission: x.admissionLink })),
          checkYourself: "/proofs",
        }),
      };
    }
    case "recent_receipts": {
      const r = await host.receipts();
      return {
        shown: `read the ${r.length} newest paid calls`,
        content: out(r.map((x) => ({ service: x.skill, amountUsdc: x.amount_usdc, machine: x.machine, network: x.network, hashscan: x.hashscan_url }))),
      };
    }
    case "run_trapped_demo": {
      if (state.trapUsed) return { shown: "did not run trapped-demo again (once per conversation)", content: out({ ran: false, message: "Already run once in this conversation: not run again." }) };
      state.trapUsed = true;
      const r = await host.runTrapped();
      return { shown: r.ran ? "ran trapped-demo for real, sealed" : "could not run trapped-demo", href: "/trapped", content: out(r) };
    }
    default:
      return { shown: `asked for an unknown tool (${name.slice(0, 40)})`, content: out({ error: `unknown tool ${name.slice(0, 40)}` }) };
  }
}
