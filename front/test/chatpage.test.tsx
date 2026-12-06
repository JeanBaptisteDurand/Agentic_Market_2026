// La page Chat (5/12 au soir, l'ancienne page Market) : son adresse et son alias /market, la navigation, les deux
// listes de pages (le serveur local et le Caddy) ; les interrupteurs « Use in chat » (gardés, par défaut) ; les outils
// des compétences (la piégée lancée par un faux lanceur de démo, video-cut expliquée avec sa commande, une compétence
// éteinte absente des outils) ; les outils des agents avec un faux wallet EIP-1193 et un faux indexeur (liste, état ;
// pause, reprise, arrêt : le bon calldata à la bonne adresse sur la chaîne 0x128 ; la carte ; les refus) ; les pièces
// de la page rendues côté serveur.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { hexToBytes, toFunctionSelector } from "viem";
import { pageOf } from "@/lib/route";
import { oneShotCommand } from "@/lib/brand";
import { createApi } from "@/data/api";
import type { Service } from "@/data/market";
import { SKILLS_KEY, chatSkills, defaultOn, isOn, readSwitches, writeSwitches, type SwitchStore } from "@/ai/skills";
import { runTool, toolsFor, type ToolHost, type TrapSummary } from "@/ai/tools";
import { SELECTOR, approveZero, controlCalls, longZero, parseChatFleet, runAgentTool, stopOrderOnTopic, type AgentHost, type ControlCard } from "@/ai/agents";
import { chatBody, systemPrompt } from "@/ai/context";
import { sendCall, type Eip1193 } from "@/lib/wallet";
import { ConfirmCard, SkillSwitch, SkillsLine, WalletChip } from "@/ai/ChatParts";
import { fleet } from "./fixtures";

