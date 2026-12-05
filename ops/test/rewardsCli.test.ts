import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { JournalMessageSchema, LedgerLineMessageSchema, encodeHcsMessage, templateHash } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { rewardsEpochCli, type RewardsWriter } from "../src/rewards/cli.ts";
import { RewardsEpochV2MessageSchema, type TopicMessage } from "../src/rewards/message.ts";
import type { RewardsChain, Tally } from "../src/rewards/reads.ts";
import type { Settlement } from "../src/rewards/calls.ts";
import { FAKE_PLATFORM_KEY, FAKE_VERIFIER_KEY, capture, keyForms, tempDeployments } from "./helpers.ts";

const PLATFORM = "0.0.11735479";
const SKILLS_TOPIC = "0.0.7019031";
const NOW_MS = 1796489000_000;
const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

type Skill = { id: string; status: "verified" | "flagged" | "pending"; creator: string; creatorAccount: string | null; tally: Tally; machine: { key: string; account: string; topic: string } | null; calls: Array<{ payer: string; amount: bigint }> };

const theirs: Skill = {
  id: "video-cut",
  status: "verified",
  creator: "0x00000000000000000000000000000000000000c1",
  creatorAccount: "0.0.9000001",
  tally: { votes: 2n, totalWeight: 100000n, weightedRatingSum: 450000n },
  machine: { key: "0x00000000000000000000000000000000000000a1", account: "0.0.9100001", topic: "0.0.9100002" },
  calls: [
    { payer: "0.0.700", amount: 50000n },
    { payer: "0.0.701", amount: 50000n },
  ],
};
const ours: Skill = { ...theirs, id: "our-skill", creator: "0x00000000000000000000000000000000000000c2", creatorAccount: "0.0.11735545", machine: { key: "0x00000000000000000000000000000000000000a2", account: "0.0.9100011", topic: "0.0.9100012" } };
const flagged: Skill = { ...theirs, id: "trapped-demo", status: "flagged", creator: "0x00000000000000000000000000000000000000c3", creatorAccount: "0.0.9000003", machine: { key: "0x00000000000000000000000000000000000000a3", account: "0.0.9100021", topic: "0.0.9100022" } };

/** An agent of a template on a vault, with the AI decisions it paid the gateway for (in the window). */
type Agent = { template: string; key: string; account: string; journal: string; host: string; owner: string; ownerAccount: string; decisions: number };

const GATEWAY = { key: "0x00000000000000000000000000000000000000b1", account: "0.0.9200001", topic: "0.0.9200002" };
const HOST = "0x00000000000000000000000000000000000000f1";
const dca: Agent = { template: "smart-dca-plus", key: "0x00000000000000000000000000000000000000d1", account: "0.0.9300001", journal: "0.0.9300002", host: HOST, owner: "0x00000000000000000000000000000000000000e1", ownerAccount: "0.0.700", decisions: 3 };
const receipt = (agent: Agent, i: number) => `0x${agent.account.split(".")[2]!.padStart(8, "0")}${String(i).padStart(56, "0")}`;

