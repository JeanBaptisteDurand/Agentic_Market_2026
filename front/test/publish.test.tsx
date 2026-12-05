// La page Publish (src/pages/Publish.tsx, src/components/publish/PublishBody.tsx, src/lib/wallet.ts) : sa route, le
// wallet (un faux wallet EIP-1193 et un faux mirror node : la page ne lit que l'adresse et ne demande aucune
// signature), le magasin lu dans l'indexeur, et la page rendue côté serveur dans chaque état. Ce qui tourne est dit
// tel quel ; la paie des créateurs de modèles d'agents est marquée « Next ».
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HEDERA_TESTNET } from "@am/sdk";
import { PublishBody, templatesOf, type PublishProps } from "@/components/publish/PublishBody";
import { pageOf } from "@/lib/route";
import { REPO_URL } from "@/lib/brand";
import {
  HEDERA_TESTNET_CHAIN_ID, MIRROR_NODE, USDC_TOKEN_ID, connectWallet, countAgents, findWallet, knownWallet, onHedera,
  parseStore, readAccount, skillsOf, switchToHedera, type Eip1193,
} from "@/lib/wallet";
import { skills } from "./fixtures";

const ADDR = "0xED2747CB1FDB707457F1429227823B3880CF75C8"; // the fixture's creator, in mixed case
const addr = ADDR.toLowerCase();

