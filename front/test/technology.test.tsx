// La page Technologie (src/components/tech/TechBody.tsx, src/data/tech.ts) : rendue côté serveur, avec et sans
// lecture de l'indexeur. Les identifiants viennent de l'indexeur (jamais écrits en dur), les liens du site sont
// relatifs (le domaine change), chaque morceau a sa preuve, et les limites sont dites.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LIMITS_URL, TechBody } from "@/components/tech/TechBody";
import { countPaid, countSkills, machinesOf, parseDeployment, readTech } from "@/data/tech";
import { pageOf } from "@/lib/route";
import { REPO_URL } from "@/lib/brand";
import { health, ledger, machines, skills } from "./fixtures";

const FRONT = join(import.meta.dirname, "..");
const fake = (routes: Record<string, unknown>) => async (url: string) => {
  const body = routes[url.split("?")[0]!];
  return body === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
};

describe("the front's routes", () => {
  it("shows the Technology page at /technology, with or without a final /", () => {
    expect(pageOf("/technology")).toBe("technology");
    expect(pageOf("/technology/")).toBe("technology");
    expect(pageOf("/Technology")).toBe("technology");
    expect(pageOf("/market")).toBe("chat");
    expect(pageOf("/chat")).toBe("chat");
    expect(pageOf("/")).toBe("landing");
    expect(pageOf("/technology/x")).toBe("landing");
  });
});

describe("the Technology page's live reading", () => {
  it("reads the machines, the skills, the settled paid calls and the deployment from the indexer", async () => {
    const live = await readTech({ fetch: fake({ "/api/machines": machines, "/api/skills": skills, "/api/ledger": ledger, "/api/health": health }) });
    expect(live.machines).toMatchObject({ verified: 5, routeC: 6, routeA: 0, registry: { label: "EnclaveRegistry", id: "0.0.11735601" } });
    expect(live.skills).toMatchObject({ verified: 1, flagged: 1 });
    expect(live.paid?.settled).toBeGreaterThan(0);
    expect(live.deployment?.contracts).toEqual([{ label: "EnclaveRegistry", id: "0.0.11735601", href: "https://hashscan.io/testnet/contract/0.0.11735601" }]);
    expect(live.deployment?.topics.map((t) => t.label)).toEqual(["machines", "skills", "verify"]);
  });

  it("leaves a part empty when its read fails, never a made-up figure", async () => {
    const live = await readTech({ fetch: fake({ "/api/machines": machines }) });
    expect(live.machines?.verified).toBe(5);
    expect(live.skills).toBeNull();
    expect(live.paid).toBeNull();
    expect(live.deployment).toBeNull();
  });

  it("counts only revenue whose settlement is verified, and says when the list is cut", () => {
    const base = { updatedAt: "2026-12-05T12:00:00.000Z", agents: [] };
    const line = (settlement: string | null) => ({ ledgerTopic: "0.0.1", kind: "revenue", amount: "0.02", asset: "USDC", counterparty: null, txId: "0.0.1-1-1", link: "https://hashscan.io/testnet/transaction/0.0.1-1-1", at: "2026-12-05T11:00:00.000Z", settlement: settlement === null ? null : { status: settlement } });
    expect(countPaid({ ...base, lines: [line("verified"), line("pending"), line("refused"), line(null)] }, 500)).toMatchObject({ settled: 2, more: false });
    expect(countPaid({ ...base, lines: [line("verified"), line("verified")] }, 2).more).toBe(true);
    expect(countSkills(skills).total).toBe(skills.skills.length);
    expect(machinesOf(machines).verified).toBe(machines.verifiedCount);
  });

  it("refuses a deployment id that is not 0.0.x", () => {
    const d = parseDeployment({ deployment: { contracts: { EnclaveRegistry: { contractId: "0.0.5" }, Bad: { contractId: "javascript:alert(1)" }, NoId: { contractId: null } }, topics: { machines: "0.0.6", skills: "x", verify: null } } });
    expect(d?.contracts.map((c) => c.id)).toEqual(["0.0.5"]);
    expect(d?.topics.map((t) => t.id)).toEqual(["0.0.6"]);
  });
});

describe("the Technology page", () => {
  const render = (live: Parameters<typeof TechBody>[0]["live"], failed = false) => renderToStaticMarkup(createElement(TechBody, { live, failed }));

  it("covers each piece with its proof page", () => {
    const html = render(null);
    for (const h of ["Verified machines", "Paid in USDC, with a receipt", "Sealed skills", "Online agents under your rules", "Private AI for your coding agent", "Identity and discovery", "Open market and tokenomics", "What we do not claim"]) expect(html).toContain(h);
    for (const href of ["/proofs", "/skills", "/trapped", "/agents", "/templates", "/inference", "/data-seller", "/.well-known/ucp"]) expect(html).toContain(`href="${href}"`);
    for (const fact of ["dstack 0.6.6", "route C", "8 days", "Blocky402", "85/10/5", "HIP-336", "Chainlink and Supra", "SaucerSwap V1 and V2", "HPKE", "pinned TLS", "ERC-8004", "tdx-dcap-verifier", "Bazaar"]) expect(html, fact).toContain(fact);
    expect(html).toContain(`href="${LIMITS_URL}"`);
    expect(LIMITS_URL).toBe(`${REPO_URL}/blob/main/docs/limits.md`);
  });

  it("says when the indexer cannot be read, and shows no figure it did not read", () => {
    const html = render(null, true);
    expect(html).toContain("cannot be reached");
    expect(html).not.toMatch(/tk-num[^>]*>\d/);
  });

  it("shows the figures and the HashScan links the indexer gave, and labels example data", async () => {
    const live = await readTech({ fetch: fake({ "/api/machines": machines, "/api/skills": skills, "/api/ledger": ledger, "/api/health": health }) });
    const html = render(live);
    expect(html).toContain("https://hashscan.io/testnet/contract/0.0.11735601");
    expect(html).toContain("https://hashscan.io/testnet/topic/0.0.11735627");
    expect(html).toContain("Live reading");
    const demo = render(await readTech({ demo: true }));
    expect(demo).toContain("Example data, not read from Hedera");
  });

  it("never writes a host of the site, nor a Hedera id, in its sources", () => {
    for (const f of ["src/components/tech/TechBody.tsx", "src/components/tech/Tokenomics.tsx", "src/pages/Technology.tsx", "src/data/tech.ts", "src/components/Tour.ts"]) {
      const src = readFileSync(join(FRONT, f), "utf8");
      expect(src, f).not.toMatch(/sealy-ia-harness|sslip\.io|localhost/);
      expect(src, f).not.toMatch(/0\.0\.\d{3,}/);
    }
  });
});
