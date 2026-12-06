// Review of PR #132 (the Chat launches an online agent with the visitor's wallet): the reviewer's tests, one per finding,
// each failing on main (9c63695) and passing with the fixes of lane launchfix (6/12). Two more at the end: the owner's
// token association (PR132-1) as a wallet step, and the network checked first (PR132-7).
import { describe, expect, it } from "vitest";
import { decodeFunctionData, type Hex } from "viem";
import { FACTORY_ABI, planLaunch } from "@/lib/launch";
import { CIRCLE_USDC, SAUCER_USDC, launchCard, readBalances, runLaunchTool, type KeyStore, type LaunchCard, type LaunchHost } from "@/ai/launchChat";
import { ACCOUNT, AGENT, FACTORY, NOW, OWNER, REGISTRY, world, type Sent } from "./fakeLaunch";

const memStore = (): KeyStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
};
const body = (r: { content: string }) => JSON.parse(r.content) as Record<string, unknown>;

/**
 * The fake world of test/fakeLaunch.ts, with a wallet whose receipts can lag (the public relay Hashio slow or rate
 * limited, or the tab reloaded right after the visitor signed): `lagFor(to)` hides the receipt of the next transaction
 * sent to `to` until `lagging` is turned off. `refuseTo(to)` refuses (code 4001) the next transaction sent to `to`.
 */
async function laggyWorld() {
  const w = await world();
  const inner = w.deps.wallet;
  let lagTo: string | null = null;
  let refuseTo: string | null = null;
  const hidden = new Set<string>();
  let lagging = true;
  const wallet = {
    async request(args: { method: string; params?: unknown[] }) {
      if (args.method === "eth_sendTransaction") {
        const [tx] = args.params as [Sent];
        if (refuseTo !== null && tx.to === refuseTo) {
          refuseTo = null;
          throw Object.assign(new Error("User rejected"), { code: 4001 });
        }
        const hash = (await inner.request(args)) as string;
        if (lagTo !== null && tx.to === lagTo) {
          hidden.add(hash);
          lagTo = null;
        }
        return hash;
      }
      if (args.method === "eth_getTransactionReceipt" && lagging && hidden.has((args.params as [string])[0])) return null;
      return inner.request(args);
    },
  };
  return {
    w,
    wallet,
    lagFor: (to: string) => { lagTo = to; },
    refuse: (to: string) => { refuseTo = to; },
    receiptsArrive: () => { lagging = false; },
  };
}

function hostOn(l: Awaited<ReturnType<typeof laggyWorld>>, store: ReturnType<typeof memStore>, now: () => number = () => NOW, cards: LaunchCard[] = []): LaunchHost {
  return {
    wallet: () => ({ address: OWNER, account: ACCOUNT }),
    provider: () => l.wallet,
    fetch: l.w.deps.fetch,
    lib: () => import("@/lib/launch"),
    readAdmission: l.w.deps.readAdmission,
    registry: REGISTRY,
    factory: FACTORY,
    store,
    confirm: async (c) => { cards.push(c); return true; }, // the visitor typed the name and clicked
    deps: { now, sleep: l.w.deps.sleep, nonce: l.w.deps.nonce, receiptTries: l.w.deps.receiptTries },
  };
}

const DCA = JSON.stringify({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: "3" });
const RESUME = JSON.stringify({ resume: "true" });

