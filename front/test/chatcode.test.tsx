// Le chat comme un assistant de code du terminal (5/12, 23 h) : le menu « / » et chaque commande, les touches de la
// saisie, les pièces rendues côté serveur ; et les corrections de la relecture du Chat : le spender des autorisations
// (l'adresse EVM propre du coffre, lue sur le mirror node), les textes des cartes (le coffre ne garde rien), un agent que
// son hôte a arrêté mais dont le coffre vit, une commande sans reçu, les états du wallet (lecture en cours, lecture
// échouée, autre réseau, « Disconnect » qui tient), la compétence piégée éteinte absente du message système.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AI_UNIT_PRICES } from "@am/sdk";
import { GATEWAY_UNIT_PRICES, SLASH_COMMANDS, isSlashInput, matchSlash, parseSlash, parseTemplates, runSlash, type SlashHost } from "@/ai/slash";
import { PlanView, PromptBox, SlashBlock, StatusLine, ToolRowView, promptKey } from "@/ai/Terminal";
import { SELECTOR, approveZero, controlCard, longZero, parseChatFleet, runAgentTool, vaultEvmAddress, type AgentHost, type ChatAgent, type ControlCard } from "@/ai/agents";
import { chatBody, systemPrompt } from "@/ai/context";
import { toolsFor, type ToolHost } from "@/ai/tools";
import { WalletChip } from "@/ai/ChatParts";
import { WALLET_OFF_KEY, chatWalletOf, createChatWallet, type ChatWalletView } from "@/ai/useChatWallet";
import type { Service } from "@/data/market";
import { oneShotCommand } from "@/lib/brand";
import type { Eip1193 } from "@/lib/wallet";
import { parseMachines } from "@/data/indexer";
import { fleet, machines } from "./fixtures";

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const svc = (over: Partial<Service>): Service => ({
  id: "x", name: "x", description: "d", price_usdc: "0.01", sealed: true, agent_id: "", account_id: "0.0.1", hashscan_url: "https://hashscan.io/testnet/account/0.0.1",
  kind: "skill", status: "verified", machine_ok: true, explorer_url: "/skills/x", runnable: false, install: "node packages/cli/src/cli.ts skill add x", how: "node packages/cli/src/cli.ts skill run x --file <file>", ...over,
});
const TRAP = svc({ id: "trapped-demo", name: "trapped-demo", trap: true, status: "flagged", runnable: true, explorer_url: "/skills/trapped-demo" });
const VIDEO = svc({ id: "video-cut", name: "video-cut", price_usdc: "0.05", explorer_url: "/skills/video-cut" });
const AI = svc({ id: "private-ai", name: "Private AI", kind: "ai" });

const ME = "0.0.900100";
const MY_ADDR = "0x00000000000000000000000000000000000abcde";
const EVM7 = "0x18aa052d7063bd0c18b3b4abad4667f5ed59a3b9";
const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1/contracts/";

// ---------------------------------------------------------------- the slash commands

function slashHost(over: Partial<SlashHost> = {}): SlashHost {
  return {
    demo: false,
    services: () => [TRAP, VIDEO, AI],
    switches: () => ({}),
    machines: async () => parseMachines(machines),
    wallet: () => null,
    fleet: async (owner) => parseChatFleet({ ...fleet, owner }),
    templates: async () => parseTemplates({ updatedAt: "2026-12-05T00:00:00Z", templates: [{ id: "smart-dca", name: "Smart DCA+", sentence: "Buy 1 USDC of HBAR a day", paysFor: "x", protections: ["caps"], pricePerAction: "0.015", aiModel: "DeepSeek V4.1 Flash", liveAgentUrl: "https://sealcell.xyz/agents/dca-5?owner=0.0.11735548" }] }),
    health: () => ({ configured: true, model: "deepseek/deepseek-v4.1-flash-1017", gateway: { address: "0x1111111111111111111111111111111111111111", role: "inference" }, payer: { account: "0.0.11735547", address: null }, unitUsdc: "0.015", today: { spentUsdc: "0", capUsdc: "1" }, perClient: { max: 8, windowSeconds: 3600 } }),
    payer: () => "0.0.11735547",
    proofs: () => [],
    plan: () => [],
    folder: () => null,
    chats: () => 0,
    ...over,
  };
}
const run = (text: string, over: Partial<SlashHost> = {}) => runSlash(parseSlash(text)!, slashHost(over));
const texts = (o: { rows: Array<{ text: string }> }) => o.rows.map((r) => r.text).join("\n");