/** A fake browser wallet: answers each method from a table, and records every call. */
function fakeWallet(answers: Record<string, unknown | ((params?: unknown[]) => unknown)>) {
  const calls: { method: string; params?: unknown[] }[] = [];
  const p: Eip1193 = {
    async request({ method, params }) {
      calls.push({ method, params });
      const a = answers[method];
      if (a === undefined) throw Object.assign(new Error(`no ${method}`), { code: 4200 });
      return typeof a === "function" ? (a as (p?: unknown[]) => unknown)(params) : a;
    },
  };
  return { p, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("the Publish page's route", () => {
  it("shows the Publish page at /publish, with or without a final /", () => {
    expect(pageOf("/publish")).toBe("publish");
    expect(pageOf("/publish/")).toBe("publish");
    expect(pageOf("/Publish")).toBe("publish");
    expect(pageOf("/publish/x")).toBe("landing");
    expect(pageOf("/technology")).toBe("technology");
  });
});

describe("the wallet (read only)", () => {
  it("finds a browser wallet only when window.ethereum can answer requests", () => {
    expect(findWallet(undefined)).toBeNull();
    expect(findWallet({})).toBeNull();
    expect(findWallet({ ethereum: {} })).toBeNull();
    const { p } = fakeWallet({});
    expect(findWallet({ ethereum: p })).toBe(p);
  });

  it("connects: the address (lower case) and the chain, and asks for nothing else, no signature", async () => {
    const { p, calls } = fakeWallet({ eth_requestAccounts: [ADDR], eth_chainId: "0x128" });
    const c = await connectWallet(p);
    expect(c).toEqual({ address: addr, chainId: "0x128" });
    expect(onHedera(c.chainId)).toBe(true);
    expect(calls.map((x) => x.method)).toEqual(["eth_requestAccounts", "eth_chainId"]);
  });

  it("refuses a wallet that gives no valid address", async () => {
    await expect(connectWallet(fakeWallet({ eth_requestAccounts: [], eth_chainId: "0x128" }).p)).rejects.toThrow("no address");
    await expect(connectWallet(fakeWallet({ eth_requestAccounts: ["0x12"], eth_chainId: "0x128" }).p)).rejects.toThrow("no address");
  });

  it("finds an address already allowed for the site without opening the wallet", async () => {
    const { p, calls } = fakeWallet({ eth_accounts: [ADDR], eth_chainId: "0x1" });
    expect(await knownWallet(p)).toEqual({ address: addr, chainId: "0x1" });
    expect(calls.map((x) => x.method)).toEqual(["eth_accounts", "eth_chainId"]);
    expect(await knownWallet(fakeWallet({ eth_accounts: [] }).p)).toBeNull();
    expect(onHedera("0x1")).toBe(false);
  });

  it("switches to Hedera testnet, and adds it first when the wallet does not know it (4902)", async () => {
    let added = false;
    const { p, calls } = fakeWallet({
      wallet_switchEthereumChain: () => { if (!added) throw Object.assign(new Error("unknown chain"), { code: 4902 }); return null; },
      wallet_addEthereumChain: () => { added = true; return null; },
    });
    await switchToHedera(p);
    expect(calls.map((x) => x.method)).toEqual(["wallet_switchEthereumChain", "wallet_addEthereumChain"]);
    expect(calls[0]!.params).toEqual([{ chainId: HEDERA_TESTNET_CHAIN_ID }]);
    expect((calls[1]!.params![0] as { chainId: string; rpcUrls: string[] }).chainId).toBe("0x128");
    const declined = fakeWallet({ wallet_switchEthereumChain: () => { throw Object.assign(new Error("declined"), { code: 4001 }); } });
    await expect(switchToHedera(declined.p)).rejects.toThrow("declined");
    expect(declined.calls.map((x) => x.method)).toEqual(["wallet_switchEthereumChain"]);
  });

  it("reads the account and its Circle USDC on the public mirror node, the sdk's own", async () => {
    expect(MIRROR_NODE).toBe(HEDERA_TESTNET.mirrorNodeUrl);
    const urls: string[] = [];
    const mirror = (account: unknown, tokens: unknown[], slots: number) => async (u: string) => {
      urls.push(u);
      if (u.startsWith(`${MIRROR_NODE}/api/v1/accounts/${addr}`)) return account === null ? json({}, 404) : json({ account, max_automatic_token_associations: slots });
      if (u.startsWith(`${MIRROR_NODE}/api/v1/accounts/0.0.11735545/tokens?token.id=${USDC_TOKEN_ID}`)) return json({ tokens });
      return json({}, 500);
    };
    expect(await readAccount(ADDR, mirror("0.0.11735545", [{ token_id: USDC_TOKEN_ID }], 0))).toEqual({ account: "0.0.11735545", usdc: "associated" });
    expect(await readAccount(ADDR, mirror("0.0.11735545", [], -1))).toEqual({ account: "0.0.11735545", usdc: "auto" });
    expect(await readAccount(ADDR, mirror("0.0.11735545", [], 0))).toEqual({ account: "0.0.11735545", usdc: "missing" });
    expect(await readAccount(ADDR, mirror(null, [], 0))).toEqual({ account: null, usdc: null });
    expect(urls.every((u) => u.startsWith(MIRROR_NODE))).toBe(true);
    let asked = false;
    expect(await readAccount("not-an-address", async () => { asked = true; return json({}); })).toEqual({ account: null, usdc: null });
    expect(asked).toBe(false);
    await expect(readAccount(ADDR, async () => json({}, 503))).rejects.toThrow("503");
  });

  it("finds the wallet's skills in the store by the address that published them, with what they earned", () => {
    const store = parseStore(skills);
    expect(store.map((s) => s.id)).toEqual(["trapped-demo", "video-cut", "old-cut"]);
    const mine = skillsOf(store, ADDR);
    expect(mine.length).toBe(3);
    expect(mine.find((s) => s.id === "video-cut")).toMatchObject({ creatorAccount: "0.0.11735545", earned: "0.02975", price: "0.05" });
    expect(skillsOf(store, "0x" + "1".repeat(40))).toEqual([]);
    expect(() => parseStore({})).toThrow();
    expect(parseStore({ skills: [null, { id: 1 }, { id: "a", version: "1.0.0", status: "verified", price: "0.01", creator: { address: "x" } }] })).toEqual([
      { id: "a", version: "1.0.0", status: "verified", price: "0.01", creatorAddress: null, creatorAccount: null, earned: null },
    ]);
  });

  it("counts the owner's online agents from the indexer, and says nothing when it cannot", async () => {
    expect(await countAgents("0.0.11735548", async (u) => (u === "/api/fleet?owner=0.0.11735548" ? json({ agents: [{}, {}] }) : json({}, 404)))).toBe(2);
    expect(await countAgents("0.0.11735548", async () => json({}, 503))).toBeNull();
    expect(await countAgents("0.0.11735548", async () => { throw new Error("offline"); })).toBeNull();
    expect(await countAgents("bad", async () => json({ agents: [] }))).toBeNull();
  });
});

const base: PublishProps = { tab: "skill", wallet: { state: "idle" }, store: parseStore(skills), storeFailed: false, templates: [{ name: "Smart DCA+", sentence: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day" }] };
const render = (over: Partial<PublishProps> = {}) => renderToStaticMarkup(createElement(PublishBody, { ...base, ...over }));
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("the Publish page", () => {
  it("asks to connect the wallet to get everything, and says it signs nothing", () => {
    const t = text(render());
    expect(t).toContain("Connect wallet");
    expect(t).toContain("Connect your wallet to get everything");
    expect(t).toContain("it asks for no signature and sends no transaction");
    expect(t).toContain("Not connected.");
    expect(text(render({ wallet: { state: "none" } }))).toContain("No browser wallet found");
    expect(text(render({ wallet: { state: "error", message: "You declined in your wallet. Nothing was shared." } }))).toContain("You declined");
    expect(text(render({ wallet: { state: "wrong-chain", address: addr } }))).toContain("Switch to Hedera testnet");
  });

  it("shows a connected wallet: its account, its USDC, its skills with their earnings, its agents", () => {
    const t = text(render({ wallet: { state: "connected", address: addr, account: { account: "0.0.11735545", usdc: "missing" }, accountFailed: false, skills: skillsOf(parseStore(skills), addr), agents: 2 } }));
    expect(t).toContain("0.0.11735545");
    expect(t).toContain(`Associate Circle USDC (${USDC_TOKEN_ID})`);
    expect(t).toContain("video-cut 1.0.0, verified, 0.05 USDC a call, 0.02975 USDC earned so far");
    expect(t).toContain("2 agents");
    const zero = text(render({ wallet: { state: "connected", address: addr, account: { account: "0.0.11735545", usdc: "associated" }, accountFailed: false, skills: [], agents: 0 } }));
    expect(zero).toContain("None yet: launch one from OpenCode or Claude Code.");
    expect(zero).toContain("Ready: your account holds Circle USDC");
    expect(render({ wallet: { state: "connected", address: addr, account: { account: "0.0.11735545", usdc: "associated" }, accountFailed: false, skills: [], agents: null } })).toContain('href="/agents?owner=0.0.11735545"');
    const none = text(render({ wallet: { state: "connected", address: addr, account: { account: null, usdc: null }, accountFailed: false, skills: [], agents: null } }));
    expect(none).toContain("None yet: an account is created the first time HBAR is sent to this address");
    expect(text(render({ wallet: { state: "connected", address: addr, account: null, accountFailed: true, skills: null, agents: null } }))).toContain("the mirror node cannot be reached");
  });

  it("publishes a skill in six steps, with the real commands, our validation and the 85/10/5 split", () => {
    const html = render();
    const t = text(html);
    expect(t).toContain("Publish a skill");
    expect((html.match(/class="pb-step"/g) ?? []).length).toBe(6);
    expect(t).toContain("node skills/_template/scripts/new-skill.ts my-skill");
    expect(t).toContain("pnpm --filter @am/skill-my-skill test");
    expect(t).toContain("node ops/scripts/publish-skill.ts skills/my-skill --report <the report we sent> --no-register");
    expect(t).toContain(`git clone ${REPO_URL}.git`);
    expect(t).toContain("Our verifier builds your worker from your source");
    expect(t).toContain("85 % to you");
    expect(t).toContain("In the store now: 3 skills, 1 verified and 1 flagged. No outside creator has published yet.");
    expect(html).toContain(`${REPO_URL}/blob/main/docs/creators.md`);
    expect(t).toContain("Open market and tokenomics");
    expect(text(render({ store: null, storeFailed: true }))).toContain("The store cannot be read right now.");
  });

  it("publishes an agent: the live launch, our review, and its creator's pay marked Next, never as live", () => {
    const html = render({ tab: "agent" });
    const t = text(html);
    expect(t).toContain("Publish an agent");
    expect((html.match(/class="pb-step"/g) ?? []).length).toBe(4);
    expect(t).toContain('allowedVaultFunctions: ["swap", "topUp"]');
    expect(t).toContain("built from source and admitted on Hedera before any agent runs it");
    expect(t).toContain("Next");
    expect(t).toContain("Not built yet: today every template is ours, and a template's creator is not paid.");
    expect(t).toContain("Templates you can launch today, with the sentence to type: Smart DCA+, “Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day”.");
    expect(t).toContain("curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh");
    expect(text(render({ tab: "agent", templates: null }))).toContain("Templates you can launch today: not read.");
    // the indexer's real shape (December 5): the data seller is a machine of its own, not launched with a sentence
    const live = { updatedAt: "2026-12-05T20:00:00Z", templates: [
      { id: "smart-dca-plus", name: "Smart DCA+", sentence: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day", paysFor: "its AI decisions" },
      { id: "data-seller", name: "Hedera DeFi snapshot", sentence: "Launch an agent that sells a Hedera price snapshot", paysFor: "its own AI summaries" },
      { id: "broken", name: 3 },
    ] };
    expect(templatesOf(live)).toEqual([{ name: "Smart DCA+", sentence: "Launch an agent that buys HBAR every hour when it's cheap, max 2 USDC a day" }]);
    expect(() => templatesOf({})).toThrow();
  });

  it("has two keyboard tabs and only relative links to the site, outside links in a new tab", () => {
    const html = render();
    expect(html).toContain('role="tablist"');
    expect((html.match(/role="tab"/g) ?? []).length).toBe(2);
    expect(html).toContain('aria-selected="true"');
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
    expect(hrefs.length).toBeGreaterThan(5);
    for (const h of hrefs) expect(h.startsWith("/") || h.startsWith("https://hashscan.io/") || h.startsWith("https://github.com/"), h).toBe(true);
    for (const m of html.matchAll(/<a [^>]*href="https:[^"]+"[^>]*>/g)) expect(m[0]).toContain('rel="noreferrer"');
  });
});
