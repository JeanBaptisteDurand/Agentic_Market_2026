// La page Publish (src/pages/Publish.tsx, src/components/publish/PublishBody.tsx, src/lib/wallet.ts) : sa route, le
// wallet (un faux wallet EIP-1193 et un faux mirror node : la page ne lit que l'adresse et ne demande aucune
// signature), le magasin lu dans l'indexeur, et la page rendue côté serveur dans chaque état. Ce qui tourne est dit
// tel quel, dont la paie des créateurs de modèles d'agents (règle v2 du pool) : en service, personne de payé aujourd'hui.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HEDERA_TESTNET } from "@am/sdk";
import { PublishBody, isTabHash, tabOfHash, templatesOf, type PublishProps } from "@/components/publish/PublishBody";
import { pageOf } from "@/lib/route";
import { REPO_URL } from "@/lib/brand";
import {
  HEDERA_TESTNET_CHAIN_ID, MIRROR_NODE, USDC_TOKEN_ID, connectWallet, countAgents, findWallet, forgetWallet, knownWallet, onHedera,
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
  it("opens the tab its address names, and the skip link (#pb-main) changes no tab", () => {
    expect(tabOfHash("#agent")).toBe("agent");
    expect(tabOfHash("#AGENT")).toBe("agent");
    expect(tabOfHash("")).toBe("skill");
    for (const h of ["", "#", "#skill", "#agent", "#Agent"]) expect(isTabHash(h), h).toBe(true);
    for (const h of ["#pb-main", "#tokenomics", "#x"]) expect(isTabHash(h), h).toBe(false);
  });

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

  it("asks the wallet to forget the site on Disconnect, and says when it cannot", async () => {
    const { p, calls } = fakeWallet({ wallet_revokePermissions: null });
    expect(await forgetWallet(p)).toBe(true);
    expect(calls).toEqual([{ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }]);
    expect(await forgetWallet(fakeWallet({}).p)).toBe(false);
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
    // a positive maximum counts slots, not free slots: the used ones are the relations marked automatic_association
    const slotsMirror = (slots: number, pages: unknown[][]) => async (u: string) => {
      if (u.startsWith(`${MIRROR_NODE}/api/v1/accounts/${addr}`)) return json({ account: "0.0.11735545", max_automatic_token_associations: slots });
      if (u.includes(`token.id=${USDC_TOKEN_ID}&limit=1`)) return json({ tokens: [] });
      const m = u.match(/\/tokens\?limit=100(?:&page=(\d+))?$/);
      if (!u.startsWith(MIRROR_NODE) || !m) return json({}, 500);
      const i = Number(m[1] ?? 0);
      return json({ tokens: pages[i], links: { next: i + 1 < pages.length ? `/api/v1/accounts/0.0.11735545/tokens?limit=100&page=${i + 1}` : null } });
    };
    const auto = (on: boolean) => ({ token_id: "0.0.1", automatic_association: on });
    expect((await readAccount(ADDR, slotsMirror(1, [[auto(false)]]))).usdc).toBe("auto");
    expect((await readAccount(ADDR, slotsMirror(1, [[auto(true)]]))).usdc).toBe("missing");
    expect((await readAccount(ADDR, slotsMirror(2, [[auto(true)], [auto(false)]]))).usdc).toBe("auto");
    expect((await readAccount(ADDR, slotsMirror(2, [[auto(true)], [auto(true)]]))).usdc).toBe("missing");
    // an unreadable relation list says "not read", never "auto"
    const broken = async (u: string) => (u.includes("limit=100") ? json({}, 503) : slotsMirror(1, [[]])(u));
    expect((await readAccount(ADDR, broken)).usdc).toBeNull();
    // a next link to another origin is not followed
    const away = async (u: string) => (u.endsWith("tokens?limit=100") ? json({ tokens: [auto(false)], links: { next: "https://evil.example/api/v1/x" } }) : slotsMirror(5, [[]])(u));
    expect((await readAccount(ADDR, away)).usdc).toBe("auto");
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
      { id: "a", version: "1.0.0", status: "verified", price: "0.01", creatorAddress: null, creatorAccount: null, earned: null, external: null },
    ]);
    expect(parseStore({ skills: [{ id: "b", version: "1.0.0", status: "verified", price: "0.01", creator: { external: true } }] })[0]!.external).toBe(true);
    expect(parseStore({ skills: [{ id: "b", version: "1.0.0", status: "verified", price: "0.01", creator: { external: "yes" } }] })[0]!.external).toBeNull();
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
    expect(zero).toContain("Ready: your account is associated with Circle USDC");
    expect(render({ wallet: { state: "connected", address: addr, account: { account: "0.0.11735545", usdc: "associated" }, accountFailed: false, skills: [], agents: null } })).toContain('href="/agents?owner=0.0.11735545"');
    const none = text(render({ wallet: { state: "connected", address: addr, account: { account: null, usdc: null }, accountFailed: false, skills: [], agents: null } }));
    expect(none).toContain("None yet: an account is created the first time HBAR is sent to this address");
    expect(text(render({ wallet: { state: "connected", address: addr, account: null, accountFailed: true, skills: null, agents: null } }))).toContain("the mirror node cannot be reached");
  });

  it("never promises a retry of a refused payout, and says when the mirror node could not be read, line by line", () => {
    const missing = text(render({ wallet: { state: "connected", address: addr, account: { account: "0.0.11735545", usdc: "missing" }, accountFailed: false, skills: [], agents: 0 } }));
    expect(missing).toContain("the machine lists your share in failedSplits (its GET /skill), and nothing pays it automatically");
    expect(missing).not.toMatch(/until it can retry|keeps your share/);
    const auto = text(render({ wallet: { state: "connected", address: addr, account: { account: "0.0.11735545", usdc: "auto" }, accountFailed: false, skills: [], agents: 0 } }));
    expect(auto).toContain("a free automatic association slot");
    // the account read failed: every line says so, none waits on "…" or shows a bare dash
    const failed = text(render({ wallet: { state: "connected", address: addr, account: null, accountFailed: true, skills: [], agents: null } }));
    expect(failed.match(/Not read: the mirror node cannot be reached right now/g)?.length).toBe(3);
    expect(failed).not.toMatch(/<dd>[–…]<\/dd>/);
    // the account was read, its tokens were not
    const tokens = text(render({ wallet: { state: "connected", address: addr, account: { account: "0.0.11735545", usdc: null }, accountFailed: false, skills: [], agents: 0 } }));
    expect(tokens).toMatch(/Payouts in USDCNot read: the mirror node cannot be reached right now/);
    const noAccount = renderToStaticMarkup(createElement(PublishBody, { ...base, wallet: { state: "connected", address: addr, account: { account: null, usdc: null }, accountFailed: false, skills: [], agents: null } }));
    expect(noAccount).not.toMatch(/<dd>[–…]<\/dd>/);
  });

  it("keeps a wallet that declined the network switch shown as connected elsewhere, and says what Disconnect did", () => {
    const declined = text(render({ wallet: { state: "wrong-chain", address: addr, note: "You declined the network switch: still connected, on another network." } }));
    expect(declined).toContain("You declined the network switch: still connected, on another network.");
    expect(declined).toContain("Switch to Hedera testnet");
    expect(declined).toContain("Disconnect");
    expect(declined).not.toContain("Nothing was shared");
    expect(text(render({ wallet: { state: "idle", note: "Disconnected: your wallet no longer allows this site." } }))).toContain("Disconnected: your wallet no longer allows this site.");
  });

  it("publishes a skill in the order of the creator's guide: our build and report, their publication with our final manifest, then our status", () => {
    const t = text(render());
    const at = (s: string) => { const i = t.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i; };
    // SkillRegistry.setStatus refuses an unpublished version: the status comes after the creator's publication
    expect(at("We send you the report and your final manifest.json")).toBeLessThan(at("Put our final manifest.json in skills/<id>/ exactly as sent"));
    expect(at("Put our final manifest.json in skills/<id>/ exactly as sent")).toBeLessThan(at("We write verified or flagged on SkillRegistry with the report's hash"));
    expect(at("You sign its publication yourself on Hedera, below.")).toBeLessThan(at("You publish it on Hedera"));
    expect(t).toContain("send us the HashScan link and the line the script prints");
    expect(t).toContain("in the store, in the Chat and in OpenCode's /sealy-skills");
    expect(t).not.toMatch(/in the Market\b/);
    expect(t).toContain("a Hedera testnet ECDSA account with an EVM alias");
    // what pays today: a skill's creator per call, the agent templates through the creators' pool (rule v2)
    expect(t).toContain("Today a skill's creator gets 85 % of each paid call, and validated agent templates share 30 % of the creators' pool.");
    expect(t).not.toContain("agent creators come next");
    expect(t).not.toContain("you get a share of what they pay");
  });

  it("says how many skills come from outside creators only when the indexer can tell", () => {
    const store = parseStore(skills);
    expect(store.every((s) => s.external === false)).toBe(true);
    expect(text(render({ store }))).toContain("The first skills are ours; outside creators publish through the reviewed PR path below.");
    const outside = store.map((s, i) => (i === 0 ? { ...s, external: true } : s));
    const t = text(render({ store: outside }));
    expect(t).toContain("1 of them from outside creators.");
    expect(t).not.toContain("The first skills are ours");
    const unknown = text(render({ store: store.map((s, i) => (i === 0 ? { ...s, external: null } : s)) }));
    // while the indexer cannot classify a creator, the line gives the counts and nothing about outside creators
    expect(unknown).toContain("In the store now: 3 skills, 1 verified and 1 flagged.Epoch 1 on HashScan");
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
    expect(t).toContain("In the store now: 3 skills, 1 verified and 1 flagged. The first skills are ours; outside creators publish through the reviewed PR path below.");
    expect(html).toContain(`${REPO_URL}/blob/main/docs/creators.md`);
    expect(t).toContain("Open market and tokenomics");
    expect(text(render({ store: null, storeFailed: true }))).toContain("The store cannot be read right now.");
  });

  it("publishes an agent: the live launch, our review, and its creator's pay under rule v2, with nobody paid today", () => {
    const html = render({ tab: "agent" });
    const t = text(html);
    expect(t).toContain("Publish an agent");
    expect((html.match(/class="pb-step"/g) ?? []).length).toBe(4);
    expect(t).toContain('allowedVaultFunctions: ["swap", "topUp"]');
    expect(t).toContain("built from source and admitted on Hedera before any agent runs it");
    expect(t).toContain("30 % of the pool goes to the agent templates that are validated and used, weighted by the AI decisions their agents paid for");
    expect(t).toContain("Today every template is ours (Smart DCA+, the Sentinel, the threshold order), so nothing is paid to a template creator.");
    expect(t).toContain("An outside template comes in through a pull request our admins review, and ships in a fleet host image admitted on Hedera");
    expect(html).toContain(`${REPO_URL}/blob/main/deployments/template-creators.hedera-testnet.json`);
    // rule v2 is live: the agent's pay is no longer marked Next nor "not built yet"
    expect(html).not.toContain('class="pb-tag"');
    expect(t).not.toContain("Not built yet: today every template is ours");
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