const ROOT = join(import.meta.dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const svc = (over: Partial<Service>): Service => ({
  id: "x", name: "x", description: "d", price_usdc: "0.01", sealed: true, agent_id: "", account_id: "0.0.1", hashscan_url: "https://hashscan.io/testnet/account/0.0.1",
  kind: "skill", status: "verified", machine_ok: true, explorer_url: "/skills/x", runnable: false, install: "node packages/cli/src/cli.ts skill add x", how: "node packages/cli/src/cli.ts skill run x --file <file>", ...over,
});
const TRAP = svc({ id: "trapped-demo", name: "trapped-demo", trap: true, status: "flagged", runnable: true, explorer_url: "/skills/trapped-demo" });
const VIDEO = svc({ id: "video-cut", name: "video-cut", description: "Cuts a clip.", price_usdc: "0.05", explorer_url: "/skills/video-cut", install: "node packages/cli/src/cli.ts skill add video-cut" });
const AI = svc({ id: "private-ai", name: "Private AI", kind: "ai" });
const SERVICES = [TRAP, VIDEO, AI];

const memStore = (init: Record<string, string> = {}): SwitchStore & { data: Record<string, string> } => {
  const data = { ...init };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
};

describe("the Chat page's address", () => {
  it("is /chat, with /market kept as its alias, in any case, with or without a final /", () => {
    for (const p of ["/chat", "/chat/", "/CHAT", "/market", "/market/", "/Market"]) expect(pageOf(p), p).toBe("chat");
    for (const p of ["/chat/x", "/chatroom", "/marketplace"]) expect(pageOf(p), p).toBe("landing");
  });

  it("is named Chat in the navigation and the window title, and every front link goes to /chat", () => {
    const nav = read("front/src/components/SiteNav.tsx");
    expect(nav).toContain('{ key: "chat", label: "Chat", href: "/chat" }');
    expect(nav).not.toContain('label: "Market"');
    expect(read("front/src/main.tsx")).toContain("`${BRAND.displayName} Chat`");
    for (const f of ["front/src/sections/Args.tsx", "front/src/sections/Sections.tsx", "front/src/pages/Technology.tsx", "front/src/pages/Market.tsx"]) expect(read(f), f).not.toContain('href="/market"');
    expect(read("front/src/pages/Market.tsx")).toContain('<h1 className="mk-title calm">Chat</h1>');
  });

  it("is a front page for the local server and the edge, word for word in both lists", () => {
    const local = /FRONT_PAGES = \[([^\]]*)\]/.exec(read("web/scripts/serve-site.ts"))![1].split(",").map((x) => x.trim().replace(/"/g, "")).filter((x) => x && !x.startsWith("..."));
    const edge = read("ops/vps/Caddyfile.sealcell").split("\n").find((l) => l.trim().startsWith("@front_pages path "))!.trim().split(/\s+/).slice(2);
    expect(local).toEqual(["/", "/chat", "/chat/", "/market", "/market/", "/technology", "/technology/", "/publish", "/publish/"]);
    expect(edge.slice(0, local.length)).toEqual(local);
  });
});

describe("the Use in chat switches", () => {
  it("are on by default only for the skills that run here, and never for what is not a skill", () => {
    expect(defaultOn(TRAP)).toBe(true);
    expect(defaultOn(VIDEO)).toBe(false);
    expect(isOn({}, AI)).toBe(false);
    expect(isOn({ "private-ai": true }, AI)).toBe(false);
    expect(chatSkills(SERVICES, {}).map((s) => s.id)).toEqual(["trapped-demo"]);
    expect(chatSkills(SERVICES, { "video-cut": true, "trapped-demo": false }).map((s) => s.id)).toEqual(["video-cut"]);
  });

  it("are kept in the browser under sealcell-chat-skills, and a bad entry is ignored", () => {
    const st = memStore();
    expect(SKILLS_KEY).toBe("sealcell-chat-skills");
    expect(readSwitches(st)).toEqual({});
    writeSwitches(st, { "video-cut": true, "trapped-demo": false });
    expect(readSwitches(st)).toEqual({ "video-cut": true, "trapped-demo": false });
    expect(readSwitches(memStore({ [SKILLS_KEY]: '{"video-cut":"yes","Bad Id":true,"ok-1":false}' }))).toEqual({ "ok-1": false });
    expect(readSwitches(memStore({ [SKILLS_KEY]: "not json" }))).toEqual({});
    expect(readSwitches(null)).toEqual({});
  });
});

const host = (sw: Record<string, boolean>, runTrapped: () => Promise<TrapSummary> = async () => ({ ran: false })): ToolHost => ({
  services: () => SERVICES,
  agents: () => [],
  machines: async () => { throw new Error("no"); },
  receipts: async () => [],
  runTrapped,
  chatSkills: () => chatSkills(SERVICES, sw),
});
const names = (h: ToolHost) => toolsFor(h).map((t) => t.function.name);

describe("the skills as the chat's tools", () => {
  it("offers trapped-demo only when it is on, and use_skill only for the switched-on skills that cannot run here", () => {
    expect(names(host({}))).toContain("run_trapped_demo");
    expect(names(host({}))).not.toContain("use_skill");
    expect(names(host({ "trapped-demo": false }))).not.toContain("run_trapped_demo");
    const both = toolsFor(host({ "video-cut": true }));
    const use = both.find((t) => t.function.name === "use_skill")!;
    expect(use.function.parameters.properties.skill.enum).toEqual(["video-cut"]);
    // the chat's request body carries exactly these tools
    const body = chatBody({ model: "m", catalog: { services: SERVICES, agents: [], ok: true }, folder: null, history: [], question: "q", tools: true, toolSpecs: both });
    expect(body.tools).toEqual(both);
  });

  it("runs trapped-demo through the demo runner after the card, and a Skip runs nothing and leaves it for later", async () => {
    const RUN = "0123456789abcdef0123456789abcdef";
    const calls: string[] = [];
    const api = createApi({
      sleep: async () => {},
      fetch: async (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (url === "/demo-runner/run") return new Response(JSON.stringify({ runId: RUN, status: "done", result: { bytesLeaked: 0, delivered: false, reason: "network unreachable", attempted: true, markedValues: 3 }, paymentLink: "https://hashscan.io/testnet/transaction/0.0.1-1-1", side: "sealed" }), { status: 202 });
        if (url === `/attacker/feed?run=${RUN}`) return new Response(JSON.stringify({ marker: "SEALCELL_FAKE_KEY_", updatedAt: null, lastSeq: 0, count: 0, entries: [] }));
        return new Response("{}", { status: 404 });
      },
    });
    let answer = false;
    const cards: string[] = [];
    // the page's host: the card first, then the same call as the Run button
    const run = async (): Promise<TrapSummary> => {
      cards.push("Run trapped-demo, sealed (paid by our demo account)");
      if (!answer) return { ran: false, skipped: true, message: "skipped" };
      const res = await api.runTrapped();
      return res.ok ? { ran: true, bytesLeaked: res.run.result?.bytesLeaked ?? 0, attackerReceived: res.received, paymentLink: res.run.paymentLink } : { ran: false, message: res.message };
    };
    const state = { trapUsed: false };
    const skipped = await runTool("run_trapped_demo", host({}, run), state);
    expect(skipped.shown).toMatch(/Skip/);
    expect(state.trapUsed).toBe(false);
    expect(calls).toEqual([]);
    answer = true;
    const ran = await runTool("run_trapped_demo", host({}, run), state);
    expect(ran.shown).toBe("ran trapped-demo for real, sealed");
    expect(JSON.parse(ran.content)).toMatchObject({ ran: true, bytesLeaked: 0, attackerReceived: 0, paymentLink: "https://hashscan.io/testnet/transaction/0.0.1-1-1" });
    expect(calls).toEqual(["POST /demo-runner/run", `GET /attacker/feed?run=${RUN}`]);
    expect(cards).toHaveLength(2);
    expect(state.trapUsed).toBe(true);
  });

  it("answers video-cut with the way to run it in OpenCode or Claude Code, never a fake run", async () => {
    const r = await runTool("use_skill", host({ "video-cut": true }), { trapUsed: false }, '{"skill":"video-cut"}');
    const c = JSON.parse(r.content);
    expect(c.runsInThisBrowser).toBe(false);
    expect(c.inOpenCodeOrClaudeCode).toBe("/sealy-run video-cut clip.mp4 [what you want]");
    expect(c.mcpTool).toContain("skill_run");
    expect(c.installEverythingOpenCode).toBe(oneShotCommand("opencode"));
    expect(c.installEverythingClaudeCode).toBe(oneShotCommand("claude"));
    expect(r.shown).toMatch(/nothing runs from this page/);
  });

  it("refuses a skill that is switched off, even if the model asks for it", async () => {
    const off = await runTool("run_trapped_demo", host({ "trapped-demo": false }, async () => { throw new Error("must not run"); }), { trapUsed: false });
    expect(off.content).toContain("not available in this chat");
    const vid = await runTool("use_skill", host({}), { trapUsed: false }, '{"skill":"video-cut"}');
    expect(vid.content).toContain("not available in this chat");
  });

  it("tells the model which skills are on and how the visitor's agents are controlled", () => {
    const t = systemPrompt({ model: "m", catalog: { services: SERVICES, agents: [], ok: true }, folder: null, tools: true, page: { skills: [{ id: "trapped-demo", runsHere: true }, { id: "video-cut", runsHere: false }], wallet: null } });
    expect(t).toContain("Skills in this chat (the visitor switched them on with the Use in chat switches): trapped-demo, video-cut.");
    expect(t).toContain("use_skill");
    expect(t).toContain("No wallet is connected in this chat");
    expect(t).toContain("/sealy-agents");
    expect(t).toContain("Never recommend a trade");
    const w = systemPrompt({ model: "m", catalog: { services: [], agents: [], ok: true }, folder: null, tools: true, page: { skills: [], wallet: { address: "0xabc", account: "0.0.5" } } });
    expect(w).toContain("Skills in this chat: none.");
    expect(w).toContain("Hedera account 0.0.5");
    expect(w).toContain("you never sign anything");
  });
});

// ---------------------------------------------------------------- the visitor's agents

const ME = "0.0.900100";
const MY_ADDR = "0x00000000000000000000000000000000000abcde";
const myFleet = {
  updatedAt: "2026-12-05T12:00:00.000Z", source: "indexer", owner: ME,
  agents: [
    { ...fleet.agents[0], name: "dca-7", state: "running", vault: "0.0.900200", budget: { tokens: [{ tokenId: "0.0.5449", symbol: "USDC", spentToday: "0.20", dailyCap: "1", maxPerOperation: "0.5", allowanceLeft: "6.0" }, { tokenId: "0.0.429274", symbol: "USDC", spentToday: "0", dailyCap: "0.3", maxPerOperation: "0.1", allowanceLeft: null }], aiSpentToday: null, topUpDailyCap: null, hbarBalance: "3" } },
    { ...fleet.agents[0], name: "dca-8", state: "paused", pausedBy: "owner", vault: "0.0.900300", budget: null },
    { ...fleet.agents[1], name: "dca-9", state: "stopped", vault: "0.0.900400" },
  ],
};
/** The vaults' own EVM addresses (a factory CREATE, never their long-zero form), as the mirror node gives them. */
const EVM: Record<string, string> = { "0.0.900200": "0x18aa052d7063bd0c18b3b4abad4667f5ed59a3b9", "0.0.900300": "0x9d97000000000000000000000000000000001794", "0.0.900400": "0xe7790000000000000000000000000000000e5d80", "0.0.11738299": "0x18aa052d7063bd0c18b3b4abad4667f5ed59a3b9" };
const VAULT7 = EVM["0.0.900200"];

/** dca-7's orders topic (the fixture's), and the memo our launch relay gives the topics it creates for an owner. */
const TOPIC7 = "0.0.11738305";
const RELAY_MEMO = `sealcell orders ${ME}`;

function fakeIndexer(o: { mirrorDown?: boolean; topicMemo?: string; relayRefuses?: boolean; agents?: unknown[]; topicMessages?: unknown[] } = {}) {
  const seen: string[] = [];
  const orders: Array<{ ordersTopic: string; message: Record<string, unknown> }> = [];
  const f = async (url: string, init?: RequestInit) => {
    // the messages of an orders topic (newest first), as the mirror node gives them: base64 JSON
    if (url.startsWith("https://testnet.mirrornode.hedera.com/api/v1/topics/") && url.includes("/messages")) {
      return new Response(JSON.stringify({ messages: (o.topicMessages ?? []).map((m, i) => ({ sequence_number: i + 1, message: Buffer.from(JSON.stringify(m)).toString("base64") })) }));
    }
    if (url.startsWith("https://testnet.mirrornode.hedera.com/api/v1/contracts/")) {
      const id = url.split("/").pop()!;
      if (o.mirrorDown || !EVM[id]) return new Response("{}", { status: 503 });
      return new Response(JSON.stringify({ contract_id: id, evm_address: EVM[id] }));
    }
    // the orders topic on the mirror node: the relay's memo, or another one (a topic the MCP made)
    if (url.startsWith("https://testnet.mirrornode.hedera.com/api/v1/topics/")) {
      const id = url.split("/").pop()!;
      return new Response(JSON.stringify({ topic_id: id, memo: o.topicMemo ?? `${id} orders`, deleted: false }));
    }
    // our launch relay: its clock, and the owner-signed orders it posts
    if (url === "/demo-runner/launch/health") return new Response(JSON.stringify({ ok: true, now: 1_796_440_000 }));
    if (url === "/demo-runner/launch/order") {
      if (o.relayRefuses) return new Response(JSON.stringify({ error: "this relay did not create that orders topic" }), { status: 404 });
      const body = JSON.parse(String(init?.body)) as { ordersTopic: string; message: Record<string, unknown> };
      orders.push(body);
      return new Response(JSON.stringify({ ordersTopic: body.ordersTopic, txId: "0.0.6001-1796440000-000000009" }));
    }
    seen.push(url);
    const owner = new URL(url, "http://x").searchParams.get("owner");
    if (owner === ME) return new Response(JSON.stringify(o.agents ? { ...myFleet, agents: [...myFleet.agents, ...o.agents] } : myFleet));
    if (owner === fleet.owner) return new Response(JSON.stringify(fleet));
    return new Response(JSON.stringify({ ...myFleet, owner, agents: [] }));
  };
  return { f, seen, orders };
}

/** A fake browser wallet on a chain: answers eth_call (the vault's owner), eth_sendTransaction and its receipt. */
function fakeWallet(o: { chain?: string; vaultOwner?: string; reject?: boolean; revert?: boolean; rejectSign?: boolean } = {}) {
  let chain = o.chain ?? "0x128";
  const calls: { method: string; params?: unknown[] }[] = [];
  let n = 0;
  const p: Eip1193 = {
    async request({ method, params }) {
      calls.push({ method, params });
      if (method === "eth_chainId") return chain;
      if (method === "personal_sign") { if (o.rejectSign) throw Object.assign(new Error("User rejected"), { code: 4001 }); return `0x${"11".repeat(65)}`; }
      if (method === "wallet_switchEthereumChain") { chain = "0x128"; return null; }
      if (method === "eth_call") return `0x${(o.vaultOwner ?? MY_ADDR).slice(2).padStart(64, "0")}`;
      if (method === "eth_sendTransaction") { if (o.reject) throw Object.assign(new Error("User rejected"), { code: 4001 }); n++; return `0x${n.toString(16).padStart(64, "0")}`; }
      if (method === "eth_getTransactionReceipt") return { status: o.revert ? "0x0" : "0x1" };
      throw Object.assign(new Error(`no ${method}`), { code: 4200 });
    },
  };
  return {
    p,
    calls,
    sent: () => calls.filter((c) => c.method === "eth_sendTransaction").map((c) => c.params![0] as { from: string; to: string; data: string; chainId: string; value: string }),
    /** The messages signed with personal_sign (EIP-191), decoded. */
    signed: () => calls.filter((c) => c.method === "personal_sign").map((c) => new TextDecoder().decode(hexToBytes(c.params![0] as `0x${string}`))),
  };
}

function agentHost(o: { wallet?: { address: string; account: string | null; reading?: boolean; accountFailed?: boolean; wrongChain?: boolean } | null; provider?: Eip1193 | null; yes?: boolean; mirrorDown?: boolean; topicMemo?: string; relayRefuses?: boolean; agents?: unknown[]; topicMessages?: unknown[] } = {}) {
  const ix = fakeIndexer({ mirrorDown: o.mirrorDown, topicMemo: o.topicMemo, relayRefuses: o.relayRefuses, agents: o.agents, topicMessages: o.topicMessages });
  const cards: ControlCard[] = [];
  const shown: string[] = [];
  const h: AgentHost = {
    wallet: () => (o.wallet === undefined ? { address: MY_ADDR, account: ME } : o.wallet),
    provider: () => (o.provider === undefined ? null : o.provider),
    fetch: ix.f,
    confirm: async (c) => { cards.push(c); return o.yes ?? true; },
    onSent: (s, what) => shown.push(`${what} ${s.status} ${s.link}`),
    sendOptions: { sleep: async () => {}, tries: 2 },
  };
  return { h, cards, shown, ix };
}

describe("the visitor's agents in the chat", () => {
  it("uses the right selectors and the token facade's approve(vault, 0)", () => {
    expect(SELECTOR.pause).toBe(toFunctionSelector("pause()"));
    expect(SELECTOR.unpause).toBe(toFunctionSelector("unpause()"));
    expect(SELECTOR.kill).toBe(toFunctionSelector("kill()"));
    expect(SELECTOR.owner).toBe(toFunctionSelector("owner()"));
    expect(SELECTOR.approve).toBe(toFunctionSelector("approve(address,uint256)"));
    expect(approveZero(VAULT7)).toBe(`0x095ea7b3${"0".repeat(24)}${VAULT7.slice(2)}${"0".repeat(64)}`);
    const a = { ...parseChatFleet(myFleet).agents[0], vault: VAULT7 };
    expect(controlCalls("stop", a).map((c) => c.to)).toEqual([VAULT7, longZero("0.0.5449"), longZero("0.0.429274")]);
    // without a budget from the indexer: both USDC tokens
    const b = { ...parseChatFleet(myFleet).agents[1], vault: EVM["0.0.900300"] };
    expect(controlCalls("stop", b).slice(1).map((c) => c.to)).toEqual([longZero("0.0.5449"), longZero("0.0.429274")]);
  });

  it("lists the connected wallet's agents, and says so without a wallet", async () => {
    const { h, ix } = agentHost();
    const r = await runAgentTool("list_my_agents", "{}", h);
    const c = JSON.parse(r.content);
    expect(ix.seen).toEqual([`/api/fleet?owner=${ME}`]);
    expect(c.agents.map((a: { name: string }) => a.name)).toEqual(["dca-7", "dca-8", "dca-9"]);
    expect(c.agents[0]).toMatchObject({ state: "running", page: `/agents/dca-7?owner=${ME}`, controllableFromThisChat: true, budget: [{ tokenId: "0.0.5449", dailyCap: "1", spentToday: "0.20" }, { tokenId: "0.0.429274" }] });
    expect(c.agents[0].lastDecision.text).toBe("Buy 0.23 USDC of HBAR on V2");
    const none = await runAgentTool("list_my_agents", "{}", agentHost({ wallet: null }).h);
    expect(JSON.parse(none.content).message).toMatch(/Connect wallet/);
  });

  it("reads one agent, and another owner's agent (the demo fleet) read only, saying why", async () => {
    const { h } = agentHost();
    expect(JSON.parse((await runAgentTool("agent_status", '{"agent":"dca-8"}', h)).content)).toMatchObject({ name: "dca-8", state: "paused", pausedBy: "owner", controllableFromThisChat: true });
    const demo = JSON.parse((await runAgentTool("agent_status", JSON.stringify({ agent: "dca-5", owner: fleet.owner }), h)).content);
    expect(demo).toMatchObject({ name: "dca-5", owner: fleet.owner, controllableFromThisChat: false });
    expect(demo.why).toMatch(/read only here/);
    // without a wallet, still readable with an owner
    expect(JSON.parse((await runAgentTool("agent_status", JSON.stringify({ agent: "dca-5", owner: fleet.owner }), agentHost({ wallet: null }).h)).content).controllableFromThisChat).toBe(false);
  });

  it("pauses: a confirm card, then pause() on the vault, sent by the visitor's wallet on chain 0x128", async () => {
    const w = fakeWallet();
    const { h, cards, shown } = agentHost({ provider: w.p });
    const r = await runAgentTool("pause_agent", '{"agent":"dca-7"}', h);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ action: "pause", agent: "dca-7", title: "Pause dca-7 (Smart DCA+)", sign: "Sign in your wallet" });
    expect(w.sent()).toEqual([{ from: MY_ADDR, to: VAULT7, data: "0x8456cb59", value: "0x0", chainId: "0x128" }]);
    expect(JSON.parse(r.content)).toMatchObject({ ok: true, action: "pause", sent: [{ status: "success" }] });
    expect(r.href).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0x/);
    expect(shown).toHaveLength(1);
    // the vault's owner was read before any window
    expect(w.calls.findIndex((c) => c.method === "eth_call")).toBeLessThan(w.calls.findIndex((c) => c.method === "eth_sendTransaction"));
  });

  it("resumes a paused agent with unpause(), and switches the wallet to Hedera testnet first", async () => {
    const w = fakeWallet({ chain: "0x1" });
    const r = await runAgentTool("resume_agent", '{"agent":"dca-8"}', agentHost({ provider: w.p }).h);
    expect(w.calls.some((c) => c.method === "wallet_switchEthereumChain")).toBe(true);
    expect(w.sent()).toEqual([{ from: MY_ADDR, to: EVM["0.0.900300"], data: "0x3f4ba83a", value: "0x0", chainId: "0x128" }]);
    expect(JSON.parse(r.content).ok).toBe(true);
  });

  it("stops: kill() on the vault, then approve(vault, 0) on each token, each in the wallet", async () => {
    const w = fakeWallet();
    const { h, cards, ix } = agentHost({ provider: w.p });
    const r = await runAgentTool("stop_agent", '{"agent":"dca-7"}', h);
    expect(cards[0].sign).toBe("Sign 3 in your wallet");
    expect(w.sent().map((t) => [t.to, t.data])).toEqual([[VAULT7, "0x41c0e1b5"], [longZero("0.0.5449"), approveZero(VAULT7)], [longZero("0.0.429274"), approveZero(VAULT7)]]);
    expect(w.sent().every((t) => t.chainId === "0x128" && t.from === MY_ADDR)).toBe(true);
    // its orders topic is not one our launch relay made (an agent launched from OpenCode): no signature, said so
    const c = JSON.parse(r.content);
    expect(c.note).not.toMatch(/browser cannot post/);
    expect(c.note).toMatch(/launched from OpenCode or Claude Code.*its HCS stop order is posted from there/);
    expect(c.stopOrder).toMatchObject({ posted: false, topic: TOPIC7 });
    expect(w.signed()).toEqual([]);
    expect(ix.orders).toEqual([]);
  });

  it("LAUNCH-4: an agent launched from the browser: after kill(), the owner signs the HCS stop order and our relay posts it", async () => {
    const w = fakeWallet();
    const { h, cards, shown, ix } = agentHost({ provider: w.p, topicMemo: RELAY_MEMO });
    const r = await runAgentTool("stop_agent", '{"agent":"dca-7"}', h);
    // the card counts the signature and says what it is
    expect(cards[0].sign).toBe("Sign 4 in your wallet");
    expect(cards[0].lines.join(" ")).toMatch(new RegExp(`one signed message, not a transaction \\(no fee\\): the stop order on its orders topic ${TOPIC7}`));
    // the three transactions first, then the one EIP-191 signature
    expect(w.sent()).toHaveLength(3);
    const lastTx = w.calls.map((x) => x.method).lastIndexOf("eth_sendTransaction");
    expect(w.calls.findIndex((x) => x.method === "personal_sign")).toBeGreaterThan(lastTx);
    expect(w.signed()).toHaveLength(1);
    const msg = JSON.parse(w.signed()[0]!) as { domain: string; ordersTopic: string; order: Record<string, unknown> };
    expect(msg).toMatchObject({ domain: "fleet-order/v1", ordersTopic: TOPIC7, order: { v: 1, type: "stop", zeroAllowances: true } });
    expect(ix.orders).toHaveLength(1);
    expect(ix.orders[0]).toMatchObject({ ordersTopic: TOPIC7, message: { v: 1, type: "stop", zeroAllowances: true, ownerSig: { v: 1, signature: `0x${"11".repeat(65)}` } } });
    const c = JSON.parse(r.content);
    expect(c).toMatchObject({ ok: true, stopOrder: { posted: true, topic: TOPIC7, txId: "0.0.6001-1796440000-000000009" } });
    expect(c.note).toMatch(/stop order, signed in the visitor's wallet, was posted by our launch relay on the agent's orders topic 0\.0\.11738305: its host stops the agent at once/);
    expect(r.shown).toMatch(/stop order posted/);
    expect(shown.at(-1)).toMatch(/stop order.*success https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\.6001-1796440000-000000009/);
  });

  it("LAUNCH-4: a declined stop-order signature, or a relay that refuses, still leaves the agent stopped, and says so", async () => {
    const no = fakeWallet({ rejectSign: true });
    const d = await runAgentTool("stop_agent", '{"agent":"dca-7"}', agentHost({ provider: no.p, topicMemo: RELAY_MEMO }).h);
    expect(no.sent()).toHaveLength(3);
    const dc = JSON.parse(d.content);
    expect(dc).toMatchObject({ ok: true, stopOrder: { posted: false, declined: true } });
    expect(dc.note).toMatch(/declined to sign the stop order: the killed vault already refuses every spend/);
    const w = fakeWallet();
    const k = await runAgentTool("stop_agent", '{"agent":"dca-7"}', agentHost({ provider: w.p, topicMemo: RELAY_MEMO, relayRefuses: true }).h);
    const kc = JSON.parse(k.content);
    expect(kc).toMatchObject({ ok: true, stopOrder: { posted: false } });
    expect(kc.note).toMatch(/Our launch relay did not post the stop order \(.*did not create that orders topic.*\).*OpenCode or Claude Code/);
  });

  it("LAUNCH2-3: a killed vault without a stop order on its relay topic: the stop order is offered, one signature, no fee", async () => {
    // killed (the visitor declined the stop order's signature, or a stop before #153), allowances at 0
    const killed = (allowanceLeft: string) => ({ ...fleet.agents[0], name: "dca-k", state: "stopped", vault: "0.0.11738299", isStopped: true, ordersTopic: TOPIC7, budget: { tokens: [{ tokenId: "0.0.5449", symbol: "USDC", spentToday: "0", dailyCap: "1", maxPerOperation: "0.5", allowanceLeft }], aiSpentToday: null, topUpDailyCap: null, hbarBalance: "1" } });
    const w = fakeWallet();
    const { h, cards, ix, shown } = agentHost({ provider: w.p, topicMemo: RELAY_MEMO, agents: [killed("0")] });
    const r = await runAgentTool("stop_agent", '{"agent":"dca-k"}', h);
    expect(cards).toHaveLength(1);
    expect(cards[0].sign).toBe("Sign in your wallet");
    expect(cards[0].lines.join(" ")).toMatch(/already stopped for good\. Left to do: the stop order, so its host frees the agent now/);
    expect(cards[0].lines.join(" ")).toMatch(new RegExp(`^.*One signed message, not a transaction \\(no fee\\): the stop order on its orders topic ${TOPIC7}`));
    expect(cards[0].lines.join(" ")).not.toMatch(/transactions? on Hedera testnet/);
    expect(w.sent()).toEqual([]);
    expect(w.signed()).toHaveLength(1);
    expect(ix.orders).toHaveLength(1);
    expect(ix.orders[0]).toMatchObject({ ordersTopic: TOPIC7, message: { v: 1, type: "stop", zeroAllowances: true } });
    const c = JSON.parse(r.content);
    expect(c).toMatchObject({ ok: true, sent: [], stopOrder: { posted: true, topic: TOPIC7 } });
    expect(r.shown).toMatch(/posted the stop order of dca-k to its host/);
    expect(r.href).toBe("https://hashscan.io/testnet/transaction/0.0.6001-1796440000-000000009");
    expect(shown.at(-1)).toMatch(/stop order.*success/);

    // an allowance still open: approve(vault, 0), then the stop order
    const w2 = fakeWallet();
    const two = agentHost({ provider: w2.p, topicMemo: RELAY_MEMO, agents: [killed("4.5")] });
    expect(JSON.parse((await runAgentTool("stop_agent", '{"agent":"dca-k"}', two.h)).content)).toMatchObject({ ok: true, stopOrder: { posted: true } });
    expect(two.cards[0].sign).toBe("Sign 2 in your wallet");
    expect(w2.sent().map((t) => t.data.slice(0, 10))).toEqual([SELECTOR.approve]);
    expect(two.ix.orders).toHaveLength(1);

    // declined: nothing sent, said so, the killed vault still refuses every spend
    const no = fakeWallet({ rejectSign: true });
    const d = JSON.parse((await runAgentTool("stop_agent", '{"agent":"dca-k"}', agentHost({ provider: no.p, topicMemo: RELAY_MEMO, agents: [killed("0")] }).h)).content);
    expect(d).toMatchObject({ ok: false, stopOrder: { posted: false, declined: true } });
    expect(d.message).toMatch(/declined to sign the stop order: nothing was sent\. The killed vault already refuses every spend/);
  });

  it("LAUNCH2-3: once the stop order is on the topic, or the topic is not our relay's, nothing more is offered", async () => {
    const killed = { ...fleet.agents[0], name: "dca-k", state: "stopped", vault: "0.0.11738299", isStopped: true, ordersTopic: TOPIC7, budget: { tokens: [{ tokenId: "0.0.5449", symbol: "USDC", spentToday: "0", dailyCap: "1", maxPerOperation: "0.5", allowanceLeft: "0" }], aiSpentToday: null, topUpDailyCap: null, hbarBalance: "1" } };
    const w = fakeWallet();
    const posted = agentHost({ provider: w.p, topicMemo: RELAY_MEMO, agents: [killed], topicMessages: [{ v: 1, type: "stop", zeroAllowances: true, ownerSig: { v: 1 } }, { v: 1, type: "set-rules" }] });
    const r = JSON.parse((await runAgentTool("stop_agent", '{"agent":"dca-k"}', posted.h)).content);
    expect(r.message).toMatch(/already stopped for good and your allowances to its vault are 0, as our indexer reads them, and its stop order is on its orders topic: nothing is left to do/);
    expect(posted.cards).toEqual([]);
    const mcp = agentHost({ provider: w.p, agents: [killed] }); // a topic the MCP made (OpenCode or Claude Code)
    expect(JSON.parse((await runAgentTool("stop_agent", '{"agent":"dca-k"}', mcp.h)).content).message).toMatch(/already stopped for good.*: nothing is left to do/);
    expect(mcp.cards).toEqual([]);
    expect(w.sent()).toEqual([]);
    expect(w.signed()).toEqual([]);
    await expect(stopOrderOnTopic("not-a-topic", async () => { throw new Error("must not read"); })).resolves.toBe(false);
  });

  it("sends nothing on Skip, on a declined wallet window, and stops at a refused transaction", async () => {
    const skip = fakeWallet();
    const s = await runAgentTool("stop_agent", '{"agent":"dca-7"}', agentHost({ provider: skip.p, yes: false }).h);
    expect(skip.sent()).toEqual([]);
    expect(JSON.parse(s.content).skipped).toBe(true);
    const no = fakeWallet({ reject: true });
    const d = await runAgentTool("pause_agent", '{"agent":"dca-7"}', agentHost({ provider: no.p }).h);
    expect(JSON.parse(d.content).message).toMatch(/You declined in your wallet/);
    const rev = fakeWallet({ revert: true });
    const k = await runAgentTool("stop_agent", '{"agent":"dca-7"}', agentHost({ provider: rev.p }).h);
    expect(rev.sent()).toHaveLength(1);
    expect(JSON.parse(k.content)).toMatchObject({ ok: false });
  });

  it("refuses without a wallet, for an agent the wallet does not own, a stopped one, and a vault owned by another address", async () => {
    const w = fakeWallet();
    const none = await runAgentTool("pause_agent", '{"agent":"dca-7"}', agentHost({ wallet: null, provider: w.p }).h);
    expect(JSON.parse(none.content).message).toMatch(/No wallet is connected/);
    const theirs = await runAgentTool("pause_agent", '{"agent":"dca-5"}', agentHost({ provider: w.p }).h);
    expect(JSON.parse(theirs.content).message).toMatch(/not an agent of the connected wallet's account 0\.0\.900100.*read only/);
    const stopped = await runAgentTool("resume_agent", '{"agent":"dca-9"}', agentHost({ provider: w.p }).h);
    expect(JSON.parse(stopped.content).message).toMatch(/stopped for good/);
    const running = await runAgentTool("resume_agent", '{"agent":"dca-7"}', agentHost({ provider: w.p }).h);
    expect(JSON.parse(running.content).message).toMatch(/not paused/);
    const other = fakeWallet({ vaultOwner: "0x00000000000000000000000000000000000fffff" });
    const o = await runAgentTool("pause_agent", '{"agent":"dca-7"}', agentHost({ provider: other.p }).h);
    expect(JSON.parse(o.content).message).toMatch(/belongs to 0x0+fffff/);
    expect(w.sent()).toEqual([]);
    expect(other.sent()).toEqual([]);
  });

  it("are offered with the page's tools, and reach the agent host through runTool", async () => {
    const w = fakeWallet();
    const h = { ...host({}), agentControl: agentHost({ provider: w.p }).h };
    expect(names(h)).toEqual(expect.arrayContaining(["list_my_agents", "agent_status", "pause_agent", "resume_agent", "stop_agent"]));
    const without = await runTool("pause_agent", host({}), { trapUsed: false }, '{"agent":"dca-7"}');
    expect(without.content).toContain("not available in this chat");
    const ok = await runTool("pause_agent", h, { trapUsed: false }, '{"agent":"dca-7"}');
    expect(JSON.parse(ok.content).ok).toBe(true);
  });

  it("sendCall refuses a malformed call before any window", async () => {
    const w = fakeWallet();
    await expect(sendCall(w.p, MY_ADDR, { to: "0x12", data: "0x" })).rejects.toThrow(/not well formed/);
    expect(w.calls).toEqual([]);
  });
});

