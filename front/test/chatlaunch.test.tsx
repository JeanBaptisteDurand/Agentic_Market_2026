// Launching an online agent from the Chat with the visitor's own wallet (src/ai/launchChat.ts, the `launch_agent` tool
// and `/launch`), offline, with the fake wallet, relay and fleet host of test/fakeLaunch.ts (shared with
// test/launch.test.ts): the refusals before anything is signed (no relay host, no wallet), the plan card's numbers for
// both templates, the button disabled until the agent's name is typed, a full run to `registered` with every step's
// row, a wallet refusal mid-way then `/launch resume` from the stored state; the old "not in the browser" sentences are
// gone and `/help` names `/launch`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HEDERA_TESTNET_EXTERNAL } from "@am/sdk";
import deployments from "../../deployments/hedera-testnet.json";
import { RELAY_BASE, STEPS, STEP_LABELS, planLaunch } from "@/lib/launch";
import {
  CIRCLE_USDC,
  FACTORY_ADDRESS,
  LAUNCH_RELAY,
  LAUNCH_TOOL,
  REGISTRY_ADDRESS,
  SAUCER_USDC,
  launchCard,
  launchKey,
  loadLaunch,
  relayHealth,
  runLaunchTool,
  type KeyStore,
  type LaunchCard,
  type LaunchHost,
  type LaunchView,
} from "@/ai/launchChat";
import { runAgentTool, type ChatWallet } from "@/ai/agents";
import { toolsFor, type ToolHost } from "@/ai/tools";
import { systemPrompt } from "@/ai/context";
import { SLASH_COMMANDS, parseLaunchCommand, parseSlash, runSlash, type SlashHost } from "@/ai/slash";
import { ConfirmCard, LaunchSteps } from "@/ai/ChatParts";
import { ACCOUNT, AGENT, FACTORY, OWNER, REGISTRY, VAULT, world, type WorldOptions } from "./fakeLaunch";

const ROOT = join(import.meta.dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const memStore = (): KeyStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
};

/** A Chat launch host on the fake world: the wallet connected as the owner, the card answered by `answer`. */
async function chat(o: WorldOptions & { wallet?: ChatWallet | null; answer?: (c: LaunchCard) => boolean; store?: ReturnType<typeof memStore>; w?: Awaited<ReturnType<typeof world>> } = {}) {
  const w = o.w ?? (await world(o));
  const cards: LaunchCard[] = [];
  const views: LaunchView[] = [];
  const store = o.store ?? memStore();
  const host: LaunchHost = {
    wallet: () => (o.wallet === undefined ? { address: OWNER, account: ACCOUNT } : o.wallet),
    provider: () => w.deps.wallet,
    fetch: w.deps.fetch,
    lib: () => import("@/lib/launch"),
    readAdmission: w.deps.readAdmission,
    registry: REGISTRY,
    factory: FACTORY,
    store,
    confirm: async (c) => {
      cards.push(c);
      return (o.answer ?? (() => true))(c);
    },
    progress: (v) => views.push(v),
    deps: { now: w.deps.now, sleep: w.deps.sleep, nonce: w.deps.nonce, receiptTries: w.deps.receiptTries },
  };
  return { w, host, cards, views, store };
}

const DCA = JSON.stringify({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: "3" });
const body = (r: { content: string }) => JSON.parse(r.content) as Record<string, unknown>;