/** A fake Hedera: the skills topic, the skills, their machines' ledgers and settlements, the vaults and agents, the gateway; records every read. */
function fakeChain(skills: Skill[], options: { balance?: bigint; skillsTopic?: TopicMessage[]; paidMemo?: string | null; topicAfterPlan?: TopicMessage[]; agents?: Agent[]; admittedHosts?: string[] } = {}) {
  const register: TopicMessage = { sequenceNumber: 1, consensusTimestamp: "1796427302.948771104", payerAccountId: PLATFORM, bytes: enc({ p: "hcs-2", op: "register" }) };
  let skillsTopicReads = 0;
  const ledgers = new Map<string, TopicMessage[]>();
  const settlements = new Map<string, Settlement>();
  for (const s of skills) {
    if (!s.machine) continue;
    const m = s.machine;
    ledgers.set(
      m.topic,
      s.calls.map((c, i) => {
        const txId = `${c.payer}-17964500${String(i).padStart(2, "0")}-${(m.account.split(".")[2] ?? "0").padStart(9, "0")}`; // one per machine and call
        settlements.set(txId, { success: true, credited: new Map([[m.account, c.amount]]), debited: new Map([[c.payer, c.amount]]) });
        return {
          sequenceNumber: i + 1,
          consensusTimestamp: `17964500${String(i).padStart(2, "0")}.000000001`,
          payerAccountId: m.account,
          bytes: encodeHcsMessage(LedgerLineMessageSchema, { v: 1, type: "ledger-line", line: { kind: "revenue", amount: c.amount.toString(), asset: "USDC", counterparty: c.payer, txId, receiptHash: null, at: 1796450000 } }),
        };
      }),
    );
  }
  const agents = options.agents ?? [];
  const gatewayLines: TopicMessage[] = [];
  for (const a of agents) {
    const decisions: TopicMessage[] = [
      { sequenceNumber: 1, consensusTimestamp: "1796430000.000000001", payerAccountId: a.account, bytes: enc({ v: 1, type: "born", template: a.template }) }, // not a valid born message: skipped
    ];
    for (let i = 0; i < a.decisions; i++) {
      const txId = `${a.account}-17964600${String(i).padStart(2, "0")}-000000000`;
      settlements.set(txId, { success: true, credited: new Map([[GATEWAY.account, 15000n]]), debited: new Map([[a.account, 15000n]]) });
      gatewayLines.push({
        sequenceNumber: gatewayLines.length + 1,
        consensusTimestamp: `17964600${String(i).padStart(2, "0")}.${a.account.split(".")[2]!.padStart(9, "0")}`,
        payerAccountId: GATEWAY.account,
        bytes: encodeHcsMessage(LedgerLineMessageSchema, { v: 1, type: "ledger-line", line: { kind: "revenue", amount: "15000", asset: "USDC", counterparty: a.account, txId, receiptHash: receipt(a, i), at: 1796460000 } }),
      });
      decisions.push({
        sequenceNumber: i + 2,
        consensusTimestamp: `17964600${String(i).padStart(2, "0")}.900000000`,
        payerAccountId: a.account,
        bytes: encodeHcsMessage(JournalMessageSchema, { v: 1, type: "decision", turn: i + 1, decision: "buy", amount: null, tokenId: null, venue: null, reason: "cheap", aiModel: "deepseek/deepseek-v4.1-flash-1017", aiReceiptHash: receipt(a, i), data: {} } as never),
      });
    }
    ledgers.set(a.journal, decisions);
  }
  ledgers.set(GATEWAY.topic, gatewayLines);
  const byId = new Map(skills.map((s) => [s.id, s]));
  const chain: RewardsChain = {
    chainId: async () => 296,
    tokenBalance: async (account) => (account === PLATFORM ? (options.balance ?? 4_000_000n) : 0n),
    canReceive: async () => true,
    skillIds: async () => skills.map((s) => s.id),
    latest: async (id) => ({ version: "1.0.0", status: byId.get(id)!.status }),
    creatorOf: async (id) => byId.get(id)!.creator,
    tally: async (id) => byId.get(id)!.tally,
    accountOf: async (address) => {
      if (address === GATEWAY.key) return GATEWAY.account;
      for (const a of agents) {
        if (a.key === address) return a.account;
        if (a.owner === address) return a.ownerAccount;
      }
      for (const s of skills) {
        if (s.creator === address) return s.creatorAccount;
        if (s.machine?.key === address) return s.machine.account;
      }
      return null;
    },
    admittedKeys: async (role) => (role === "inference" ? [GATEWAY.key] : []).concat(skills.filter((s) => `skill:${s.id}` === role && s.machine).map((s) => s.machine!.key)),
    ledgerTopicOf: async (account) => (account === GATEWAY.account ? GATEWAY.topic : (agents.find((a) => a.account === account)?.journal ?? skills.find((s) => s.machine?.account === account)?.machine?.topic ?? null)),
    topicMessages: async (topicId) => {
      if (topicId === SKILLS_TOPIC) {
        skillsTopicReads++;
        if (skillsTopicReads > 1 && options.topicAfterPlan) return options.topicAfterPlan;
        return options.skillsTopic ?? [register];
      }
      return ledgers.get(topicId) ?? [];
    },
    settlement: async (txId) => settlements.get(txId) ?? null,
    transferWithMemo: async (_account, memo) => (options.paidMemo && memo === options.paidMemo ? `${PLATFORM}-1796489000-000000000` : null),
    vaults: async () => agents.map((a, i) => ({ vault: `0x${String(i + 1).padStart(40, "a")}`, owner: a.owner })),
    agentRegistrations: async (vault) => {
      const a = agents[Number(vault.slice(-1)) - 1];
      return a ? [{ agent: a.key, host: a.host, templateHash: templateHash(a.template).toLowerCase() }] : [];
    },
    isAdmitted: async (key, role) => role === "fleet-host" && (options.admittedHosts ?? [HOST]).includes(key),
  };
  return chain;
}

