// Les trois arguments de l'accueil (src/sections/Args.tsx, src/sections/argsData.ts) et le septième morceau de la page
// Technologie (src/components/tech/Tokenomics.tsx) : rendus côté serveur, avec et sans lecture de l'indexeur. Chaque
// chapitre a son titre, la phrase de Sealy, son arrêt de défilement et son lien vers l'onglet des preuves ; les chiffres
// viennent de l'indexeur, jamais inventés ; une lecture qui échoue le dit ; les preuves datées sont les seules
// identifiants Hedera écrits à la main, dans un seul fichier.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ArgChapters, ago } from "@/sections/Args";
import { aiOf, fleetOf, marketOf, nothingRead, readArgs } from "@/sections/argsData";
import { EPOCH_1, EPOCH_1_VOTE, OUTSIDE_BUY, TOKENOMICS_URL, HEDERA_AGENTS } from "@/sections/recorded";
import { Tokenomics } from "@/components/tech/Tokenomics";
import { TechBody } from "@/components/tech/TechBody";
import { parseFleet, parseLedger, parseMachines, parseSkills } from "@/data/indexer";
import { REPO_URL, oneShotCommand } from "@/lib/brand";
import { NOW, fleet, health, ledger, machines, skills } from "./fixtures";

const FRONT = join(import.meta.dirname, "..");
const routes = { "/api/machines": machines, "/api/skills": skills, "/api/ledger": ledger, "/api/health": health, "/api/fleet": fleet };
const fake = (r: Record<string, unknown>, seen: string[] = []) => async (url: string) => {
  seen.push(url);
  const body = r[url.split("?")[0]!];
  return body === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
};
const render = (live: Parameters<typeof ArgChapters>[0]["live"], failed = false) => renderToStaticMarkup(createElement(ArgChapters, { live, failed, now: NOW }));

describe("the arguments' live reading", () => {
  it("reads the AI machine, the demo owner's agents, the data seller and the skills from the indexer", async () => {
    const seen: string[] = [];
    const live = await readArgs({ fetch: fake(routes, seen) });
    expect(live.ai).toMatchObject({ admitted: true, paidCalls: 1 });
    expect(live.ai?.admissionLink).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\//);
    expect(live.fleet).toMatchObject({ owner: "0.0.11735548", total: 2, running: 1, last: { agent: "dca-5", text: "Buy 0.23 USDC of HBAR on V2" } });
    expect(live.market?.skills).toEqual({ total: skills.skills.length, verified: 1 });
    expect(live.market?.seller?.price).toBe("0.025");
    // la flotte est lue pour le compte de démonstration que donne /api/health, jamais pour un compte écrit en dur
    expect(seen).toContain(`/api/fleet?owner=${encodeURIComponent(health.demoOwner)}`);
    expect(seen.every((u) => u.startsWith("/api/"))).toBe(true);
  });

  it("counts only settled sales, and the AI costs the data seller paid", () => {
    const l = parseLedger(ledger);
    const m = marketOf(parseSkills(skills), l);
    const sellerTopics = new Set(l.agents.filter((a) => a.role === "data-seller").map((a) => a.ledgerTopic));
    const settled = l.lines.filter((x) => x.kind === "revenue" && sellerTopics.has(x.ledgerTopic) && (x.settlement === null || x.settlement === "verified")).length;
    expect(m.seller?.sales).toBe(settled);
    expect(m.seller?.aiPaid).toBe(l.lines.filter((x) => x.kind === "usdc-cost" && sellerTopics.has(x.ledgerTopic)).length);
    // le pending et le refusé ne comptent pas
    expect(m.seller?.sales).toBeLessThan(l.lines.filter((x) => x.kind === "revenue" && sellerTopics.has(x.ledgerTopic)).length);
  });

  it("says the AI machine is not admitted when its admission is gone, and leaves paid calls empty without the books", () => {
    const m = parseMachines(machines);
    const gone = { ...m, machines: m.machines.map((x) => (x.role === "inference" ? { ...x, verified: false, status: "expired" as const } : x)) };
    expect(aiOf(gone, null)).toMatchObject({ admitted: false, paidCalls: null });
    expect(aiOf({ ...m, machines: [] }, null)).toMatchObject({ admitted: false, expiresAt: null, admissionLink: null });
  });

  it("picks the newest decision of the fleet", () => {
    const f = parseFleet(fleet);
    const older = { ...f, agents: [...f.agents].reverse() };
    expect(fleetOf(older).last?.agent).toBe("dca-5");
    expect(fleetOf({ ...f, agents: [] })).toMatchObject({ total: 0, running: 0, last: null });
  });

  it("leaves a part empty when its read fails, and says when nothing could be read", async () => {
    const live = await readArgs({ fetch: fake({ "/api/machines": machines }) });
    expect(live.ai?.admitted).toBe(true);
    expect(live.ai?.paidCalls).toBeNull();
    expect(live.fleet).toBeNull();
    expect(live.market).toBeNull();
    expect(nothingRead(live)).toBe(false);
    const none = await readArgs({ fetch: fake({}) });
    expect(nothingRead(none)).toBe(true);
    expect(nothingRead(await readArgs({ fetch: fake(routes), mode: "error" }))).toBe(true);
  });

  it("reads the example data in demo mode, and says so", async () => {
    const live = await readArgs({ demo: true, fetch: async () => { throw new Error("no network in demo mode"); } });
    expect(live.demo).toBe(true);
    expect(live.fleet?.total).toBeGreaterThan(0);
    expect(render(live)).toContain("Example data, not read from Hedera");
  });
});