describe("before anything is signed", () => {
  it("the relay first: no fleet host means browser launches are closed, with the terminal's way; no card, no window", async () => {
    const c = await chat({ noHost: true });
    const r = await runLaunchTool(DCA, c.host);
    expect(body(r)).toMatchObject({ ok: false, closed: true });
    expect(String(body(r).message)).toMatch(/Browser launches are closed right now/);
    expect(String(body(r).message)).toContain("/sealy-agents");
    expect(String(body(r).message)).toMatch(/fleet_plan.*fleet_launch/);
    expect(c.cards).toEqual([]);
    expect([...c.w.sent, ...c.w.signed]).toEqual([]);
    expect(await relayHealth(c.w.deps.fetch)).toMatchObject({ open: false });
  });

  it("no wallet: the chat's Connect wallet, nothing else", async () => {
    const c = await chat({ wallet: null });
    const r = await runLaunchTool(DCA, c.host);
    expect(body(r)).toMatchObject({ ok: false, connectWallet: true });
    expect(String(body(r).message)).toMatch(/Connect wallet/);
    expect(c.cards).toEqual([]);
    // No wallet extension at all: no button to promise; how to get one (the Chat lane's /agents wording).
    const bare = await chat({ wallet: null });
    bare.host.provider = () => null;
    const none = await runLaunchTool(DCA, bare.host);
    expect(body(none)).toMatchObject({ ok: false, noBrowserWallet: true });
    expect(String(body(none).message)).toMatch(/no wallet extension .*MetaMask on Hedera testnet .*portal\.hedera\.com/);
    expect(String(body(none).message)).not.toMatch(/Connect wallet button in the chat's header/);
    expect(none.shown).toBe("this browser has no wallet: nothing signed");
    const wrong = await chat({ wallet: { address: OWNER, account: ACCOUNT, wrongChain: true } });
    expect(String(body(await runLaunchTool(DCA, wrong.host)).message)).toMatch(/Switch to Hedera testnet/);
    expect(wrong.cards).toEqual([]);
  });

  it("asks for what is missing, refuses a bad plan, and Cancel signs nothing", async () => {
    const c = await chat({ answer: () => false });
    expect(String(body(await runLaunchTool(JSON.stringify({ template: "smart-dca-plus" }), c.host)).message)).toMatch(/give the agent's name.*the USDC per operation/);
    expect(String(body(await runLaunchTool(JSON.stringify({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "1", days: "31" }), c.host)).message)).toMatch(/1 to 30 days/);
    const r = await runLaunchTool(DCA, c.host);
    expect(body(r)).toMatchObject({ ok: false, cancelled: true });
    expect(c.cards).toHaveLength(1);
    expect([...c.w.sent, ...c.w.signed]).toEqual([]);
    expect(c.store.data.size).toBe(0);
  });
});

describe("the plan card", () => {
  it("Smart DCA+: the template, the budget, the allowances in both USDC, the HBAR, the AI decisions and their daily cost", () => {
    const plan = planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: 3 });
    const card = launchCard(plan, { balances: { hbarTinybars: 100_000_000_000n, tokens: { [SAUCER_USDC]: 10_000_000n, [CIRCLE_USDC]: 0n } } });
    const t = card.lines.join("\n");
    expect(card.title).toBe("Launch dca-1 (Smart DCA+)");
    // I15 as fleet_launch: the visitor types the total budget (review of PR #132, PR132-3): 2 a day for 3 days.
    expect(card.name).toBe("6");
    expect(card.ok).toBe("Launch, sign in your wallet");
    expect(card.skip).toBe("Cancel");
    expect(t).toContain("0.5 SaucerSwap test USDC per buy, 2 per day, for 3 days");
    expect(t).toContain("Your allowances to the vault: 6 SaucerSwap test USDC and 1.2 Circle test USDC. The agent's fees: 25 HBAR.");
    expect(t).toContain("up to 24 a day from deepseek/deepseek-v4.1-flash-1017");
    expect(t).toContain("at most 0.4 a day");
    expect(t).toContain("Your wallet opens 6 windows");
    expect(t).toContain("allow the vault to spend your SaucerSwap test USDC; allow the vault to spend your Circle test USDC; send the agent its 25 HBAR; register the agent in your vault");
    expect(t).toContain("3 messages that send nothing: the orders topic, the rules, the agent's birth");
    expect(t).toContain("Hedera testnet only; the agent executes your rule, it recommends nothing.");
    expect(t).toContain("Your SaucerSwap test USDC (0.0.5449): 10, enough");
    expect(t).toMatch(/Your Circle test USDC \(0\.0\.429274\): 0, less than the 1\.2 allowed\. The allowance works without it.*faucet\.circle\.com/);
    expect(t).toContain("To confirm, type the total budget your vault may spend, 6 (SaucerSwap test USDC), to enable the button.");
  });

  it("threshold order: one amount, its threshold, one allowance, no AI; a missing HBAR balance points to the portal's faucet", () => {
    const plan = planLaunch({ template: "threshold-order", name: "order-1", maxPerOperation: "3", thresholdBps: 200, days: 5 });
    const t = launchCard(plan, { balances: { hbarTinybars: 100_000_000n, tokens: { [SAUCER_USDC]: null } } }).lines.join("\n");
    expect(t).toContain("Threshold order: buys HBAR once with 3 SaucerSwap test USDC when HBAR's price falls 2 % below its price at launch; it checks every 30 minutes, for 5 days, with no AI.");
    expect(t).toContain("Your allowance to the vault: 3 SaucerSwap test USDC.");
    expect(t).toContain("Your wallet opens 5 windows");
    expect(t).not.toContain("Circle test USDC");
    // The fees as measured on 5/12 (LAUNCH-2: 15.15 HBAR), said as about 17.
    expect(t).toMatch(/Your HBAR: 1; the agent's 25 and the fees need about 43\. Get test HBAR at the Hedera portal's faucet \(portal\.hedera\.com\)/);
    expect(t).toContain("Your SaucerSwap test USDC (0.0.5449): not read now.");
    expect(launchCard(plan, { balances: null }).lines.join("\n")).toMatch(/could not be read.*does not need them/);
  });

  it("the launch button stays disabled until the typed name matches", () => {
    const c = { key: 7, title: "Launch dca-1 (Smart DCA+)", lines: ["x"], ok: "Launch, sign in your wallet", skip: "Cancel", typeName: "dca-1" };
    const button = (typed?: string) => /<button[^>]*>Launch, sign in your wallet<\/button>/.exec(renderToStaticMarkup(createElement(ConfirmCard, { c, decided: undefined, onDecide: () => undefined, ...(typed === undefined ? {} : { initialTyped: typed }) })))![0];
    expect(button()).toContain('disabled=""');
    expect(button("dca-")).toContain('disabled=""');
    expect(button("DCA-1")).toContain('disabled=""');
    expect(button("dca-1")).not.toContain("disabled");
    expect(button(" dca-1 ")).not.toContain("disabled");
    const html = renderToStaticMarkup(createElement(ConfirmCard, { c, decided: undefined, onDecide: () => undefined }));
    expect(html).toMatch(/<label for="mk-confirm-7">Type <code>dca-1<\/code> to confirm<\/label>/);
    expect(html).toContain('aria-required="true"');
    // a plain card (pause, resume, stop) is not gated
    expect(renderToStaticMarkup(createElement(ConfirmCard, { c: { ...c, typeName: undefined }, decided: undefined, onDecide: () => undefined }))).not.toContain("disabled");
    expect(renderToStaticMarkup(createElement(ConfirmCard, { c, decided: "skip", onDecide: () => undefined }))).toContain("Cancelled: nothing was signed");
  });
});