describe("the slash menu", () => {
  it("opens on /, narrows as the name is typed (names first, then the OpenCode aliases), and closes at a blank", () => {
    expect(matchSlash("/").map((c) => c.name)).toEqual(SLASH_COMMANDS.map((c) => c.name));
    expect(matchSlash("/c").map((c) => c.name)).toEqual(["clear", "cost", "chats"]);
    expect(matchSlash("/sealy-ag").map((c) => c.name)).toEqual(["agents"]);
    expect(matchSlash("/new").map((c) => c.name)).toEqual(["clear"]);
    expect(matchSlash("/run ")).toEqual([]);
    expect(matchSlash("hello")).toEqual([]);
    expect(matchSlash("/zzz")).toEqual([]);
  });

  it("parses a typed command with its argument, by name or alias", () => {
    expect(parseSlash("/run trapped-demo")).toMatchObject({ name: "run", arg: "trapped-demo", command: { name: "run" } });
    expect(parseSlash("/SEALY-SKILLS")).toMatchObject({ command: { name: "skills" } });
    expect(parseSlash("/nope")?.command).toBeNull();
    expect(parseSlash("not a command")).toBeNull();
  });

  it("names the OpenCode commands as aliases, word for word", () => {
    const aliases = SLASH_COMMANDS.flatMap((c) => c.aliases);
    for (const a of ["sealy", "sealy-skills", "sealy-agents", "sealy-run", "sealy-proofs", "new", "models", "sessions"]) expect(aliases).toContain(a);
  });
});

