#!/usr/bin/env node
/**
 * Writes the three discovery files at deploy time (README):
 *
 *   node services/well-known/src/cli.ts --out web/dist/.well-known --domain <host> \
 *     --api https://<host> --agent-id 212 --mcp-url https://<host>/docs/mcp \
 *     --machine video-cut=https://<machine> --machine trapped-demo=https://<machine> \
 *     [--data-seller-url https://<machine>]   (default: read from the API's /api/machines)
 *
 * Every option also reads an environment variable (WELL_KNOWN_*). With any input missing, it
 * writes nothing, says what is missing, and exits 1.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { DeploymentsSchema } from "@am/sdk";
import { collectDataSellerUrl, collectSkills } from "./collect.ts";
import { buildWellKnown } from "./generate.ts";
import { writeWellKnown } from "./write.ts";

const env = process.env;
const list = (value: string | undefined) => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const { values } = parseArgs({
  strict: true,
  options: {
    out: { type: "string" },
    domain: { type: "string" },
    api: { type: "string" },
    deployments: { type: "string" },
    "agent-id": { type: "string", multiple: true },
    "mcp-url": { type: "string" },
    machine: { type: "string", multiple: true },
    "gateway-url": { type: "string" },
    "data-seller-url": { type: "string" },
    "no-chain-check": { type: "boolean", default: false },
  },
});

const out = values.out ?? env.WELL_KNOWN_OUT_DIR;
if (!out) {
  process.stderr.write("well-known: --out <dir> is needed (the folder the site serves as /.well-known/)\n");
  process.exit(2);
}
const domain = values.domain ?? env.WELL_KNOWN_DOMAIN ?? null;
const deploymentsPath = values.deployments ?? env.WELL_KNOWN_DEPLOYMENTS_FILE ?? "deployments/hedera-testnet.json";
const deployments = await readFile(deploymentsPath, "utf8")
  .then((t) => DeploymentsSchema.parse(JSON.parse(t)))
  .catch(() => null);
const api = values.api ?? env.WELL_KNOWN_API_URL ?? (domain ? `https://${domain}` : null);
const collected = api ? await collectSkills({ apiBaseUrl: api, deployments, backupRelayUrl: env.HEDERA_JSON_RPC_BACKUP_URL ?? null, chainCheck: !values["no-chain-check"] }) : { skills: null, problems: ["the API URL"] };
// The data seller: given, or read from our API (the URL its machine-proof message published).
const givenSeller = values["data-seller-url"] ?? env.WELL_KNOWN_DATA_SELLER_URL ?? null;
const seller = givenSeller ? { url: givenSeller, problems: [] } : api ? await collectDataSellerUrl({ apiBaseUrl: api }) : { url: null, problems: [] };
const machineUrls: Record<string, string> = {};
for (const entry of [...(values.machine ?? []), ...list(env.WELL_KNOWN_MACHINES)]) {
  const at = entry.indexOf("=");
  if (at > 0) machineUrls[entry.slice(0, at)] = entry.slice(at + 1);
}

const result = buildWellKnown({
  domain,
  deployments,
  skills: collected.skills,
  machineUrls,
  agentIds: [...(values["agent-id"] ?? []), ...list(env.WELL_KNOWN_AGENT_IDS)],
  mcpUrl: values["mcp-url"] ?? env.WELL_KNOWN_MCP_URL ?? null,
  gatewayUrl: values["gateway-url"] ?? env.WELL_KNOWN_GATEWAY_URL ?? null,
  dataSellerUrl: seller.url,
});
for (const problem of [...collected.problems, ...seller.problems]) process.stderr.write(`well-known: note: ${problem}\n`);
if (!result.ok) {
  process.stderr.write(`well-known: nothing written; missing:\n${result.missing.map((m) => `  - ${m}`).join("\n")}\n`);
  process.exit(1);
}
const written = await writeWellKnown(out, result.files);
process.stdout.write(`well-known: wrote ${written.join(", ")} in ${out}\n`);