describe("PR132-R1: a resume after a lost receipt sends the same transaction again", () => {
  it("createVault: one launch, one vault (the hash is not kept before the receipt, so resume creates a second vault)", async () => {
    const l = await laggyWorld();
    const store = memStore();
    l.lagFor(FACTORY); // the visitor signs createVault; no receipt within receiptTries (or the tab reloads)
    const first = await runLaunchTool(DCA, hostOn(l, store));
    expect(body(first)).toMatchObject({ ok: false, stoppedAt: "vault" });
    expect(String(body(first).message)).toMatch(/check it on HashScan, then resume.*type \/launch resume to continue/);
    l.receiptsArrive(); // the vault was in fact created on Hedera
    const again = await runLaunchTool(RESUME, hostOn(l, store));
    expect(body(again)).toMatchObject({ ok: true });
    const vaults = l.w.sent.filter((t) => t.to === FACTORY);
    expect(vaults, "createVault sent by the wallet").toHaveLength(1); // was 2 (two vaults, ~8.9 HBAR each on testnet)
  });

  it("the agent's HBAR: one launch, one 25 HBAR transfer (resume sends a second 25 HBAR to the agent)", async () => {
    const l = await laggyWorld();
    const store = memStore();
    l.lagFor(AGENT);
    const first = await runLaunchTool(DCA, hostOn(l, store));
    expect(body(first)).toMatchObject({ ok: false, stoppedAt: "funded" });
    l.receiptsArrive();
    const again = await runLaunchTool(RESUME, hostOn(l, store));
    expect(body(again)).toMatchObject({ ok: true });
    const hbar = l.w.sent.filter((t) => t.to === AGENT);
    expect(hbar.map((t) => BigInt(t.value ?? "0x0") / 10n ** 18n), "HBAR transfers to the agent").toEqual([25n]); // was [25n, 25n]
  });
});

describe("PR132-R2: a resume never re-runs the host and rules steps", () => {
  it("a 1-day launch refused at createVault and resumed 2 days later must not create a vault whose end date is past", async () => {
    const l = await laggyWorld();
    const store = memStore();
    let now = NOW;
    l.refuse(FACTORY); // the visitor refuses the createVault window
    const first = await runLaunchTool(JSON.stringify({ template: "smart-dca-plus", name: "dca-2", maxPerOperation: "0.5", dailyCap: "2", days: "1" }), hostOn(l, store, () => now));
    expect(body(first)).toMatchObject({ ok: false, rejected: true, stoppedAt: "vault" });
    now = NOW + 2 * 86_400_000; // two days later: /launch resume
    await runLaunchTool(RESUME, hostOn(l, store, () => now));
    const create = l.w.sent.find((t) => t.to === FACTORY)!;
    const { args } = decodeFunctionData({ abi: FACTORY_ABI, data: create.data as Hex });
    const endsAt = Number((args[0] as { endsAt: bigint }).endsAt);
    // AgentVault.initialize: require(cfg.endsAt > block.timestamp, "AgentVault: end date in the past")
    expect(endsAt, "the resumed createVault's endsAt").toBeGreaterThan(Math.floor(now / 1000)); // was NOW/1000 + 1 day
  });
});

describe("PR132-R3: the plan card says the allowance works without the token, also when the account is not associated", () => {
  it("an account with no relationship to SaucerSwap test USDC (0.0.5449) is read as 0, and the card says the allowance works", async () => {
    // The mirror node's account read lists only associated tokens: a fresh MetaMask account has none of 0.0.5449.
    const f = async () => new Response(JSON.stringify({ account: ACCOUNT, balance: { balance: 100_000_000_00, tokens: [{ token_id: CIRCLE_USDC, balance: 5_000_000 }] } }), { status: 200 });
    const b = await readBalances(ACCOUNT, [SAUCER_USDC, CIRCLE_USDC], f);
    expect(b.tokens[SAUCER_USDC]).toBe(0n); // "not associated" and "associated with 0" look the same
    const card = launchCard(planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: 3 }), { balances: b }).lines.join("\n");
    // On Hedera testnet, ERC-20 approve(0.0.5449) from such an account reverts with TOKEN_NOT_ASSOCIATED_TO_ACCOUNT
    // (mirror node /api/v1/contracts/call from 0.0.11744463, 6/12 01:15 UTC), at step 5, after createVault and associate.
    expect(card, "the card must not promise the allowance to an unassociated account").not.toMatch(/SaucerSwap test USDC \(0\.0\.5449\): 0, less than .*The allowance works without it/);
  });
});