function fakeWriter() {
  const calls: Array<{ op: string; args: unknown }> = [];
  let made = 0;
  const writer: RewardsWriter = {
    transfer: async (input) => {
      calls.push({ op: "transfer", args: input });
      return { txId: `${PLATFORM}-1796489001-000000000` };
    },
    submit: async (topicId, bytes) => {
      calls.push({ op: "submit", args: { topicId, json: JSON.parse(new TextDecoder().decode(bytes)) } });
      return { txId: `${PLATFORM}-1796489002-000000000`, sequenceNumber: 9 };
    },
    close: () => calls.push({ op: "close", args: null }),
  };
  return { calls, factory: () => (made++, writer), made: () => made };
}

const ourList = { network: "hedera-testnet", templates: ["sentinel", "smart-dca-plus", "threshold-order"].map((id) => ({ id, creator: "0.0.11735545", recipe: `${id}.ts`, reviewed: "2026-12-05" })) };

function setup(list: unknown = ourList): { deployments: string; accounts: string; templates: string } {
  const d = tempDeployments((doc) => {
    doc.topics.skills = SKILLS_TOPIC;
  });
  const accounts = join(d.dir, "accounts.json");
  writeFileSync(accounts, JSON.stringify({ $comment: "test", team: ["0.0.11735545"], platform: [PLATFORM], operators: ["0.0.11735542"] }));
  const templates = join(d.dir, "template-creators.json");
  writeFileSync(templates, JSON.stringify(list));
  return { deployments: d.path, accounts, templates };
}

const sendEnv = { PLATFORM_ACCOUNT_ID: PLATFORM, PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY };

async function run(argv: string[], env: Record<string, string>, chain: RewardsChain, w = fakeWriter(), list: unknown = ourList) {
  const { deployments, accounts, templates } = setup(list);
  const io = capture();
  const code = await rewardsEpochCli([...argv, "--deployments", deployments, "--accounts", accounts, "--templates", templates], { env, out: io.out, err: io.err }, { chain: () => chain, writer: w.factory, now: () => NOW_MS });
  return { code, text: io.text(), w };
}

describe("rewards-epoch: the dry run", () => {
  it("plans from Hedera, prints every skill and exclusion, and sends nothing (no key needed)", async () => {
    const { code, text, w } = await run([], {}, fakeChain([theirs, ours, flagged]));
    expect(code).toBe(0);
    expect(w.made()).toBe(0);
    expect(text).toContain("dry run (nothing is sent)");
    expect(text).toContain("epoch 1, rule v2, window 1796427302.948771104 to 1796489000.000000000");
    expect(text).toContain("pool 2.00 USDC");
    expect(text).toContain("split: skills 1.40 USDC (rule v1), agent templates 0.60 USDC (30 %)");
    expect(text).toMatch(/video-cut 1\.0\.0: verified; votes 2, average rating 4\.50; paid calls 2; weight 1800; .* paid 0\.70 USDC to 0\.0\.9000001/);
    expect(text).toMatch(/our-skill .* excluded \(ours: team\), its 0\.70 USDC stays in the pool/);
    expect(text).toMatch(/trapped-demo .* excluded \(flagged\)/);
    expect(text).toMatch(/smart-dca-plus: not validated .* agents 0; paid AI decisions 0; weight 0; creator 0\.0\.11735545 => excluded \(not-validated\)/);
    expect(text).toContain("payouts: 0.0.9000001 0.70 USDC; paid 0.70 USDC, stays in the pool 1.30 USDC");
    expect(text).toContain('memo "sealcell rewards-epoch 1 from 1796427302.948771104"');
  });

  it("is the default; --dry-run with --send is bad usage", async () => {
    expect((await run(["--dry-run"], sendEnv, fakeChain([theirs]))).w.made()).toBe(0);
    expect((await run(["--dry-run", "--send"], sendEnv, fakeChain([theirs]))).code).toBe(2);
  });

  it("refuses any network but Hedera testnet", async () => {
    const { code, text } = await run([], { HEDERA_NETWORK: "mainnet" }, fakeChain([theirs]));
    expect(code).toBe(1);
    expect(text).toMatch(/testnet only/);
    const relay = fakeChain([theirs]);
    relay.chainId = async () => 295;
    expect((await run([], {}, relay)).code).toBe(1);
  });
});