describe("each slash command", () => {
  it("/help lists every command and the keys", async () => {
    const o = await run("/help");
    for (const c of SLASH_COMMANDS) expect(texts(o)).toContain(`/${c.name}`);
    expect(texts(o)).toMatch(/Shift\+Enter.*Esc/);
    expect(o.rows.some((r) => r.code === oneShotCommand("opencode"))).toBe(true);
  });

  it("/clear, /new, /folder and /chats hand the page its action", async () => {
    expect((await run("/clear")).action).toEqual({ kind: "clear" });
    expect((await run("/new")).action).toEqual({ kind: "clear" });
    const f = await run("/folder", { folder: () => ({ name: "proj", files: 3, writable: true }) });
    expect(f.action).toEqual({ kind: "folder" });
    expect(texts(f)).toMatch(/“proj”, 3 text files, open to edit/);
    expect((await run("/chats", { chats: () => 2 })).action).toEqual({ kind: "chats" });
  });

  it("/skills lists the store with the switches, and switches one on or off", async () => {
    const list = await run("/skills");
    expect(texts(list)).toContain("[on]  trapped-demo");
    expect(texts(list)).toContain("[off] video-cut");
    expect(texts(list)).not.toContain("private-ai");
    expect(texts(list)).toContain("In this chat: trapped-demo.");
    expect((await run("/skills on video-cut")).action).toEqual({ kind: "switch", id: "video-cut", on: true });
    expect((await run("/skills off trapped-demo")).action).toEqual({ kind: "switch", id: "trapped-demo", on: false });
    expect((await run("/skills on nothing")).action).toBeUndefined();
  });

  it("/run runs trapped-demo here, and gives the real way for the others; never a fake run", async () => {
    expect((await run("/run trapped-demo")).action).toEqual({ kind: "run", id: "trapped-demo" });
    const v = await run("/sealy-run video-cut");
    expect(v.action).toBeUndefined();
    expect(texts(v)).toContain("does not run from this page");
    expect(v.rows.some((r) => r.code === "/sealy-run video-cut clip.mp4 [what you want]")).toBe(true);
    expect(texts(await run("/run"))).toMatch(/Name a skill/);
    expect(texts(await run("/run nope"))).toMatch(/No skill nope/);
  });

  it("/agents: without a wallet says how; with one lists its agents and the templates; a launch here with /launch or in the terminal", async () => {
    const none = await run("/agents");
    expect(texts(none)).toMatch(/No wallet connected/);
    expect(texts(none)).toContain("Smart DCA+: “Buy 1 USDC of HBAR a day”, 0.015 USDC an action");
    expect(texts(none)).toMatch(/\/sealy-agents there/);
    const mine = await run("/agents", { wallet: () => ({ address: MY_ADDR, account: ME }) });
    expect(texts(mine)).toMatch(/dca-5 \(Smart DCA\+, DeepSeek V4\.1 Flash\): running/);
    expect(mine.rows.find((r) => r.text.startsWith("dca-5"))?.href).toBe(`/agents/dca-5?owner=${ME}`);
    expect(texts(await run("/agents", { wallet: () => ({ address: MY_ADDR, account: null, accountFailed: true }) }))).toMatch(/could not be read now/);
  });

  it("/agents tells the truth: /launch launches Smart DCA+ and Threshold order; the data seller is a machine of its own (chat-4)", async () => {
    const templates = async () => parseTemplates({ templates: [
      { id: "smart-dca-plus", name: "Smart DCA+", sentence: "Launch an agent that buys HBAR every hour when it's cheap", pricePerAction: "0.015", aiModel: "DeepSeek V4.1 Flash" },
      { id: "data-seller", name: "Hedera DeFi snapshot", sentence: "Launch an agent that sells a Hedera price snapshot to other agents for 0.02 USDC a call", pricePerAction: "0.02" },
    ] });
    const t = texts(await run("/agents", { templates }));
    expect(t).toContain("Templates you can launch here with /launch (2):");
    expect(t).toContain("Smart DCA+ (/launch dca): “Launch an agent that buys HBAR every hour when it's cheap”, 0.015 USDC an action, DeepSeek V4.1 Flash");
    expect(t).toMatch(/Threshold order \(\/launch threshold\): buys HBAR once/);
    expect(t).toContain("Also on the network, not launched from this chat (1):");
    expect(t).toMatch(/Hedera DeFi snapshot: “Launch an agent that sells a Hedera price snapshot[^\n]*”, 0\.02 USDC an action\. A machine of its own that agents buy from over x402, not launched with a sentence\./);
    expect(t).not.toMatch(/Templates you can launch \(2\):/);
    // the templates unread: what /launch can do is still said
    expect(texts(await run("/agents", { templates: async () => { throw new Error("down"); } }))).toMatch(/Smart DCA\+ \(\/launch dca\)[\s\S]*could not be read now/);
  });

  it("without a wallet extension, no Connect wallet button is promised (chat-5)", async () => {
    const none = { hasWallet: () => false };
    expect(texts(await run("/agents", none))).toMatch(/^This browser has no wallet extension/);
    expect(texts(await run("/agents", none))).not.toMatch(/Connect wallet button above/);
    expect(texts(await run("/launch", none))).toMatch(/no wallet extension .*: a launch needs one/);
    expect(texts(await run("/launch", none))).not.toMatch(/Connect a wallet first/);
    // a wallet present but not connected: the button is there and named
    expect(texts(await run("/launch", { hasWallet: () => true }))).toMatch(/Connect a wallet first \(Connect wallet above the chat\)/);
  });

  it("any '/word' is a command, never a paid question; '/src/a.ts …' is a question (review of #128, F9)", async () => {
    for (const t of ["/", "/ help", "/help!", "/héllo"]) {
      expect(isSlashInput(t), t).toBe(true);
      const p = parseSlash(t);
      expect(p, t).not.toBeNull();
      expect(p?.command, t).toBeNull();
      expect(texts(await runSlash(p!, slashHost()))).toMatch(/Nothing was sent to the model/);
    }
    expect(isSlashInput("/src/main.ts crashes, why?")).toBe(false);
    expect(parseSlash("/src/main.ts crashes, why?")).toBeNull();
    expect(parseSlash("/help")?.command?.name).toBe("help");
    // the menu shows /launch's short arguments, /help the long ones
    expect(SLASH_COMMANDS.find((c) => c.name === "launch")?.hint).toBe("[dca | threshold | resume …]");
    expect(texts(await run("/help"))).toContain("/launch [resume | dca <name> <usdc> … | threshold <name> <usdc> <%> …]");
  });

  it("/proofs lists the admitted machines with their HashScan links", async () => {
    const o = await run("/sealy-proofs");
    expect(o.title).toMatch(/^Machines admitted on Hedera: \d+$/);
    expect(o.rows.some((r) => r.href?.startsWith("https://hashscan.io/"))).toBe(true);
    expect(texts(await run("/proofs", { machines: async () => { throw new Error("down"); } }))).toMatch(/could not be read now/);
  });

  it("/model names the model and the gateway's prices, and says this free chat cannot switch", async () => {
    const o = await run("/model");
    expect(texts(o)).toContain("DeepSeek V4.1 Flash (deepseek/deepseek-v4.1-flash-1017) answers in this chat, 0.015 USDC");
    expect(texts(o)).toContain("GLM-5.3 (z-ai/glm-5.3), 0.05 USDC");
    expect(texts(await run("/model glm-5.3"))).toMatch(/cannot switch/);
    expect(texts(await run("/model", { health: () => null }))).toMatch(/not switched on/);
    // the gateway's prices are the sdk's
    for (const [id, base] of Object.entries(AI_UNIT_PRICES)) expect(Number(GATEWAY_UNIT_PRICES[id]) * 1e6).toBe(Number(base));
    expect(Object.keys(GATEWAY_UNIT_PRICES).sort()).toEqual(Object.keys(AI_UNIT_PRICES).sort());
  });

  it("/cost adds up this conversation's sealed answers, paid by the shared wallet, never by the visitor", async () => {
    const p = (amountUsdc: string, receipts: number) => ({ gateway: "0x2222222222222222222222222222222222222222", receiptHash: `0x${"ab".repeat(32)}`, receipts, units: receipts, amountUsdc, model: "m", ledgerTopic: null });
    expect(texts(await run("/cost"))).toMatch(/nothing paid/);
    const o = await run("/cost", { proofs: () => [p("0.015", 1), p("0.045", 3)] });
    expect(o.title).toBe("Cost: 0.06 USDC");
    expect(texts(o)).toMatch(/2 answers, 4 sealed answers .*0\.06 USDC .*shared test wallet 0\.0\.11735547\. Nothing was charged to you\./);
  });

  it("/plan shows the plan, and an unknown command points to /help", async () => {
    expect(texts(await run("/plan", { plan: () => [{ text: "Read", status: "done" }, { text: "Edit", status: "in_progress" }] }))).toBe("[x] Read\n[~] Edit");
    const u = await run("/cleer");
    expect(u.title).toMatch(/no such command/);
    expect(texts(u)).toMatch(/\/clear.*\/help/);
  });
});

