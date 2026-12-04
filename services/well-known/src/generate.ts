/**
 * The discovery files (spec S4 § 3, S5 § 2; P1), built from published data only:
 *
 * - `agent-skills/index.json`: an Agent Skills discovery index (draft v0.2.0), one entry per
 *   published skill (`verified` or `flagged` in `SkillRegistry`), whose `digest` is the SHA-256 of
 *   the exact `SKILL.md` the CLI generates for it (`generateSkillMd`, imported, never copied):
 *   the file `skill_add` installs. The file itself is written next to it
 *   (`agent-skills/<id>/SKILL.md`). Each entry also carries the on-chain fingerprints
 *   (`manifestHash`, `packageHash`) under our own key, so an agent can compare with Hedera;
 * - `ucp`: **a UCP discovery profile** (version `2026-08-25`): one service for the store, one
 *   payment handler `org.x402.exact` on `hedera:testnet` with the asset `0.0.429274` and our paid
 *   routes, links to the MCP, the agent-skills index and the ERC-8004 registration. It is not a
 *   UCP checkout: payment is x402;
 * - `agent-registration.json`: the ERC-8004 registration file for the domain (the sdk's schema),
 *   naming our ERC-8004 identities on Hedera testnet.
 *
 * With any input missing, nothing is built: the list of what is missing is returned.
 */
import { createHash } from "node:crypto";
import {
  BRAND,
  ERC8004_REGISTRATION_TYPE,
  Erc8004RegistrationSchema,
  HEDERA_TESTNET_EXTERNAL,
  SkillManifestSchema,
  formatUsdc,
  hashscanContractUrl,
  parseUsdc,
  publicMachineUrl,
  testnetRegistration,
  type Deployments,
} from "@am/sdk";
import { manifestHashOf, packageHashOf, skillMdFor } from "@am/verifier";

export const AGENT_SKILLS_SCHEMA = "https://schemas.agentskills.io/discovery/0.2.0/schema.json";
export const UCP_VERSION = "2026-08-25";
export const X402_HANDLER = "org.x402.exact";
export const X402_NETWORK = "hedera:testnet";

export type PublishedSkill = {
  /** The exact manifest bytes registered on chain (I5). */
  manifestBytes: Uint8Array;
  /** The status in `SkillRegistry`: only `verified` and `flagged` are listed. */
  status: "verified" | "flagged";
};

export type WellKnownInput = {
  /** Our site's host name (`example.org`), served over https. */
  domain: string | null;
  deployments: Deployments | null;
  /** The published skills; null when they could not be read. */
  skills: PublishedSkill[] | null;
  /** Each skill's machine (`<url>/sealed/v1` is its paid route). */
  machineUrls: Readonly<Record<string, string>>;
  /** Our ERC-8004 identities on Hedera testnet (machines, agents) named by this domain. */
  agentIds: readonly string[];
  /** Where an agent gets our MCP server (an https page). */
  mcpUrl: string | null;
  /** The private inference gateway (its paid route `POST /v1/credits`), optional. */
  gatewayUrl?: string | null;
  /**
   * The data seller's public URL (its paid route `GET /v1/snapshot`), optional: given at deploy
   * time, or read from our API (`/api/machines`, the URL its machine-proof message published).
   * Only a public https URL (sdk `publicMachineUrl`); it is listed, never fetched.
   */
  dataSellerUrl?: string | null;
};

/** The data seller's paid route (spec S6 § 2 ter): `GET <url>/v1/snapshot`, x402. */
export const DATA_SELLER_ROUTE = "/v1/snapshot";

export type WellKnownFiles = Record<string, string>;

export type BuildResult = { ok: true; files: WellKnownFiles } | { ok: false; missing: string[] };

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function httpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href.replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function descriptionOf(skillMd: string): string {
  const line = skillMd.split("\n").find((l) => l.startsWith("description: "));
  return line ? (JSON.parse(line.slice("description: ".length)) as string) : "";
}

function registryLink(contractId: string, address: string): Array<{ rel: string; href: string }> {
  try {
    return [{ rel: "skill-registry", href: hashscanContractUrl(contractId || address) }];
  } catch {
    return [];
  }
}