describe("the run", () => {
  it("a full run reaches registered, with a row for every step and its HashScan links, and the agent's page", async () => {
    const c = await chat();
    const r = await runLaunchTool(DCA, c.host);
    const b = body(r);
    expect(b).toMatchObject({ ok: true, agent: "dca-1", template: "smart-dca-plus", page: `/agents/dca-1?owner=${ACCOUNT}`, agentAccount: "0.0.7020300", journalTopic: "0.0.9001", vault: VAULT });
    expect(String(b.birthCertificate)).toMatch(/^verified/);
    expect(r.href).toBe(`/agents/dca-1?owner=${ACCOUNT}`);
    // the card came first, gated on the typed total budget; then the wallet: createVault, associate, two approvals, the HBAR, registerAgent
    expect(c.cards.map((x) => x.name)).toEqual(["6"]);
    expect(c.w.sent.map((t) => t.to)).toEqual([FACTORY, VAULT, HEDERA_TESTNET_EXTERNAL.saucerUsdc.address, HEDERA_TESTNET_EXTERNAL.usdc.address, AGENT, VAULT]);
    expect(c.w.signed).toHaveLength(3);
    // every step's row, all done at the end, with the transactions' links
    const last = c.views.at(-1)!;
    expect(last.steps.map((s) => s.id)).toEqual([...STEPS]);
    expect(last.steps.every((s) => s.status === "done")).toBe(true);
    expect(last.end?.page).toBe(`/agents/dca-1?owner=${ACCOUNT}`);
    const links = Object.fromEntries(last.steps.map((s) => [s.id, s.links.map((l) => l.href)]));
    expect(links.vault![0]).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0x[0-9a-f]{64}$/);
    expect(links.allowances).toHaveLength(2);
    expect(links.topic).toEqual(["https://hashscan.io/testnet/transaction/0.0.6001-1796319600-000000001", "https://hashscan.io/testnet/topic/0.0.9000"]);
    expect(links.registered).toHaveLength(1);
    // a step was shown running before it was done
    expect(c.views.some((v) => v.steps.find((s) => s.id === "vault")?.status === "run")).toBe(true);
    const html = renderToStaticMarkup(createElement(LaunchSteps, { v: last }));
    for (const s of STEPS) expect(html.replaceAll("&#x27;", "'")).toContain(STEP_LABELS[s]);
    expect(html).toContain("dca-1 is live");
    expect(html).toContain(`href="/agents/dca-1?owner=${ACCOUNT}"`);
    // the state is kept, finished: the same name is not launched twice, and resume says it is done
    expect(loadLaunch(c.store, ACCOUNT, "dca-1")?.done).toEqual([...STEPS]);
    const again = await runLaunchTool(DCA, c.host);
    expect(String(body(again).message)).toMatch(/launched already/);
    // The thread shows "shown. message": shown does not repeat the message (launch check, LAUNCH-5).
    expect(again.shown).toBe("name already used");
    expect(String(body(again).message)).not.toContain(again.shown);
    expect(body(await runLaunchTool(JSON.stringify({ resume: "true" }), c.host))).toMatchObject({ ok: true, alreadyDone: true });
  });

  it("a wallet refusal mid-way stops with the resume hint; /launch resume finishes from the stored state", async () => {
    const c = await chat({ rejectSign: 2 }); // the set-rules signature
    const r = await runLaunchTool(JSON.stringify({ template: "threshold-order", name: "order-1", maxPerOperation: "3", thresholdPercent: "2" }), c.host);
    expect(body(r)).toMatchObject({ ok: false, rejected: true, stoppedAt: "set-rules" });
    expect(String(body(r).message)).toBe("You refused in your wallet: nothing more is sent; type /launch resume to continue.");
    const stopped = c.views.at(-1)!;
    expect(stopped.error).toMatch(/type \/launch resume to continue/);
    expect(stopped.steps.find((s) => s.id === "set-rules")?.status).toBe("failed");
    expect(renderToStaticMarkup(createElement(LaunchSteps, { v: stopped }))).toContain("type /launch resume to continue");
    const kept = JSON.parse(c.store.data.get(launchKey(ACCOUNT, "order-1"))!) as { done: string[] };
    expect(kept.done).toEqual(["host", "rules", "tokens", "vault", "associate", "allowances", "topic"]);
    expect(c.w.sent.map((t) => t.to)).toEqual([FACTORY, VAULT, HEDERA_TESTNET_EXTERNAL.saucerUsdc.address]);
    // a new launch of the same name points to resume
    expect(String(body(await runLaunchTool(JSON.stringify({ template: "threshold-order", name: "order-1", maxPerOperation: "3" }), c.host)).message)).toMatch(/type \/launch resume/);

    // `/launch resume` hands the page the tool's arguments; the page runs the same tool
    const out = await runSlash(parseSlash("/launch resume")!, slashHost());
    expect(out.action).toEqual({ kind: "launch", args: { resume: "true" } });
    const again = await chat({ w: c.w, store: c.store });
    const done = await runLaunchTool(JSON.stringify((out.action as { args: Record<string, string> }).args), again.host);
    expect(body(done)).toMatchObject({ ok: true, agent: "order-1", page: `/agents/order-1?owner=${ACCOUNT}` });
    expect(again.cards[0]!.title).toBe("Resume the launch of order-1 (Threshold order)");
    expect(again.cards[0]!.lines.join("\n")).toContain("This launch stopped at: Publishing the rules (sign).");
    // nothing sent twice: the HBAR and the registration only
    expect(c.w.sent.map((t) => t.to)).toEqual([FACTORY, VAULT, HEDERA_TESTNET_EXTERNAL.saucerUsdc.address, AGENT, VAULT]);
    expect(again.views.at(-1)!.steps.every((s) => s.status === "done")).toBe(true);
  });
});