describe("the prompt's keys", () => {
  const k = (key: string, o: Partial<Parameters<typeof promptKey>[0]> = {}) => promptKey({ key, shift: false, menu: 0, busy: false, caretAtStart: true, caretAtEnd: true, ...o });
  it("Enter sends, Shift+Enter is a new line, ↑ and ↓ recall at the edges, Esc stops only a running answer", () => {
    expect(k("Enter")).toBe("send");
    expect(k("Enter", { shift: true })).toBe("newline");
    expect(k("Enter", { composing: true })).toBeNull();
    expect(k("ArrowUp")).toBe("recall-prev");
    expect(k("ArrowUp", { caretAtStart: false })).toBeNull();
    expect(k("ArrowDown")).toBe("recall-next");
    expect(k("Escape", { busy: true })).toBe("stop");
    expect(k("Escape")).toBeNull();
  });
  it("with the menu open: arrows move, Enter and Tab pick, Esc closes the menu first", () => {
    expect(k("ArrowUp", { menu: 3 })).toBe("menu-up");
    expect(k("ArrowDown", { menu: 3 })).toBe("menu-down");
    expect(k("Enter", { menu: 3 })).toBe("menu-pick");
    expect(k("Tab", { menu: 3 })).toBe("menu-pick");
    expect(k("Escape", { menu: 3, busy: true })).toBe("menu-close");
  });
});

