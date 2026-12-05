import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { templateHash } from "@am/sdk";
import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import { readOurAccounts, DEFAULT_ACCOUNTS_FILE } from "../src/rewards/cli.ts";
import type { RevenueLine } from "../src/rewards/calls.ts";
import { planEpoch, RewardsRuleError, type SkillFacts } from "../src/rewards/epoch.ts";
import {
  RewardsEpochV2MessageSchema,
  encodeRewardsEpoch,
  encodeRewardsEpochV2,
  nextWindow,
  previousEpochs,
  rewardsEpochMessage,
  rewardsEpochV2Message,
  type TopicMessage,
} from "../src/rewards/message.ts";
import {
  DEFAULT_TEMPLATE_CREATORS_FILE,
  countPaidDecisions,
  parseTemplateCreators,
  planEpochV2,
  planTemplates,
  readTemplateCreators,
  splitPool,
  templateFacts,
  type EpochInputV2,
  type RegisteredAgent,
  type TemplateFacts,
} from "../src/rewards/templates.ts";
import { REPO_ROOT } from "./helpers.ts";

const USDC = 1_000_000n;
const HOST = "0x52537ab8b324fc0bb0b1da46bfdd2046de9febe5";
const TEAM = "0.0.11735545";
const PLATFORM = "0.0.11735479";
const ours = new Map([[TEAM, "team"]]);
const h = (id: string) => templateHash(id).toLowerCase();

function tpl(id: string, over: Partial<TemplateFacts> = {}): TemplateFacts {
  return { id, templateHash: h(id), creatorAccount: "0.0.9000005", creatorCanReceive: true, validatedBy: HOST, agents: 1, paidDecisions: 1, ...over };
}