describe("rewards-epoch: --send", () => {
  it("pays every share in one transfer, then writes one rewards-epoch message naming it", async () => {
    const { code, text, w } = await run(["--send"], sendEnv, fakeChain([theirs, ours, flagged]));
    expect(code).toBe(0);
    expect(w.calls.map((c) => c.op)).toEqual(["transfer", "submit", "close"]);
    expect(w.calls[0]?.args).toEqual({ tokenId: "0.0.429274", from: PLATFORM, payouts: [{ account: "0.0.9000001", amount: 700_000n }], memo: "sealcell rewards-epoch 1 from 1796427302.948771104" });
    const posted = w.calls[1]?.args as { topicId: string; json: unknown };
    expect(posted.topicId).toBe(SKILLS_TOPIC);
    const m = RewardsEpochV2MessageSchema.parse(posted.json);
    expect(m).toMatchObject({ epoch: 1, rule: "v2", transferTxId: `${PLATFORM}-1796489001-000000000`, payouts: [{ account: "0.0.9000001", amount: "700000" }], pool: { amount: "2000000", skillsAmount: "1400000", templatesAmount: "600000", paid: "700000", remainder: "1300000" } });
    expect(m.templates.map((t) => [t.id, t.excluded])).toEqual([
      ["sentinel", "not-validated"],
      ["smart-dca-plus", "not-validated"],
      ["threshold-order", "not-validated"],
    ]);
    expect(m.skills.map((s) => [s.id, s.excluded])).toEqual([
      ["our-skill", "ours"],
      ["trapped-demo", "flagged"],
      ["video-cut", null],
    ]);
    for (const form of keyForms(FAKE_PLATFORM_KEY)) expect(text).not.toContain(form);
  });

  it("with nothing to pay, writes the message with no payout and sends no transfer", async () => {
    const { code, w } = await run(["--send"], sendEnv, fakeChain([{ ...theirs, tally: { votes: 0n, totalWeight: 0n, weightedRatingSum: 0n } }]));
    expect(code).toBe(0);
    expect(w.calls.map((c) => c.op)).toEqual(["submit", "close"]);
    const m = RewardsEpochV2MessageSchema.parse((w.calls[0]?.args as { json: unknown }).json);
    expect(m.payouts).toEqual([]);
    expect(m.transferTxId).toBeNull();
    expect(m.skills[0]?.excluded).toBe("no-vote");
  });

  it("refuses a window an epoch already covers, a transfer already made, and a topic that moved", async () => {
    const reg: TopicMessage = { sequenceNumber: 1, consensusTimestamp: "1796427302.948771104", payerAccountId: PLATFORM, bytes: enc({ p: "hcs-2" }) };
    const done = enc({ v: 1, type: "rewards-epoch", epoch: 1, rule: "v1", from: "1796427302.948771104", to: "1796489000.000000000", token: "0.0.429274", platform: PLATFORM, pool: { balance: "0", reserve: "0", shareBps: 5000, cap: "0", amount: "0", paid: "0", remainder: "0" }, skills: [], payouts: [], transferTxId: null });
    const covered = await run(["--send"], sendEnv, fakeChain([theirs], { skillsTopic: [reg, { sequenceNumber: 2, consensusTimestamp: "1796489000.100000000", payerAccountId: PLATFORM, bytes: done }] }));
    expect(covered.code).toBe(1);
    expect(covered.text).toMatch(/already covers/);
    expect(covered.w.made()).toBe(0);

    const paid = await run(["--send"], sendEnv, fakeChain([theirs], { paidMemo: "sealcell rewards-epoch 1 from 1796427302.948771104" }));
    expect(paid.code).toBe(1);
    expect(paid.text).toMatch(/already paid/);
    expect(paid.w.made()).toBe(0);

    const moved = await run(["--send"], sendEnv, fakeChain([theirs], { topicAfterPlan: [reg, { sequenceNumber: 2, consensusTimestamp: "1796488000.000000001", payerAccountId: PLATFORM, bytes: enc({ ...JSON.parse(new TextDecoder().decode(done)), to: "1796488000.000000000" }) }] }));
    expect(moved.code).toBe(1);
    expect(moved.text).toMatch(/moved/);
    expect(moved.w.made()).toBe(0);
  });

  it("refuses a platform key that is also another role's key, and a missing key", async () => {
    const reused = await run(["--send"], { ...sendEnv, VERIFIER_PRIVATE_KEY: FAKE_PLATFORM_KEY.slice(2).toUpperCase() }, fakeChain([theirs]));
    expect(reused.code).toBe(1);
    expect(reused.text).toMatch(/same key as VERIFIER_PRIVATE_KEY/);
    expect(reused.w.made()).toBe(0);
    for (const form of keyForms(FAKE_PLATFORM_KEY)) expect(reused.text).not.toContain(form);

    const other = await run(["--send"], { ...sendEnv, VERIFIER_PRIVATE_KEY: FAKE_VERIFIER_KEY }, fakeChain([theirs]));
    expect(other.code).toBe(0);

    const none = await run(["--send"], { PLATFORM_ACCOUNT_ID: PLATFORM }, fakeChain([theirs]));
    expect(none.code).toBe(1);
    expect(none.text).toMatch(/needs PLATFORM_PRIVATE_KEY/);
  });

  it("reads the pool settings from the environment", async () => {
    const { text } = await run([], { REWARDS_RESERVE_USDC: "1", REWARDS_POOL_SHARE: "1", REWARDS_MAX_USDC: "0.5" }, fakeChain([theirs]));
    expect(text).toContain("reserve 1.00 USDC; share 100 %; cap 0.50 USDC => pool 0.50 USDC");
    expect((await run([], { REWARDS_POOL_SHARE: "2" }, fakeChain([theirs]))).code).toBe(1);
  });
});