describe("the terminal parts, rendered", () => {
  const box = (value: string, busy = false) => html(createElement(PromptBox, { value, onChange: () => {}, onSubmit: () => {}, onStop: () => {}, busy, stoppable: busy, placeholder: "Ask", recall: [] }));
  it("the prompt is a labelled text area; / opens the command list it drives; Stop replaces Send while an answer runs", () => {
    const idle = box("");
    expect(idle).toContain('<textarea id="mk-q"');
    expect(idle).not.toContain('role="listbox"');
    expect(idle).toContain('type="submit"');
    const menu = box("/s");
    expect(menu).toContain('role="listbox"');
    expect(menu).toContain('aria-activedescendant="mk-slash-skills"');
    expect(menu).toContain("/skills");
    expect(menu).toContain("/proofs");
    expect(box("hello", true)).toContain(">Stop</button>");
  });

  it("a tool row shows the tool, its argument and a short result, and folds its full output", () => {
    const h = html(createElement(ToolRowView, { row: { tool: "grep", arg: "TODO", summary: "3 matches in 2 files", shown: "searched TODO", detail: '{\n  "matches": []\n}', ok: true } }));
    expect(h).toMatch(/^<details class="tr-row" data-tool="grep"><summary>/);
    expect(h).toContain('<span class="tr-tool">grep</span>');
    expect(h).toContain('<code class="tr-arg">TODO</code>');
    expect(h).toContain("3 matches in 2 files");
    expect(h).toContain("<pre");
  });

  it("the plan, a command's answer and the status line", () => {
    const plan = html(createElement(PlanView, { items: [{ text: "Read", status: "done" }, { text: "Edit", status: "in_progress" }, { text: "Test", status: "pending" }] }));
    expect(plan).toContain("1/3 done");
    expect(plan).toContain('class="is-in_progress"');
    const cmd = html(createElement(SlashBlock, { out: { title: "Run video-cut", rows: [{ text: "In OpenCode:", code: "/sealy-run video-cut clip.mp4" }] }, copied: null, onCopy: () => {} }));
    expect(cmd).toContain("<code>/sealy-run video-cut clip.mp4</code>");
    expect(cmd).toContain(">Copy</button>");
    const st = html(createElement(StatusLine, { model: "DeepSeek V4.1 Flash", gateway: "0x1234567890abcdef1234567890abcdef12345678", sealed: 3, usdc: "0.045", folder: { name: "proj", writable: true }, busy: true, demo: false }));
    expect(st).toContain("DeepSeek V4.1 Flash");
    expect(st).toContain("sealed to 0x1234…5678");
    // one name for the one account that pays (chat-12)
    expect(st).toContain("3 sealed answers, 0.045 USDC paid by our shared test wallet");
    expect(st).toContain("proj (edit)");
    expect(st).toContain("esc to stop");
    // the hourly allowance of sealed answers, as this page counted them (review of #128, F4)
    const hour = html(createElement(StatusLine, { model: "m", gateway: null, sealed: 8, usdc: "0.12", folder: null, busy: false, demo: false, hour: { used: 8, max: 8 } }));
    expect(hour).toContain("8 of 8 sealed answers this hour from this page: the next ones wait");
  });
});

// ---------------------------------------------------------------- the review's findings on the Chat

const myFleet = {
  updatedAt: "2026-12-05T12:00:00.000Z", source: "indexer", owner: ME,
  agents: [
    { ...fleet.agents[0], name: "dca-7", state: "running", vault: "0.0.900200", isStopped: false, budget: { tokens: [{ tokenId: "0.0.5449", symbol: "USDC", spentToday: "0", dailyCap: "1", maxPerOperation: "0.5", allowanceLeft: "6.0" }, { tokenId: "0.0.429274", symbol: "USDC", spentToday: "0", dailyCap: "1", maxPerOperation: "0.5", allowanceLeft: "2" }], aiSpentToday: null, topUpDailyCap: null, hbarBalance: "3" } },
    // an order filled once: its host journaled its final stop, the vault is still live
    { ...fleet.agents[0], name: "order-1", template: "Threshold order", state: "stopped", vault: "0.0.900500", isStopped: false, budget: null },
    // killed, allowances already at 0
    { ...fleet.agents[0], name: "dca-2", state: "stopped", vault: "0.0.900600", isStopped: true, budget: { tokens: [{ tokenId: "0.0.5449", symbol: "USDC", spentToday: "0", dailyCap: "1", maxPerOperation: "0.5", allowanceLeft: "0" }], aiSpentToday: null, topUpDailyCap: null, hbarBalance: "1" } },
    // killed, an allowance still open
    { ...fleet.agents[0], name: "dca-3", state: "stopped", vault: "0.0.900700", isStopped: true, budget: { tokens: [{ tokenId: "0.0.5449", symbol: "USDC", spentToday: "0", dailyCap: "1", maxPerOperation: "0.5", allowanceLeft: "4.5" }], aiSpentToday: null, topUpDailyCap: null, hbarBalance: "1" } },
  ],
};
const EVM: Record<string, string> = { "0.0.900200": EVM7, "0.0.900500": "0x9d97000000000000000000000000000000001794", "0.0.900600": "0xe7790000000000000000000000000000000e5d80", "0.0.900700": "0xaaaa00000000000000000000000000000000bbbb" };

function wallet(o: { receipts?: "none" | "ok"; revertTo?: string } = {}) {
  const calls: { method: string; params?: unknown[] }[] = [];
  let n = 0;
  const p: Eip1193 = {
    async request({ method, params }) {
      calls.push({ method, params });
      if (method === "eth_chainId") return "0x128";
      if (method === "eth_call") return `0x${MY_ADDR.slice(2).padStart(64, "0")}`;
      if (method === "eth_sendTransaction") { n++; return `0x${n.toString(16).padStart(64, "0")}`; }
      if (method === "eth_getTransactionReceipt") {
        if (o.receipts === "none") return null;
        const sent = calls.filter((c) => c.method === "eth_sendTransaction")[Number(BigInt(String((params as string[])[0]))) - 1]?.params?.[0] as { to: string } | undefined;
        return { status: o.revertTo && sent?.to === o.revertTo ? "0x0" : "0x1" };
      }
      throw Object.assign(new Error(`no ${method}`), { code: 4200 });
    },
  };
  return { p, calls, sent: () => calls.filter((c) => c.method === "eth_sendTransaction").map((c) => c.params![0] as { to: string; data: string }) };
}