const skill: SkillFacts = { id: "video-cut", version: "1.0.0", status: "verified", creator: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4", creatorAccount: "0.0.9000001", creatorCanReceive: true, votes: 2n, averageRatingX100: 450n, paidCalls: 3 };
const settings = { reserve: 0n, shareBps: 5000, cap: 5n * USDC, templateShareBps: 3000 };
const input = (over: Partial<EpochInputV2> = {}): EpochInputV2 => ({ platformBalance: 4n * USDC, settings, skills: [skill], templates: [], ours, ...over });

describe("rule v2: the split", () => {
  it("gives the templates their share rounded down and the skills the rest", () => {
    expect(splitPool(2n * USDC, 3000)).toEqual({ skillsAmount: 1_400_000n, templatesAmount: 600_000n });
    expect(splitPool(7n, 3000)).toEqual({ skillsAmount: 5n, templatesAmount: 2n });
    expect(splitPool(5n, 0)).toEqual({ skillsAmount: 5n, templatesAmount: 0n });
    expect(splitPool(5n, 10_000)).toEqual({ skillsAmount: 0n, templatesAmount: 5n });
    expect(() => splitPool(5n, 10_001)).toThrow(RewardsRuleError);
  });

  it("keeps rule v1 for the skills, on the skills' part only, and an unearned part in the pool", () => {
    const plan = planEpochV2(input());
    expect(plan.pool).toMatchObject({ amount: 2n * USDC, skillsAmount: 1_400_000n, templatesAmount: 600_000n, paid: 1_400_000n, remainder: 600_000n });
    // the same skills' lines as rule v1 run on the skills' part
    const v1 = planEpoch({ platformBalance: 1_400_000n, settings: { reserve: 0n, shareBps: 10_000, cap: 5n * USDC }, skills: [skill], ours });
    expect(plan.skills).toEqual(v1.skills);
  });

  it("pays one credit per account for its skills and its templates", () => {
    const plan = planEpochV2(input({ templates: [tpl("copy-trader", { creatorAccount: "0.0.9000001" })] }));
    expect(plan.payouts).toEqual([{ account: "0.0.9000001", amount: 2n * USDC }]);
    expect(plan.pool.remainder).toBe(0n);
  });
});

describe("rule v2: the templates", () => {
  it("weighs by paid AI decisions and shares the templates' part", () => {
    const lines = planTemplates(600_000n, [tpl("b-tpl", { paidDecisions: 1 }), tpl("a-tpl", { paidDecisions: 2, creatorAccount: "0.0.9000006" })], ours);
    expect(lines.map((l) => [l.id, l.weight, l.share, l.recipient, l.excluded])).toEqual([
      ["a-tpl", 2n, 400_000n, "0.0.9000006", null],
      ["b-tpl", 1n, 200_000n, "0.0.9000005", null],
    ]);
  });

  it("excludes in the documented order and keeps every weighted share in the pool", () => {
    const lines = planTemplates(
      900_000n,
      [
        tpl("not-admitted", { validatedBy: null, paidDecisions: 5 }),
        tpl("unused", { paidDecisions: 0 }),
        tpl("ours-tpl", { creatorAccount: TEAM }),
        tpl("no-creator", { creatorAccount: null }),
        tpl("cannot-hold", { creatorCanReceive: false }),
        { ...tpl("x"), id: null, templateHash: `0x${"ab".repeat(32)}`, creatorAccount: null },
      ],
      ours,
    );
    const by = new Map(lines.map((l) => [l.id ?? l.templateHash, l]));
    expect(by.get("not-admitted")).toMatchObject({ excluded: "not-validated", weight: 0n, share: 0n });
    expect(by.get("unused")).toMatchObject({ excluded: "no-paid-decision", weight: 0n });
    expect(by.get("ours-tpl")).toMatchObject({ excluded: "ours", note: "team", share: 225_000n, recipient: null });
    expect(by.get("no-creator")).toMatchObject({ excluded: "no-creator-account", share: 225_000n });
    expect(by.get("cannot-hold")).toMatchObject({ excluded: "usdc-not-receivable", share: 225_000n });
    expect(lines.at(-1)?.id).toBeNull(); // an unnamed hash comes last
    expect(lines.every((l) => l.recipient === null)).toBe(true);
  });

  it("refuses a hash that is not the id's, a template twice, a bad count", () => {
    expect(() => planTemplates(1n, [{ ...tpl("a-tpl"), templateHash: h("b-tpl") }], ours)).toThrow(/not keccak256 of its id/);
    expect(() => planTemplates(1n, [tpl("a-tpl"), tpl("a-tpl")], ours)).toThrow(/twice/);
    expect(() => planTemplates(1n, [tpl("a-tpl", { paidDecisions: -1 })], ours)).toThrow(/bad count/);
    expect(() => planTemplates(1n, [tpl("a-tpl", { creatorAccount: "0xabc" })], ours)).toThrow(/bad creator/);
  });
});

const GATEWAY = "0.0.11735960";
const line = (payer: string, receiptHash: string | null, i = 0): RevenueLine => ({ machineAccount: GATEWAY, consensusTimestamp: `179650000${i}.000000000`, sequenceNumber: i + 1, txId: `${payer}-179650000${i}-000000000`, payer, amount: 15_000n, receiptHash });
const R = (n: number) => `0x${String(n).padStart(64, "0")}`;
const agent = (over: Partial<RegisteredAgent> = {}): RegisteredAgent => ({ agent: "0x00000000000000000000000000000000000000d1", account: "0.0.9300001", host: HOST, templateHash: h("smart-dca-plus"), ownerAccount: "0.0.700", aiReceipts: new Set([R(1), R(2)]), bornTemplate: "smart-dca-plus", ...over });

describe("paid AI decisions", () => {
  it("counts a gateway line paid by the agent whose receipt is a journal decision, once", () => {
    const lines = [line("0.0.9300001", R(1), 0), line("0.0.9300001", R(1), 1), line("0.0.9300001", R(2), 2), line("0.0.9300001", R(3), 3), line("0.0.9300001", null, 4), line("0.0.555", R(2), 5)];
    expect(countPaidDecisions([agent()], lines, "0.0.9000005")).toEqual({ paidDecisions: 2, selfUse: 0, notInJournal: 2 });
  });

  it("leaves out the creator's own agents (vault owner or agent account)", () => {
    expect(countPaidDecisions([agent()], [line("0.0.9300001", R(1))], "0.0.700")).toEqual({ paidDecisions: 0, selfUse: 1, notInJournal: 0 });
    expect(countPaidDecisions([agent()], [line("0.0.9300001", R(1))], "0.0.9300001")).toEqual({ paidDecisions: 0, selfUse: 1, notInJournal: 0 });
  });
});

describe("the templates of an epoch", () => {
  const list = [{ id: "smart-dca-plus", creator: TEAM, recipe: "x.ts", reviewed: "2026-12-05" }, { id: "sentinel", creator: TEAM, recipe: "y.ts", reviewed: "2026-12-05" }];

  it("is validated by a registering host admitted now, and lists every listed template", () => {
    const old = "0x55fa7689b4b58a9534f76acb4248ba6665b55e86";
    const r = templateFacts({ list, agents: [agent({ host: old }), agent({ account: "0.0.9300003", agent: "0x00000000000000000000000000000000000000d3" })], admittedNow: new Set([HOST]), settledGatewayLines: [line("0.0.9300001", R(1))], canReceive: new Map([[TEAM, true]]) });
    const dca = r.templates.find((t) => t.id === "smart-dca-plus")!;
    expect(dca).toMatchObject({ validatedBy: HOST, agents: 2, paidDecisions: 1, creatorAccount: TEAM, creatorCanReceive: true });
    expect(r.templates.find((t) => t.id === "sentinel")).toMatchObject({ validatedBy: null, agents: 0, paidDecisions: 0 });
    expect(r.evidence.find((e) => e.id === "smart-dca-plus")?.hosts).toEqual([HOST, old].sort());
    const none = templateFacts({ list, agents: [agent({ host: old })], admittedNow: new Set([HOST]), settledGatewayLines: [], canReceive: new Map() });
    expect(none.templates.find((t) => t.id === "smart-dca-plus")?.validatedBy).toBeNull();
  });

  it("names an unlisted template by its journal only when the name hashes to the registered hash", () => {
    const named = templateFacts({ list: [], agents: [agent({ templateHash: h("copy-trader"), bornTemplate: "copy-trader" })], admittedNow: new Set([HOST]), settledGatewayLines: [], canReceive: new Map() });
    expect(named.templates).toMatchObject([{ id: "copy-trader", creatorAccount: null }]);
    const lying = templateFacts({ list: [], agents: [agent({ templateHash: h("copy-trader"), bornTemplate: "smart-dca-plus" })], admittedNow: new Set([HOST]), settledGatewayLines: [], canReceive: new Map() });
    expect(lying.templates).toMatchObject([{ id: null, templateHash: h("copy-trader") }]);
  });
});

describe("the public list of template creators", () => {
  it("parses, hashes the exact bytes, and refuses a bad entry", () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ network: "hedera-testnet", templates: [{ id: "a-tpl", creator: null, recipe: "a.ts", reviewed: "2026-12-05" }] }));
    expect(parseTemplateCreators(bytes)).toEqual({ templates: [{ id: "a-tpl", creator: null, recipe: "a.ts", reviewed: "2026-12-05" }], hash: keccak256(bytes) });
    const bad = (doc: unknown) => () => parseTemplateCreators(new TextEncoder().encode(JSON.stringify(doc)));
    const ok = { id: "a-tpl", creator: null, recipe: "a.ts", reviewed: "2026-12-05" };
    expect(bad({ network: "hedera-mainnet", templates: [] })).toThrow(/hedera-testnet/);
    expect(bad({ network: "hedera-testnet", templates: [{ ...ok, id: "A" }] })).toThrow(/bad template id/);
    expect(bad({ network: "hedera-testnet", templates: [ok, ok] })).toThrow(/twice/);
    expect(bad({ network: "hedera-testnet", templates: [{ ...ok, creator: "0xabc" }] })).toThrow(/0\.0\.x/);
    expect(bad({ network: "hedera-testnet", templates: [{ ...ok, reviewed: "today" }] })).toThrow(/date/);
    expect(() => parseTemplateCreators(new TextEncoder().encode("{"))).toThrow(/not JSON/);
  });

  it("in the repository: lists every recipe the fleet host ships, each with its file, all ours today", () => {
    const list = readTemplateCreators(join(REPO_ROOT, DEFAULT_TEMPLATE_CREATORS_FILE));
    const recipesDir = join(REPO_ROOT, "enclave/fleet-host/recipes");
    const shipped = readdirSync(recipesDir)
      .filter((f) => f.endsWith(".ts"))
      .flatMap((f) => [...readFileSync(join(recipesDir, f), "utf8").matchAll(/export const [A-Z_]+_ID = "([a-z][a-z0-9-]*)"/g)].map((m) => m[1]!));
    expect(shipped.length).toBeGreaterThan(0);
    expect(list.templates.map((t) => t.id).sort()).toEqual([...shipped].sort());
    for (const t of list.templates) {
      expect(existsSync(join(REPO_ROOT, t.recipe))).toBe(true);
      expect(readFileSync(join(REPO_ROOT, t.recipe), "utf8")).toContain(`"${t.id}"`);
    }
    const ourAccounts = readOurAccounts(join(REPO_ROOT, DEFAULT_ACCOUNTS_FILE));
    expect(list.templates.every((t) => t.creator !== null && ourAccounts.has(t.creator))).toBe(true);
  });
});