describe("the Chat page's new parts, rendered", () => {
  const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
  it("the switch is a real checkbox with the switch role, named for its skill", () => {
    const h = html(createElement(SkillSwitch, { s: VIDEO, on: true, onChange: () => {} }));
    expect(h).toContain('type="checkbox"');
    expect(h).toContain('role="switch"');
    expect(h).toContain("checked");
    expect(h).toContain("Use in chat");
    expect(h).toContain('<span class="sr-only">: video-cut</span>');
  });

  it("the skills line names the switched-on skills and links to the switches", () => {
    expect(html(createElement(SkillsLine, { skills: [TRAP, VIDEO], onOpen: () => {} }))).toContain("Skills in this chat: trapped-demo, video-cut.");
    expect(html(createElement(SkillsLine, { skills: [], onOpen: () => {} }))).toContain("Skills in this chat: none.");
    expect(html(createElement(SkillsLine, { skills: [], onOpen: () => {} }))).toContain('href="#mk-services-h"');
  });

  it("the confirm card shows its two choices, then the choice made", () => {
    const c = { key: 1, title: "Pause dca-7 (Smart DCA+)", lines: ["dca-7 stops spending at once."], ok: "Sign in your wallet", skip: "Skip" };
    const open = html(createElement(ConfirmCard, { c, decided: undefined, onDecide: () => {} }));
    expect(open).toContain("Sign in your wallet</button>");
    expect(open).toContain("Skip</button>");
    expect(html(createElement(ConfirmCard, { c, decided: "skip", onDecide: () => {} }))).toContain("Skipped: nothing was done");
  });

  it("the wallet chip: connect, wrong network, connected with its account, no wallet", () => {
    const f = () => {};
    const chip = (view: Parameters<typeof WalletChip>[0]["view"]) => html(createElement(WalletChip, { view, onConnect: f, onSwitch: f, onDisconnect: f }));
    expect(chip({ state: "idle" })).toContain("Connect wallet");
    expect(chip({ state: "wrong-chain", address: MY_ADDR, account: ME, reading: false, accountFailed: false })).toContain("Switch to Hedera testnet");
    const on = chip({ state: "connected", address: MY_ADDR, account: ME, reading: false, accountFailed: false });
    expect(on).toContain(`/account/${ME}`);
    expect(on).toContain("Disconnect");
    expect(chip({ state: "none" })).toContain("read only");
  });
});