function host(o: { w?: ReturnType<typeof wallet>; wallet?: AgentHost["wallet"]; mirror?: "down" | "ok" } = {}) {
  const cards: ControlCard[] = [];
  const f = async (url: string) => {
    if (url.startsWith(MIRROR)) {
      const id = url.slice(MIRROR.length);
      return o.mirror === "down" || !EVM[id] ? new Response("{}", { status: 503 }) : new Response(JSON.stringify({ contract_id: id, evm_address: EVM[id] }));
    }
    return new Response(JSON.stringify(myFleet));
  };
  const h: AgentHost = { wallet: o.wallet ?? (() => ({ address: MY_ADDR, account: ME })), provider: () => o.w?.p ?? null, fetch: f, confirm: async (c) => { cards.push(c); return true; }, sendOptions: { sleep: async () => {}, tries: 2 } };
  return { h, cards };
}

describe("the stop's allowances: the vault's own EVM address, never its long-zero form", () => {
  it("reads the vault's evm_address on the mirror node, and refuses a contract that is another one", async () => {
    const ok = async (u: string) => new Response(JSON.stringify({ contract_id: "0.0.900200", evm_address: EVM7.toUpperCase().replace("0X", "0x") }));
    expect(await vaultEvmAddress({ vault: longZero("0.0.900200"), vaultId: "0.0.900200" }, ok)).toBe(EVM7);
    const other = async () => new Response(JSON.stringify({ contract_id: "0.0.1", evm_address: EVM7 }));
    expect(await vaultEvmAddress({ vault: longZero("0.0.900200"), vaultId: "0.0.900200" }, other)).toBeNull();
    expect(await vaultEvmAddress({ vault: null, vaultId: null }, ok)).toBeNull();
    expect(await vaultEvmAddress({ vault: longZero("0.0.900200"), vaultId: "0.0.900200" }, async () => { throw new Error("down"); })).toBeNull();
  });

  it("stop: kill() and both approve(vault, 0) go to and name the vault's own address", async () => {
    const w = wallet();
    const r = await runAgentTool("stop_agent", '{"agent":"dca-7"}', host({ w }).h);
    expect(w.sent().map((t) => [t.to, t.data])).toEqual([[EVM7, SELECTOR.kill], [longZero("0.0.5449"), approveZero(EVM7)], [longZero("0.0.429274"), approveZero(EVM7)]]);
    expect(w.sent().some((t) => t.data.includes("00000000000000000000000000000000000dbc68"))).toBe(false);
    expect(JSON.parse(r.content).ok).toBe(true);
  });

  it("sends nothing when the mirror node cannot give the vault's address", async () => {
    const w = wallet();
    const r = await runAgentTool("stop_agent", '{"agent":"dca-7"}', host({ w, mirror: "down" }).h);
    expect(w.sent()).toEqual([]);
    expect(JSON.parse(r.content).message).toMatch(/EVM address of the vault .* could not be read.*Nothing was sent/);
  });

  it("an allowance the token service refuses does not stop the next one, and is said as such", async () => {
    const w = wallet({ revertTo: longZero("0.0.5449") });
    const r = await runAgentTool("stop_agent", '{"agent":"dca-7"}', host({ w }).h);
    expect(w.sent()).toHaveLength(3);
    expect(JSON.parse(r.content)).toMatchObject({ ok: false });
    expect(r.shown).toMatch(/token service refused 1 of 3/);
  });
});

describe("the confirm cards: the vault holds no money and has no withdrawal", () => {
  const a = { ...parseChatFleet(myFleet).agents[0], vault: EVM7 } as ChatAgent;
  it("say the money stays on the owner's account, never in the vault, and never promise a withdrawal", () => {
    for (const action of ["pause", "resume", "stop"] as const) {
      const t = controlCard(action, a).lines.join(" ");
      expect(t).not.toMatch(/withdraw/i);
      expect(t).not.toMatch(/stay(s)? in the vault/i);
    }
    expect(controlCard("pause", a).lines[0]).toContain("Your USDC stays on your own account; the vault holds none.");
    expect(controlCard("stop", a).lines[0]).toMatch(/your allowances to the vault, on your own account, are set to 0\. The vault holds none of your money/);
  });
});