describe("the three argument chapters", () => {
  it("are chapters of the landing, in Florent's mechanics: a locked pixel title, Sealy's line, one scroll stop", () => {
    const html = render(null);
    for (const [id, title] of [["private-ai", "Private AI"], ["rules", "Your rules"], ["open-market", "Open market"]] as const) {
      expect(html).toMatch(new RegExp(`<section id="${id}" class="planche chapter c-arg[^"]*" data-chapter="${id}" data-stops="0\\.45" data-face="[a-z]+" data-phase="[a-z]+"`));
      expect(html).toContain(`class="lock-title calm">${title}</h2>`);
    }
    expect(html.match(/data-say="[^"]+"/g)).toHaveLength(3);
    expect(html.match(/class="seal-spot"/g)).toHaveLength(3);
    expect(html.match(/class="sheet arg-sheet"/g)).toHaveLength(3);
  });

  it("explain the private AI, the agents under your rules and the open market, with the one-line install", () => {
    const html = render(null);
    for (const fact of ["sealed, to an AI machine admitted on Hedera", "a model nobody can read, not even our servers", "inside pinned TLS to the model provider, RedPill", "from 0.015", "your own vault contract", "daily cap", "per-swap cap", "price floor", "on HCS", "from your wallet, without us", "signed snapshots", "pays its own AI from its sales", "85\u00a0% to its creator", "10\u00a0% to the operator", "5\u00a0% to the platform", "creators&#x27; pool", "one vote per paid receipt"]) expect(html, fact).toContain(fact);
    expect(html).toContain(oneShotCommand("opencode"));
  });

  it("say who reads a prompt in the hero and the link preview: sealed on your machine, our servers relay only ciphertext", () => {
    // route C : Hedera admet la machine sur la signature de notre vérificateur ; la passerelle passe la demande à RedPill
    const sections = readFileSync(join(FRONT, "src/sections/Sections.tsx"), "utf8");
    const page = readFileSync(join(FRONT, "index.html"), "utf8");
    for (const text of [sections, page, renderToStaticMarkup(createElement(ArgChapters, { live: null, failed: false, now: NOW }))]) {
      expect(text).not.toMatch(/nobody in between/i);
      expect(text).not.toMatch(/Hedera verified|verified on Hedera first/);
    }
    expect(sections).toContain("every prompt is sealed on your machine for an AI machine admitted on Hedera: a model nobody can read, not even our servers");
    expect(sections).toContain("unless the machine was verified and its proof made public on Hedera first");
    for (const prop of ["description", "og:description"]) {
      const m = page.match(new RegExp(`(?:name|property)="${prop}" content="([^"]+)"`));
      expect(m?.[1], prop).toContain("sealed on your machine for an AI machine admitted on Hedera");
      expect(m?.[1], prop).toContain("our servers relay only ciphertext");
    }
  });

  it("link each chapter to its Proofs tab, the tokenomics on GitHub and the outside buyer's payment", () => {
    const html = render(null);
    for (const href of ["/inference", "/agents", "/data-seller", "/skills", "/chat", "/technology#open-market"]) expect(html).toContain(`href="${href}"`);
    expect(html).toContain(`href="${TOKENOMICS_URL}"`);
    expect(TOKENOMICS_URL).toBe(`${REPO_URL}/blob/main/docs/tokenomics.md`);
    expect(html).toContain(`href="${OUTSIDE_BUY.href}"`);
    // un lien vers un autre site s'ouvre à part et le dit
    for (const a of html.match(/<a href="https:[^"]+"[^>]*>/g) ?? []) expect(a).toContain('target="_blank"');
  });

  it("say they are reading, then show no figure they did not read", () => {
    const loading = render(null);
    expect(loading).toContain("Reading Hedera testnet");
    expect(loading).not.toMatch(/arg-num">\d/);
    const failed = render(null, true);
    expect(failed).toContain("cannot be reached");
    expect(failed).not.toMatch(/arg-num">\d/);
    expect(failed).not.toContain("Admitted now");
  });

  it("show the figures and links the indexer gave", async () => {
    const live = await readArgs({ fetch: fake(routes) });
    const html = render(live);
    expect(html).toContain("Live, read from Hedera testnet");
    expect(html).toContain("Admitted now");
    expect(html).toContain(live.ai!.admissionLink!);
    expect(html).toContain("Buy 0.23 USDC of HBAR on V2");
    expect(html).toContain("dca-5, 45 min ago");
    expect(html).toContain(`href="/agents/dca-5?owner=0.0.11735548"`);
    expect(html).toMatch(/arg-num">2<small> 1 running/);
    expect(html).toContain(`${skills.skills.length} published, 1 verified`);
  });

  it("say how long ago in plain words", () => {
    expect(ago(new Date(NOW - 20_000).toISOString(), NOW)).toBe("just now");
    expect(ago(new Date(NOW - 45 * 60_000).toISOString(), NOW)).toBe("45 min ago");
    expect(ago(new Date(NOW - 5 * 3_600_000).toISOString(), NOW)).toBe("5 h ago");
    expect(ago(new Date(NOW - 5 * 86_400_000).toISOString(), NOW)).toBe("30 Nov");
  });
});

describe("the Technology page's open market block", () => {
  it("says what is live, the first epoch with its proofs, and what is not built", () => {
    const html = renderToStaticMarkup(createElement(Tokenomics));
    for (const fact of ["Open market and tokenomics", "Anyone can publish a sealed skill", "85\u00a0% to the creator, 10\u00a0% to the operator, 5\u00a0% to the platform", "only the payer votes, once per receipt", "votes × rating × paid calls", "Our own accounts are never paid", "Epoch 1, on Hedera", EPOCH_1.pool, "nothing was paid", "our own test wallet", "Where it stands", "Under rule v2, 70\u00a0%", "The other 30\u00a0% goes to the agent templates", "AI decisions their agents paid for", "the template share stays in the pool", "an admitted fleet host image", "Template creators are a public list", "Our script pays the pool by rule"]) expect(html, fact).toContain(fact);
    expect(html).toContain(`href="${EPOCH_1.href}"`);
    expect(html).toContain(`href="${EPOCH_1_VOTE.href}"`);
    expect(html).toContain(`href="${TOKENOMICS_URL}"`);
    expect(html).toContain('id="open-market"');
    // rule v2 is live: template creators are no longer "not built yet"
    expect(html).not.toContain("join the pool once they have creators outside the team");
  });

  it("is the eighth block of the Technology page, after the two Hedera agents", () => {
    const html = renderToStaticMarkup(createElement(TechBody, { live: null, failed: false }));
    expect(html.match(/class="tk-block[ "]/g)).toHaveLength(8);
    expect(html).toContain("Two agents on Hedera");
    expect(html).toContain("Open market and tokenomics");
  });

  it("writes Hedera ids by hand only in the file of dated proofs, and those proofs are the three recorded ones", () => {
    for (const f of ["src/sections/Args.tsx", "src/sections/argsData.ts", "src/components/tech/Tokenomics.tsx", "src/components/tech/HederaAgents.tsx"]) {
      const src = readFileSync(join(FRONT, f), "utf8");
      expect(src, f).not.toMatch(/0\.0\.\d{3,}/);
      expect(src, f).not.toMatch(/sealy-ia-harness|sslip\.io|localhost/);
    }
    const rec = readFileSync(join(FRONT, "src/sections/recorded.ts"), "utf8");
    expect(rec.match(/https:\/\/hashscan\.io\/testnet\/transaction\/[^"]+/g)).toEqual([OUTSIDE_BUY.href, EPOCH_1.href, EPOCH_1_VOTE.href, HEDERA_AGENTS.outsideBuy, HEDERA_AGENTS.sellerAi, HEDERA_AGENTS.dcaFirstBuy, HEDERA_AGENTS.vaultRefusal, HEDERA_AGENTS.ownerStop]);
  });
});
