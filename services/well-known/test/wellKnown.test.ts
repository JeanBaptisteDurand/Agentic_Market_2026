import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DeploymentsSchema, Erc8004RegistrationSchema, HEDERA_TESTNET_EXTERNAL, type Deployments } from "@am/sdk";
import { encodeFunctionResult, keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import { generateSkillMd } from "../../../packages/cli/src/mcp/skillMd.ts";
import { SKILL_REGISTRY_READ_ABI } from "../../verifier/src/published.ts";
import { collectDataSellerUrl, collectSkills } from "../src/collect.ts";
import { AGENT_SKILLS_SCHEMA, buildWellKnown, type WellKnownInput } from "../src/generate.ts";
import { writeWellKnown } from "../src/write.ts";

const REPO = resolve(import.meta.dirname, "../../..");
const manifestOf = (id: string) => readFile(join(REPO, "skills", id, "manifest.json")).then((b) => new Uint8Array(b));

const REGISTRY = "0x00000000000000000000000000000000006b1a02";
const deployments: Deployments = DeploymentsSchema.parse({
  network: "hedera-testnet",
  chainId: 296,
  updatedAt: "2026-12-04T10:00:00Z",
  contracts: {
    EnclaveRegistry: { address: "0x00000000000000000000000000000000006b1a01", contractId: "0.0.7019009", deployTx: `0x${"11".repeat(32)}` },
    SkillRegistry: { address: REGISTRY, contractId: "0.0.7019010", deployTx: `0x${"22".repeat(32)}` },
  },
  external: HEDERA_TESTNET_EXTERNAL,
  topics: { verify: "0.0.7019003" },
});

async function input(overrides: Partial<WellKnownInput> = {}): Promise<WellKnownInput> {
  return {
    domain: "sealcell.example.org",
    deployments,
    skills: [
      { manifestBytes: await manifestOf("video-cut"), status: "verified" },
      { manifestBytes: await manifestOf("trapped-demo"), status: "flagged" },
    ],
    machineUrls: { "video-cut": "https://video-cut.machines.example.org", "trapped-demo": "https://trapped.machines.example.org" },
    agentIds: ["212", "213"],
    mcpUrl: "https://sealcell.example.org/docs/mcp",
    gatewayUrl: "https://gateway.machines.example.org",
    ...overrides,
  };
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("agent-skills/index.json", () => {
  it("publishes the SHA-256 of the exact SKILL.md the CLI installs (skill_add's generator, the chain's status)", async () => {
    const result = buildWellKnown(await input());
    if (!result.ok) throw new Error(result.missing.join("; "));
    const index = JSON.parse(result.files["agent-skills/index.json"] as string) as { $schema: string; skills: Array<Record<string, unknown>> };
    expect(index.$schema).toBe(AGENT_SKILLS_SCHEMA);
    for (const [id, status] of [["video-cut", "verified"], ["trapped-demo", "flagged"]] as const) {
      const bytes = await manifestOf(id);
      const installed = generateSkillMd(JSON.parse(new TextDecoder().decode(bytes)), { manifestHash: keccak256(bytes), status });
      const entry = index.skills.find((s) => s.name === id) as Record<string, unknown>;
      expect(entry).toMatchObject({ type: "skill-md", url: `/.well-known/agent-skills/${id}/SKILL.md`, digest: `sha256:${sha(installed)}` });
      expect(result.files[`agent-skills/${id}/SKILL.md`]).toBe(installed);
      expect(entry.sealcell).toMatchObject({ status, manifestHash: keccak256(bytes), skillRegistry: `eip155:296:${REGISTRY}` });
    }
    // The flagged skill's file says it is flagged; its digest differs from the verified form.
    expect(result.files["agent-skills/trapped-demo/SKILL.md"]).toContain("**flagged**");
  });
});

describe("ucp (a discovery profile, never a checkout)", () => {
  it("has version 2026-08-25, one store service, org.x402.exact on hedera:testnet with 0.0.429274, our routes and links", async () => {
    const result = buildWellKnown(await input());
    if (!result.ok) throw new Error("missing");
    const ucp = JSON.parse(result.files.ucp as string) as { ucp: Record<string, any>; links: Array<{ rel: string; href: string }> };
    expect(ucp.ucp.version).toBe("2026-08-25");
    expect(Object.keys(ucp.ucp.services)).toEqual(["org.example.sealcell.skills"]);
    const handler = ucp.ucp.payment_handlers["org.x402.exact"][0];
    expect(handler.config.networks).toEqual(["hedera:testnet"]);
    expect(handler.config.assets[0].id).toBe("0.0.429274");
    expect(handler.config.routes.map((r: { url: string }) => r.url)).toEqual([
      "https://video-cut.machines.example.org/sealed/v1",
      "https://trapped.machines.example.org/sealed/v1",
      "https://gateway.machines.example.org/v1/credits",
    ]);
    expect(ucp.links.map((l) => l.rel)).toEqual(["mcp", "agent-skills", "erc8004-registration", "skill-registry"]);
    expect(result.files.ucp).not.toMatch(/checkout/i);
  });
});

describe("agent-registration.json", () => {
  it("follows the sdk's ERC-8004 schema, with our identities on Hedera testnet", async () => {
    const result = buildWellKnown(await input());
    if (!result.ok) throw new Error("missing");
    const registration = Erc8004RegistrationSchema.parse(JSON.parse(result.files["agent-registration.json"] as string));
    expect(registration.registrations).toEqual([
      { agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "212" },
      { agentRegistry: "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e", agentId: "213" },
    ]);
    expect(registration.x402Support).toBe(true);
    expect(registration.supportedTrust).toEqual(["tee-attestation", "reputation"]);
  });
});

describe("with an input missing, nothing is written", () => {
  it("says what is missing", async () => {
    const result = buildWellKnown(await input({ domain: null, deployments: null, skills: null, agentIds: [], mcpUrl: "http://insecure.example.org" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.missing).toEqual([
      "the domain (a public host name, served over https)",
      "the deployments file (deployments/hedera-testnet.json)",
      "the published skills (the API's /api/skills and their manifests)",
      "our ERC-8004 agent ids on Hedera testnet",
      "the MCP's https URL",
    ]);
    const noMachine = buildWellKnown(await input({ machineUrls: { "video-cut": "https://v.example.org" } }));
    expect(noMachine.ok === false && noMachine.missing).toEqual(["the https machine URL of trapped-demo"]);
    const placeholder = buildWellKnown(await input({ domain: "sealcell.invalid" }));
    expect(placeholder.ok).toBe(false);
  });

  it("writes the files only inside the output folder", async () => {
    const out = await mkdtemp(join(tmpdir(), "well-known-test-"));
    const result = buildWellKnown(await input());
    if (!result.ok) throw new Error("missing");
    const written = await writeWellKnown(out, result.files);
    expect(written).toEqual(["agent-registration.json", "agent-skills/index.json", "agent-skills/trapped-demo/SKILL.md", "agent-skills/video-cut/SKILL.md", "ucp"]);
    expect((await readdir(out)).sort()).toEqual(["agent-registration.json", "agent-skills", "ucp"]);
    await expect(writeWellKnown(out, { "../escape.json": "{}" })).rejects.toThrow(/refused/);
  });
});

describe("collecting the published skills", () => {
  it("keeps only manifests whose keccak256 is on chain (I5), with the chain's status", async () => {
    const video = await manifestOf("video-cut");
    const trapped = await manifestOf("trapped-demo");
    const onChain: Record<string, { hash: string; status: number }> = {
      "video-cut": { hash: keccak256(video), status: 2 },
      "trapped-demo": { hash: `0x${"99".repeat(32)}`, status: 3 },
    };
    const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/api/skills")) {
        return Response.json({ skills: [{ id: "video-cut", version: "1.0.0", status: "verified" }, { id: "trapped-demo", version: "1.0.0", status: "flagged" }, { id: "x", version: "1.0.0", status: "rejected" }] });
      }
      if (url.includes("/api/skills/video-cut/manifest")) return new Response(video);
      if (url.includes("/api/skills/trapped-demo/manifest")) return new Response(trapped);
      // JSON-RPC: SkillRegistry.get(id, version)
      const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: Array<{ data: string }> };
      if (body.method === "eth_call") {
        const id = body.params[0]?.data.includes(Buffer.from("video-cut").toString("hex")) ? "video-cut" : "trapped-demo";
        const entry = onChain[id] as { hash: string; status: number };
        const result = encodeFunctionResult({
          abi: SKILL_REGISTRY_READ_ABI,
          functionName: "get",
          result: { creator: `0x${"00".repeat(20)}`, price: 1n, status: entry.status, creatorBps: 8500, operatorBps: 1000, platformBps: 500, publishedAt: 1n, updatedAt: 1n, manifestHash: entry.hash as `0x${string}`, packageHash: `0x${"00".repeat(32)}`, imageId: `0x${"00".repeat(32)}`, measuredImageId: `0x${"00".repeat(32)}`, measuredPackageHash: `0x${"00".repeat(32)}`, reportHash: `0x${"00".repeat(32)}` },
        });
        return Response.json({ jsonrpc: "2.0", id: body.id, result });
      }
      return new Response("no", { status: 404 });
    };
    const collected = await collectSkills({ apiBaseUrl: "https://api.example.org", deployments, fetch: fetchFn });
    expect(collected.skills?.map((s) => s.status)).toEqual(["verified"]);
    expect(collected.problems).toEqual(["the manifest served for trapped-demo is not the one registered on Hedera (I5): left out"]);
  });
});

describe("the data seller (its public URL, never fetched)", () => {
  const SELLER = "https://seller.machines.example.org";

  it("lists its paid route GET /v1/snapshot in the UCP profile only, never as a service of the domain's identities", async () => {
    const result = buildWellKnown(await input({ dataSellerUrl: `${SELLER}/` }));
    if (!result.ok) throw new Error(result.missing.join("; "));
    const ucp = JSON.parse(result.files.ucp as string) as { ucp: Record<string, any> };
    const routes = ucp.ucp.payment_handlers["org.x402.exact"][0].config.routes as Array<Record<string, string>>;
    expect(routes.at(-1)).toMatchObject({ resource: "data-seller", method: "GET", url: `${SELLER}/v1/snapshot` });
    expect(routes.at(-1)!.payTo).toMatch(/admitted for data-seller in EnclaveRegistry/);
    const registration = Erc8004RegistrationSchema.parse(JSON.parse(result.files["agent-registration.json"] as string));
    // Its own registration (its agentURI) names its x402 route under its own agentWallet (I16).
    expect(registration.services.map((one) => one.name)).not.toContain("x402");
    expect(result.files["agent-registration.json"]).not.toContain(SELLER);
  });

  it("without one, lists nothing about it; with a URL that is not public https, writes nothing", async () => {
    const without = buildWellKnown(await input());
    if (!without.ok) throw new Error("missing");
    expect(without.files.ucp).not.toContain("data-seller");
    for (const bad of ["http://seller.example.org", "https://user@seller.example.org", "https://seller.example.org/?key=1", "https://127.0.0.1"]) {
      const result = buildWellKnown(await input({ dataSellerUrl: bad }));
      expect(result.ok, bad).toBe(false);
      if (!result.ok) expect(result.missing).toEqual(["a public https data seller URL (a host name, no user, query or fragment)"]);
    }
  });

  it("reads it from our API's /api/machines: the first verified data seller with a public URL, nothing else fetched", async () => {
    const asked: string[] = [];
    const fetchFn = async (url: string): Promise<Response> => {
      asked.push(url);
      return Response.json({
        machines: [
          { role: "data-seller", verified: false, publicUrl: "https://old-seller.example.org" },
          { role: "inference", verified: true, publicUrl: "https://gateway.example.org" },
          { role: "data-seller", verified: true, publicUrl: "https://x@evil.example" },
          { role: "data-seller", verified: true, publicUrl: SELLER },
        ],
      });
    };
    expect(await collectDataSellerUrl({ apiBaseUrl: "https://api.example.org/", fetch: fetchFn })).toEqual({ url: SELLER, problems: [] });
    expect(asked).toEqual(["https://api.example.org/api/machines"]);
    const none = await collectDataSellerUrl({ apiBaseUrl: "https://api.example.org", fetch: async () => Response.json({ machines: [] }) });
    expect(none).toEqual({ url: null, problems: [] });
    const down = await collectDataSellerUrl({ apiBaseUrl: "https://api.example.org", fetch: async () => new Response("no", { status: 503 }) });
    expect(down).toEqual({ url: null, problems: ["the API answered HTTP 503 on /api/machines"] });
  });
});