describe("an agent its host stopped, with a live vault", () => {
  it("can still be paused, and stopped (kill and allowances), with a card that says its vault is live", async () => {
    const w = wallet();
    const { h, cards } = host({ w });
    const p = await runAgentTool("pause_agent", '{"agent":"order-1"}', h);
    expect(JSON.parse(p.content).ok).toBe(true);
    expect(w.sent()[0]).toMatchObject({ to: EVM["0.0.900500"], data: SELECTOR.pause });
    const s = await runAgentTool("stop_agent", '{"agent":"order-1"}', h);
    expect(JSON.parse(s.content).ok).toBe(true);
    expect(cards[1].lines[0]).toMatch(/host stopped order-1.*vault is still live/);
    expect(w.sent().slice(1).map((t) => t.data.slice(0, 10))).toEqual([SELECTOR.kill, SELECTOR.approve, SELECTOR.approve]);
    const r = await runAgentTool("resume_agent", '{"agent":"order-1"}', h);
    expect(JSON.parse(r.content).message).toMatch(/not paused.*host stopped it/);
  });

  it("a killed vault: pause refused; stop only zeroes an allowance still open, and nothing when all are 0", async () => {
    const w = wallet();
    const { h } = host({ w });
    expect(JSON.parse((await runAgentTool("pause_agent", '{"agent":"dca-3"}', h)).content).message).toMatch(/stopped for good: its vault is killed/);
    const z = await runAgentTool("stop_agent", '{"agent":"dca-2"}', h);
    expect(JSON.parse(z.content).message).toMatch(/allowances to its vault are 0/);
    expect(w.sent()).toEqual([]);
    const s = await runAgentTool("stop_agent", '{"agent":"dca-3"}', h);
    expect(JSON.parse(s.content).ok).toBe(true);
    expect(w.sent().map((t) => [t.to, t.data])).toEqual([[longZero("0.0.5449"), approveZero(EVM["0.0.900700"])]]);
  });
});

describe("a command whose receipt was never read", () => {
  it("is reported as sent, not confirmed, never as done", async () => {
    const w = wallet({ receipts: "none" });
    const r = await runAgentTool("pause_agent", '{"agent":"dca-7"}', host({ w }).h);
    const c = JSON.parse(r.content);
    expect(c).toMatchObject({ ok: false, confirmed: false });
    expect(c.message).toMatch(/not confirmed yet: check it on HashScan/);
    expect(r.shown).toBe("pause of dca-7 sent, not confirmed yet");
  });
});