export function buildWellKnown(input: WellKnownInput): BuildResult {
  const missing: string[] = [];
  const domain = input.domain?.trim().toLowerCase() ?? "";
  if (!HOST.test(domain) || domain.endsWith(".invalid")) missing.push("the domain (a public host name, served over https)");
  const registry = input.deployments?.contracts.SkillRegistry;
  if (!input.deployments) missing.push("the deployments file (deployments/hedera-testnet.json)");
  else if (!registry) missing.push("SkillRegistry in the deployments file");
  if (input.skills === null) missing.push("the published skills (the API's /api/skills and their manifests)");
  else if (input.skills.length === 0) missing.push("at least one verified or flagged skill");
  if (input.agentIds.length === 0) missing.push("our ERC-8004 agent ids on Hedera testnet");
  if (input.agentIds.some((id) => !/^(0|[1-9]\d{0,77})$/.test(id))) missing.push("valid ERC-8004 agent ids (integers)");
  const mcpUrl = httpsUrl(input.mcpUrl);
  if (mcpUrl === null) missing.push("the MCP's https URL");
  const gatewayUrl = input.gatewayUrl ? httpsUrl(input.gatewayUrl) : null;
  if (input.gatewayUrl && gatewayUrl === null) missing.push("an https gateway URL");
  const dataSellerUrl = input.dataSellerUrl ? publicMachineUrl(input.dataSellerUrl.replace(/\/+$/, "")) : null;
  if (input.dataSellerUrl && dataSellerUrl === null) missing.push("a public https data seller URL (a host name, no user, query or fragment)");

  const entries: Array<{ id: string; version: string; summary: string; price: string; skillMd: string; manifestHash: string; packageHash: string; status: string; route: string }> = [];
  for (const skill of input.skills ?? []) {
    let manifest;
    try {
      manifest = SkillManifestSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(skill.manifestBytes)));
    } catch {
      missing.push("a valid manifest for every published skill");
      continue;
    }
    const route = httpsUrl(input.machineUrls[manifest.name]);
    if (route === null) {
      missing.push(`the https machine URL of ${manifest.name}`);
      continue;
    }
    entries.push({
      id: manifest.name,
      version: manifest.version,
      summary: manifest.summary,
      price: formatUsdc(parseUsdc(manifest.price), { minFractionDigits: 2 }),
      skillMd: skillMdFor(skill.manifestBytes, skill.status),
      manifestHash: manifestHashOf(skill.manifestBytes),
      packageHash: packageHashOf(skill.manifestBytes),
      status: skill.status,
      route: `${route}/sealed/v1`,
    });
  }
  if (new Set(entries.map((e) => e.id)).size !== entries.length) missing.push("one published version per skill");
  if (missing.length > 0 || !registry || !input.deployments) return { ok: false, missing: [...new Set(missing)] };

  const site = `https://${domain}`;
  const indexUrl = `${site}/.well-known/agent-skills/index.json`;
  const ucpUrl = `${site}/.well-known/ucp`;
  const registrationUrl = `${site}/.well-known/agent-registration.json`;
  const registryRef = `eip155:296:${registry.address.toLowerCase()}`;
  const usdc = input.deployments.external.usdc ?? HEDERA_TESTNET_EXTERNAL.usdc;
  const files: WellKnownFiles = {};
  const ext = `${BRAND.name}`;

  files["agent-skills/index.json"] = json({
    $schema: AGENT_SKILLS_SCHEMA,
    skills: entries.map((e) => ({
      name: e.id,
      type: "skill-md",
      description: descriptionOf(e.skillMd),
      url: `/.well-known/agent-skills/${e.id}/SKILL.md`,
      digest: `sha256:${sha256(e.skillMd)}`,
      [ext]: {
        version: e.version,
        status: e.status,
        price: { amount: e.price, asset: usdc.tokenId, network: X402_NETWORK },
        skillRegistry: registryRef,
        manifestHash: e.manifestHash,
        packageHash: e.packageHash,
        note: "packageHash is the hash on Hedera (the manifest and the SKILL.md generated for status verified); digest is this file, as installed",
      },
    })),
  });
  for (const e of entries) files[`agent-skills/${e.id}/SKILL.md`] = e.skillMd;

  const reverse = domain.split(".").reverse().join(".");
  const routes = [
    ...entries.map((e) => ({ resource: `skill:${e.id}`, method: "POST", url: e.route, price: e.price, payTo: `the machine key admitted for skill:${e.id} in EnclaveRegistry (checked before paying)` })),
    ...(gatewayUrl ? [{ resource: "inference", method: "POST", url: `${gatewayUrl}/v1/credits`, price: "per model, see /v1/models", payTo: "the machine key admitted for inference in EnclaveRegistry (checked before paying)" }] : []),
    ...(dataSellerUrl
      ? [
          {
            resource: "data-seller",
            method: "GET",
            url: `${dataSellerUrl}${DATA_SELLER_ROUTE}`,
            price: "asked in its 402 answer (0.02 USDC at its start; it adapts to its balance)",
            payTo: "the machine key admitted for data-seller in EnclaveRegistry (checked before paying)",
          },
        ]
      : []),
  ];
  files["ucp"] = json({
    ucp: {
      version: UCP_VERSION,
      services: {
        [`${reverse}.skills`]: [
          {
            version: UCP_VERSION,
            transport: "rest",
            endpoint: `${site}/api`,
            description: `${BRAND.displayName}: sealed agent skills on Hedera testnet. A discovery profile: each route is paid with x402 on Hedera testnet.`,
          },
        ],
      },
      capabilities: {},
      payment_handlers: {
        [X402_HANDLER]: [
          {
            id: "x402-hedera-testnet",
            version: UCP_VERSION,
            config: {
              networks: [X402_NETWORK],
              assets: [{ id: usdc.tokenId, address: usdc.address.toLowerCase(), symbol: "USDC", decimals: usdc.decimals }],
              routes,
            },
          },
        ],
      },
    },
    links: [
      { rel: "mcp", href: mcpUrl },
      { rel: "agent-skills", href: indexUrl },
      { rel: "erc8004-registration", href: registrationUrl },
      ...registryLink(registry.contractId, registry.address),
    ],
  });

  const registration = Erc8004RegistrationSchema.parse({
    type: ERC8004_REGISTRATION_TYPE,
    name: BRAND.displayName,
    description: `${BRAND.displayName}: sealed agent skills and online agents on Hedera testnet, run in machines whose code Hedera verified. Testnet only.`,
    image: `${site}/favicon.svg`,
    services: [
      { name: "web", endpoint: site },
      { name: "MCP", endpoint: mcpUrl as string },
      { name: "agent-skills", endpoint: indexUrl },
      { name: "UCP", endpoint: ucpUrl, version: UCP_VERSION },
      // The data seller is a machine with its own ERC-8004 identity and agentWallet (I16): its route
      // is listed in UCP only, never as a service of this domain's identities.
    ],
    x402Support: true,
    active: true,
    registrations: input.agentIds.map((id) => testnetRegistration(BigInt(id))),
    supportedTrust: ["tee-attestation", "reputation"],
  });
  files["agent-registration.json"] = json(registration);
  return { ok: true, files };
}