describe("the rule v2 message", () => {
  const window = { epoch: 2, from: "1796493046.000000000", to: "1796508182.000000000" };
  const LIST_HASH = `0x${"12".repeat(32)}`;

  it("has the documented format (canonical JSON) and checks its sums", () => {
    const plan = planEpochV2(input({ templates: [tpl("copy-trader")] }));
    const m = rewardsEpochV2Message({ window, plan, token: "0.0.429274", platform: PLATFORM, templateCreators: LIST_HASH, transferTxId: `${PLATFORM}-1796508183-000000000` });
    const text = new TextDecoder().decode(encodeRewardsEpochV2(m));
    expect(text).toContain('"pool":{"amount":"2000000","balance":"4000000","cap":"5000000","paid":"2000000","remainder":"0","reserve":"0","shareBps":5000,"skillsAmount":"1400000","templateShareBps":3000,"templatesAmount":"600000"},"rule":"v2"');
    expect(text).toContain(`"templateCreators":"${LIST_HASH}","templates":[{"agents":1,"creatorAccount":"0.0.9000005","excluded":null,"id":"copy-trader","paidDecisions":1,"recipient":"0.0.9000005","share":"600000","templateHash":"${h("copy-trader")}","validatedBy":"${HOST}","weight":"1"}]`);
    const bad = (patch: (x: Record<string, any>) => void) => {
      const copy = JSON.parse(JSON.stringify(m));
      patch(copy);
      return RewardsEpochV2MessageSchema.safeParse(copy).success;
    };
    expect(bad(() => {})).toBe(true);
    expect(bad((x) => (x.pool.skillsAmount = "1400001"))).toBe(false);
    expect(bad((x) => (x.templates[0].share = "600001"))).toBe(false);
    expect(bad((x) => (x.pool.templatesAmount = "500000") && (x.pool.skillsAmount = "1500000"))).toBe(false);
    expect(bad((x) => (x.templates[0].excluded = "nope"))).toBe(false);
    expect(() => rewardsEpochV2Message({ window, plan, token: "0.0.429274", platform: PLATFORM, templateCreators: LIST_HASH, transferTxId: null })).toThrow();
  });

  it("numbers and windows the next epoch after a v1 or a v2 epoch", () => {
    const register: TopicMessage = { sequenceNumber: 1, consensusTimestamp: "1796427302.948771104", payerAccountId: PLATFORM, bytes: new TextEncoder().encode('{"p":"hcs-2","op":"register"}') };
    const v1 = encodeRewardsEpoch(rewardsEpochMessage({ window: { epoch: 1, from: "1796427302.948771104", to: "1796493046.000000000" }, plan: planEpoch({ platformBalance: 0n, settings, skills: [], ours }), token: "0.0.429274", platform: PLATFORM, transferTxId: null }));
    const v2 = encodeRewardsEpochV2(rewardsEpochV2Message({ window, plan: planEpochV2(input({ platformBalance: 0n, skills: [] })), token: "0.0.429274", platform: PLATFORM, templateCreators: LIST_HASH, transferTxId: null }));
    const messages: TopicMessage[] = [
      register,
      { sequenceNumber: 2, consensusTimestamp: "1796493053.472598720", payerAccountId: PLATFORM, bytes: v1 },
      { sequenceNumber: 3, consensusTimestamp: "1796508190.000000000", payerAccountId: PLATFORM, bytes: v2 },
    ];
    expect(previousEpochs(messages, PLATFORM).map((e) => [e.message.epoch, e.message.rule])).toEqual([
      [1, "v1"],
      [2, "v2"],
    ]);
    expect(nextWindow({ messages, platform: PLATFORM, now: "1796600000.000000000" })).toMatchObject({ epoch: 3, from: "1796508182.000000000" });
  });
});