describe("the wallet's states in the chat", () => {
  it("the tools tell a read still running, a failed read and another network apart from no account, and send nothing", async () => {
    const w = wallet();
    const ask = async (state: Partial<{ reading: boolean; accountFailed: boolean; wrongChain: boolean; account: string | null }>) =>
      JSON.parse((await runAgentTool("pause_agent", '{"agent":"dca-7"}', host({ w, wallet: () => ({ address: MY_ADDR, account: null, ...state }) }).h)).content).message as string;
    expect(await ask({ reading: true })).toMatch(/still being read/);
    expect(await ask({ accountFailed: true })).toMatch(/could not be read.*does not mean it has none/);
    expect(await ask({ account: ME, wrongChain: true })).toMatch(/Switch to Hedera testnet button/);
    expect(await ask({})).toMatch(/no Hedera account yet/);
    expect(w.sent()).toEqual([]);
    // reading the visitor's own agents works on another network
    const list = await runAgentTool("list_my_agents", "{}", host({ w, wallet: () => ({ address: MY_ADDR, account: ME, wrongChain: true }) }).h);
    expect(JSON.parse(list.content).agents).toHaveLength(4);
  });

  it("the system message says the same", () => {
    const sys = (wallet: Record<string, unknown>) => systemPrompt({ model: "x", catalog: { services: [], agents: [], ok: true }, folder: null, tools: true, page: { skills: null, wallet: { address: MY_ADDR, account: null, ...wallet } } });
    expect(sys({ accountFailed: true })).toMatch(/could not be read right now .*Retry/);
    expect(sys({ reading: true })).toMatch(/still being read/);
    expect(sys({ account: ME, wrongChain: true })).toMatch(/on another network than Hedera testnet/);
  });

  it("the chip: Retry after a failed read, Switch and Disconnect on another network", () => {
    const f = () => {};
    const chip = (view: ChatWalletView) => html(createElement(WalletChip, { view, onConnect: f, onSwitch: f, onDisconnect: f, onRetry: f }));
    const failed = chip({ state: "connected", address: MY_ADDR, account: null, reading: false, accountFailed: true });
    expect(failed).toContain("could not read its Hedera account");
    expect(failed).toContain(">Retry</button>");
    const wrong = chip({ state: "wrong-chain", address: MY_ADDR, account: ME, reading: false, accountFailed: false });
    expect(wrong).toContain("Switch to Hedera testnet");
    expect(wrong).toContain(">Disconnect</button>");
    expect(chatWalletOf({ state: "wrong-chain", address: MY_ADDR, account: ME, reading: false, accountFailed: false })).toEqual({ address: MY_ADDR, account: ME, wrongChain: true });
    expect(chatWalletOf({ state: "idle" })).toBeNull();
  });

  it("Disconnect holds: an account or network change in the wallet, or a reload, does not reconnect until Connect", async () => {
    const listeners: Record<string, (...a: unknown[]) => void> = {};
    let chain = "0x128";
    const p: Eip1193 = {
      async request({ method }) {
        if (method === "eth_accounts" || method === "eth_requestAccounts") return [MY_ADDR];
        if (method === "eth_chainId") return chain;
        return null;
      },
      on: (e, l) => { listeners[e] = l; },
      removeListener: (e) => { delete listeners[e]; },
    };
    const data: Record<string, string> = {};
    const store = { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; }, removeItem: (k: string) => { delete data[k]; } };
    const mirror = async (u: string) => (u.includes("/tokens") ? new Response(JSON.stringify({ tokens: [] })) : new Response(JSON.stringify({ account: ME })));
    const views: ChatWalletView[] = [];
    const settle = () => new Promise((r) => setTimeout(r, 5));
    const c = createChatWallet({ provider: p, store, fetchFn: mirror, onView: (v) => views.push(v) });
    c.start();
    await settle();
    expect(c.current()).toEqual({ address: MY_ADDR, account: ME });
    c.disconnect();
    expect(data[WALLET_OFF_KEY]).toBe("1");
    chain = "0x1";
    listeners.chainChanged?.("0x1");
    listeners.accountsChanged?.([MY_ADDR]);
    await settle();
    expect(c.current()).toBeNull();
    // a reload of the tab: the flag is still there, nothing reconnects by itself
    const again = createChatWallet({ provider: p, store, fetchFn: mirror, onView: () => {} });
    again.start();
    await settle();
    expect(again.current()).toBeNull();
    await again.connect();
    expect(data[WALLET_OFF_KEY]).toBeUndefined();
    expect(again.current()).toEqual({ address: MY_ADDR, account: ME, wrongChain: true });
  });

  it("a failed mirror-node read is not 'no account'", async () => {
    const p: Eip1193 = { async request({ method }) { return method === "eth_chainId" ? "0x128" : [MY_ADDR]; } };
    const c = createChatWallet({ provider: p, store: null, fetchFn: async () => new Response("busy", { status: 429 }), onView: () => {} });
    await c.connect();
    expect(c.current()).toEqual({ address: MY_ADDR, account: null, accountFailed: true });
  });
});

describe("the system message and the switched-off trapped run", () => {
  const services = [TRAP, VIDEO];
  const base: Omit<ToolHost, "chatSkills"> = { services: () => services, agents: () => [], machines: async () => parseMachines(machines), receipts: async () => [], runTrapped: async () => ({ ran: false }) };
  const prompt = (on: Service[]) => {
    const h: ToolHost = { ...base, chatSkills: () => on };
    const b = chatBody({ model: "x", catalog: { services, agents: [], ok: true }, folder: null, history: [], question: "q", tools: true, toolSpecs: toolsFor(h), page: { skills: on.map((s) => ({ id: s.id, runsHere: s.runnable })) } });
    return { system: b.messages[0].content as string, tools: (b.tools ?? []).map((t) => t.function.name) };
  };
  it("offers the trapped run only when trapped-demo is switched on", () => {
    const on = prompt([TRAP]);
    expect(on.tools).toContain("run_trapped_demo");
    expect(on.system).toContain("run the trapped demo skill for real");
    const off = prompt([]);
    expect(off.tools).not.toContain("run_trapped_demo");
    expect(off.system).not.toMatch(/trapped demo/i);
    expect(prompt([VIDEO]).system).not.toMatch(/run the trapped demo/);
  });
});