describe("rewards-epoch: agent templates (rule v2)", () => {
  const theirList = { network: "hedera-testnet", templates: [{ id: "smart-dca-plus", creator: "0.0.9000005", recipe: "smartDcaPlus.ts", reviewed: "2026-12-05" }, ...ourList.templates.filter((t) => t.id !== "smart-dca-plus")] };

  it("pays a validated, used template's outside creator its part, in the same transfer as the skills", async () => {
    const { code, text, w } = await run(["--send"], sendEnv, fakeChain([theirs], { agents: [dca] }), fakeWriter(), theirList);
    expect(code).toBe(0);
    expect(text).toMatch(/gateway: 0\.0\.9200001 \(ledger 0\.0\.9200002\); revenue lines in the window 3, not settled 0/);
    expect(text).toMatch(/smart-dca-plus: validated \(host 0x0+f1 admitted now\); agents 1; paid AI decisions 3; weight 3; creator 0\.0\.9000005 => paid 0\.60 USDC to 0\.0\.9000005/);
    expect(w.calls[0]?.args).toMatchObject({ payouts: [{ account: "0.0.9000001", amount: 1_400_000n }, { account: "0.0.9000005", amount: 600_000n }] });
    const m = RewardsEpochV2MessageSchema.parse((w.calls[1]?.args as { json: unknown }).json);
    expect(m.templates.find((t) => t.id === "smart-dca-plus")).toEqual({
      id: "smart-dca-plus",
      templateHash: templateHash("smart-dca-plus").toLowerCase(),
      creatorAccount: "0.0.9000005",
      validatedBy: HOST,
      agents: 1,
      paidDecisions: 3,
      weight: "3",
      share: "600000",
      recipient: "0.0.9000005",
      excluded: null,
    });
    expect(m.pool).toMatchObject({ paid: "2000000", remainder: "0" });
    expect(m.templateCreators).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("never pays our own template (today's case): its share is shown and stays in the pool", async () => {
    const { code, text } = await run([], {}, fakeChain([theirs], { agents: [dca] }));
    expect(code).toBe(0);
    expect(text).toMatch(/smart-dca-plus: validated .* paid AI decisions 3; weight 3; creator 0\.0\.11735545 => excluded \(ours: team\), its 0\.60 USDC stays in the pool/);
    expect(text).toContain("payouts: 0.0.9000001 1.40 USDC; paid 1.40 USDC, stays in the pool 0.60 USDC");
  });

  it("does not count a template whose hosts are not admitted now, nor its creator's own agents", async () => {
    const revoked = await run([], {}, fakeChain([], { agents: [dca], admittedHosts: [] }), fakeWriter(), theirList);
    expect(revoked.text).toMatch(/smart-dca-plus: not validated .* agents 1; paid AI decisions 3; weight 0; .* excluded \(not-validated\)/);
    const selfList = { network: "hedera-testnet", templates: [{ id: "smart-dca-plus", creator: "0.0.700", recipe: "smartDcaPlus.ts", reviewed: "2026-12-05" }] };
    const self = await run([], {}, fakeChain([], { agents: [dca] }), fakeWriter(), selfList);
    expect(self.text).toMatch(/smart-dca-plus: validated .* paid AI decisions 0; weight 0; .* excluded \(no-paid-decision\)/);
    expect(self.text).toMatch(/the creator's own 3/);
  });

  it("shows an agent of an unlisted template with no creator, its share kept", async () => {
    const { text } = await run([], {}, fakeChain([], { agents: [{ ...dca, template: "copy-trader" }] }));
    expect(text).toMatch(/0x[0-9a-f]{64}: validated .* paid AI decisions 3; weight 3; creator not listed => excluded \(no-creator-account\), its 0\.60 USDC stays in the pool/);
  });

  it("reads the templates' part from the environment and refuses a bad list", async () => {
    const half = await run([], { REWARDS_TEMPLATE_SHARE: "0.5" }, fakeChain([theirs]));
    expect(half.text).toContain("split: skills 1.00 USDC (rule v1), agent templates 1.00 USDC (50 %)");
    expect((await run([], { REWARDS_TEMPLATE_SHARE: "1.5" }, fakeChain([theirs]))).text).toMatch(/REWARDS_TEMPLATE_SHARE must be/);
    const dup = await run([], {}, fakeChain([theirs]), fakeWriter(), { network: "hedera-testnet", templates: [ourList.templates[0], ourList.templates[0]] });
    expect(dup.code).toBe(1);
    expect(dup.text).toMatch(/listed twice/);
    const key = await run([], {}, fakeChain([theirs]), fakeWriter(), { network: "hedera-testnet", templates: [{ ...ourList.templates[0], creator: "0xabc" }] });
    expect(key.code).toBe(1);
  });
});

describe("our accounts", () => {
  it("reads every role of the indexer's accounts file as ours", async () => {
    const { readOurAccounts, DEFAULT_ACCOUNTS_FILE } = await import("../src/rewards/cli.ts");
    const { REPO_ROOT } = await import("./helpers.ts");
    const ours = readOurAccounts(join(REPO_ROOT, DEFAULT_ACCOUNTS_FILE));
    expect(ours.get("0.0.11735545")).toBe("team");
    expect(ours.get(PLATFORM)).toBe("platform");
    expect([...ours.keys()].every((id) => /^0\.0\.\d+$/.test(id))).toBe(true);
  });
});