// ---------------------------------------------------------------- the words, the tool list, the slash command

function slashHost(over: Partial<SlashHost> = {}): SlashHost {
  return {
    demo: false, services: () => [], switches: () => ({}), machines: async () => { throw new Error("x"); }, wallet: () => null,
    fleet: async (owner) => ({ owner, agents: [] }), templates: async () => [], health: () => null, payer: () => null, proofs: () => [], plan: () => [], folder: () => null, chats: () => 0, ...over,
  };
}

describe("the words and the commands", () => {
  it("the old sentences that kept launches out of the browser are gone; the new ones name /launch and /sealy-agents", () => {
    for (const f of ["front/src/ai/agents.ts", "front/src/ai/slash.ts", "front/src/ai/context.ts"]) {
      const s = read(f);
      expect(s, f).not.toContain("not in the browser");
      expect(s, f).not.toContain("not done from the browser");
      expect(s, f).not.toContain("Launching a new agent is not done here");
    }
    const t = systemPrompt({ model: "m", catalog: { services: [], agents: [], ok: true }, folder: null, tools: true, page: { skills: [], wallet: { address: OWNER, account: ACCOUNT } } });
    expect(t).toContain("launch a new agent with the visitor's own wallet (launch_agent)");
    expect(t).toContain("types the total budget the vault may spend, to confirm, before anything is signed");
    expect(t).toContain("every spend stays inside the vault's rules");
    expect(t).toContain("you still never recommend a trade or an asset");
    expect(t).toContain("/sealy-agents");
  });

  it("LAUNCH2-2 (6/12): no text asks to type the agent's name; the card's gate is the total budget, and every text says so", async () => {
    // the card asks for the total budget (PR132-R4); the menu, /agents, /launch, the model's instructions and the tool said "the name"
    const typedName = /typ(?:e|es|ed|ing)\b[^.;:]{0,40}\bname\b|\bname\b[^.;:]{0,12}\btyped\b/i;
    for (const f of ["front/src/ai/agents.ts", "front/src/ai/slash.ts", "front/src/ai/context.ts", "front/src/ai/launchChat.ts"]) {
      // the texts only: every "…" and `…` literal of the file (its comments and code are not shown to anyone)
      const texts = read(f).match(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? [];
      expect(texts.length, f).toBeGreaterThan(10);
      expect(texts.filter((t) => typedName.test(t)), f).toEqual([]);
    }
    const menu = SLASH_COMMANDS.find((c) => c.name === "launch")!.description;
    expect(menu).toContain("the total budget, typed to confirm");
    expect(LAUNCH_TOOL.function.description).toContain("types the total budget the vault may spend, to confirm");
    const launching = await runSlash(parseSlash("/launch dca dca-9 0.5")!, slashHost());
    expect(launching.rows.map((r) => r.text).join("\n")).toContain("nothing is signed before you type the total budget to confirm and click");
    const agentsHelp = (await runSlash(parseSlash("/agents")!, slashHost())).rows.map((r) => r.text).join("\n");
    expect(agentsHelp).not.toMatch(typedName);
  });

  it("/help names /launch; /launch alone shows the templates and the questions; its forms parse", async () => {
    expect(SLASH_COMMANDS.map((c) => c.name)).toContain("launch");
    const help = (await runSlash(parseSlash("/help")!, slashHost())).rows.map((r) => r.text).join("\n");
    expect(help).toMatch(/\/launch .*: Launch an agent with your own wallet/);
    const l = (await runSlash(parseSlash("/launch")!, slashHost())).rows.map((r) => r.text).join("\n");
    expect(l).toContain("Smart DCA+ (smart-dca-plus)");
    expect(l).toContain("Threshold order (threshold-order)");
    expect(l).toContain("the USDC per buy, the USDC per day (default 2), the days (1 to 30, default 7)");
    expect(l).toContain("/launch resume [name]");
    expect(l).toContain("/sealy-agents");
    expect(parseLaunchCommand("dca dca-1 0.5 2 7")).toEqual({ args: { template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: "7" } });
    expect(parseLaunchCommand("threshold order-1 3 1.5")).toEqual({ args: { template: "threshold-order", name: "order-1", maxPerOperation: "3", thresholdPercent: "1.5" } });
    expect(parseLaunchCommand("resume dca-1")).toEqual({ args: { resume: "true", name: "dca-1" } });
    expect(parseLaunchCommand("dca dca-1 lots")).toEqual({ error: "lots is not a plain number." });
    expect(parseLaunchCommand("moon x 1")).toMatchObject({ error: expect.stringMatching(/No template moon/) });
    const agents = (await runSlash(parseSlash("/agents")!, slashHost())).rows.map((r) => r.text).join("\n");
    expect(agents).toContain("Launch one here with /launch");
    expect(agents).toMatch(/\/sealy-agents there/);
  });

  it("launch_agent is offered with the agents' tools; without a launch host it gives the terminal's way", async () => {
    const h: ToolHost = { services: () => [], agents: () => [], machines: async () => { throw new Error("x"); }, receipts: async () => [], runTrapped: async () => ({ ran: false }), agentControl: { wallet: () => null, provider: () => null, fetch: async () => new Response("{}"), confirm: async () => false } };
    expect(toolsFor(h).map((t) => t.function.name)).toContain("launch_agent");
    const r = await runAgentTool("launch_agent", DCA, h.agentControl!);
    expect(String(body(r).message)).toContain("/sealy-agents");
    // with one, the tool runs the launch (here: closed relay → nothing signed)
    const c = await chat({ noHost: true });
    expect(body(await runAgentTool("launch_agent", DCA, { ...h.agentControl!, launch: c.host }))).toMatchObject({ closed: true });
  });

  it("uses the deployment's contracts and the launch relay of src/lib/launch.ts", () => {
    expect(FACTORY_ADDRESS).toBe(deployments.contracts.AgentVaultFactory.address.toLowerCase());
    expect(REGISTRY_ADDRESS).toBe(deployments.contracts.EnclaveRegistry.address.toLowerCase());
    expect(LAUNCH_RELAY).toBe(RELAY_BASE);
  });
});

describe("review of PR #130 (6/12): the host's room before the card", () => {
  it("a host with no room for this owner refuses before the plan card and any wallet window", async () => {
    const c = await chat({ full: "this owner already has a live agent or a launch under way on this host" });
    const r = await runLaunchTool(DCA, c.host);
    expect(body(r)).toMatchObject({ ok: false, hostFull: true });
    expect(String(body(r).message)).toMatch(/cannot take this launch now \(this owner already has a live agent/);
    expect(c.cards).toEqual([]);
    expect([...c.w.sent, ...c.w.signed]).toEqual([]);
    expect(await relayHealth(c.w.deps.fetch, undefined, ACCOUNT)).toMatchObject({ open: true, room: { canLaunch: false } });
  });
});