describe("PR132-R4: the typed-name gate binds no amount (fleet_launch's I15 field is the total budget)", () => {
  it("the field the visitor types is the budget (or contains it), not only the name the model chose", async () => {
    const l = await laggyWorld();
    const cards: LaunchCard[] = [];
    // A prompt-injected model picks the largest amounts the plan accepts; the visitor only has to type "dca-9".
    await runLaunchTool(JSON.stringify({ template: "smart-dca-plus", name: "dca-9", maxPerOperation: "1000", dailyCap: "1000", days: "30" }), hostOn(l, memStore(), () => NOW, cards));
    expect(cards[0]!.lines.join("\n")).toContain("Your allowances to the vault: 30000 SaucerSwap test USDC");
    // packages/cli/src/mcp/fleet/tools.ts:603: requiredField type-exact "totalBudget", mustEqual formatUsdc(budget.saucer)
    expect(cards[0]!.name, "what the visitor must type").toBe("30000"); // was "dca-9"
  });
});

describe("PR132-R5: a name already live for this owner is found only after the paid windows", () => {
  it("an agent dca-1 launched from OpenCode is live on the indexer: the Chat must say so before any wallet window", async () => {
    const l = await laggyWorld();
    let fleetRead = false;
    const host = hostOn(l, memStore());
    const base = host.fetch;
    host.fetch = async (u, i) => {
      if (u.startsWith("/api/fleet?owner=")) { fleetRead = true; return new Response(JSON.stringify({ agents: [{ name: "dca-1", state: "active" }] })); }
      return base(u, i);
    };
    await runLaunchTool(DCA, host);
    // the live host answers 409 name-taken at "born" (fleetHost.ts:411), after createVault, associate and the allowances
    expect(fleetRead || l.w.sent.length === 0, "checked before signing").toBe(true); // was: no read, 6 transactions sent
  });
});

describe("PR132-1 and PR132-7: the owner's association first, the network first", () => {
  it("an account not associated with SaucerSwap test USDC gets a HIP-719 associate() window before the vault, and the approval then works", async () => {
    const w = await world({ unassociated: [SAUCER_USDC] });
    const lib = await import("@/lib/launch");
    const state = lib.newLaunch(planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: 3 }), await lib.ownerOf(w.deps));
    const done = await lib.runLaunch(state, w.deps);
    expect(done.done).toEqual([...lib.STEPS]);
    // associate() on 0.0.5449's EVM address, first; then createVault, the vault's association, the approvals...
    expect(w.sent[0]).toMatchObject({ to: "0x0000000000000000000000000000000000001549", data: lib.ASSOCIATE_SELECTOR });
    expect(w.sent[1]!.to).toBe(FACTORY);
    expect(done.associated).toEqual([SAUCER_USDC]);
    // and the card said so, with one more window
    const b = await readBalances(ACCOUNT, [SAUCER_USDC, CIRCLE_USDC], async () => new Response(JSON.stringify({ account: ACCOUNT, balance: { balance: 100_000_000_00, tokens: [{ token_id: CIRCLE_USDC, balance: 5_000_000 }] } })));
    const card = launchCard(planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: 3 }), { balances: b }).lines.join("\n");
    expect(card).toMatch(/not associated with SaucerSwap test USDC \(0\.0\.5449\) yet.*associate it \(HIP-719/);
    expect(card).toMatch(/opens 7 windows on Hedera testnet, paid in HBAR by you: associate your account with SaucerSwap test USDC; create your vault/);
  });

  it("a wallet on another network is switched before the price floors are read through it", async () => {
    const w = await world();
    const calls: string[] = [];
    let chain = "0x1";
    const wallet = {
      async request(args: { method: string; params?: unknown[] }) {
        calls.push(args.method);
        if (args.method === "eth_chainId") return chain;
        if (args.method === "wallet_switchEthereumChain") {
          chain = "0x128";
          return null;
        }
        return w.deps.wallet.request(args as never);
      },
    };
    const lib = await import("@/lib/launch");
    const state = lib.newLaunch(planLaunch({ template: "smart-dca-plus", name: "dca-1", maxPerOperation: "0.5", dailyCap: "2", days: 3 }), await lib.ownerOf(w.deps));
    await lib.runLaunch(state, { ...w.deps, wallet });
    expect(calls.indexOf("wallet_switchEthereumChain")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("wallet_switchEthereumChain")).toBeLessThan(calls.indexOf("eth_call"));
  });
});