describe("docs/tokenomics.md", () => {
  it("documents a rule v2 example that parses and is the message of the plan it shows", () => {
    const page = readFileSync(join(REPO_ROOT, "docs/tokenomics.md"), "utf8");
    const examples = [...page.matchAll(/<!-- ops schema: RewardsEpochV2MessageSchema -->\s*```json\n([\s\S]*?)```/g)];
    expect(examples.length).toBe(1);
    const m = RewardsEpochV2MessageSchema.parse(JSON.parse(examples[0]![1]!));
    const oursIn = new Map<string, string>();
    for (const l of [...m.skills, ...m.templates]) if (l.excluded === "ours" && l.creatorAccount) oursIn.set(l.creatorAccount, "team");
    const plan = planEpochV2({
      platformBalance: BigInt(m.pool.balance),
      settings: { reserve: BigInt(m.pool.reserve), shareBps: m.pool.shareBps, cap: BigInt(m.pool.cap), templateShareBps: m.pool.templateShareBps },
      ours: oursIn,
      skills: m.skills.map((s) => ({ id: s.id, version: s.version, status: s.status, creator: s.creator, creatorAccount: s.creatorAccount, creatorCanReceive: true, votes: BigInt(s.votes), averageRatingX100: BigInt(s.averageRatingX100), paidCalls: s.paidCalls })),
      templates: m.templates.map((t) => ({ id: t.id, templateHash: t.templateHash, creatorAccount: t.creatorAccount, creatorCanReceive: true, validatedBy: t.validatedBy, agents: t.agents, paidDecisions: t.paidDecisions })),
    });
    const again = rewardsEpochV2Message({ window: { epoch: m.epoch, from: m.from, to: m.to }, plan, token: m.token, platform: m.platform, templateCreators: m.templateCreators, transferTxId: m.transferTxId });
    expect(again).toEqual(m);
    expect(m.payouts.length).toBeGreaterThan(0);
    expect(m.templates.some((t) => t.recipient !== null) && m.templates.some((t) => t.excluded === "ours")).toBe(true);
  });
});
