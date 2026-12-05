import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { LedgerLineMessageSchema, encodeHcsMessage } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { rewardsEpochCli, type RewardsWriter } from "../src/rewards/cli.ts";
import { RewardsEpochMessageSchema, type TopicMessage } from "../src/rewards/message.ts";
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

/** A fake Hedera: the skills topic, the skills, their machines' ledgers and settlements; records every read. */
function fakeChain(skills: Skill[], options: { balance?: bigint; skillsTopic?: TopicMessage[]; paidMemo?: string | null; topicAfterPlan?: TopicMessage[] } = {}) {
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
      for (const s of skills) {
        if (s.creator === address) return s.creatorAccount;
        if (s.machine?.key === address) return s.machine.account;
      }
      return null;
    },
    admittedKeys: async (role) => skills.filter((s) => `skill:${s.id}` === role && s.machine).map((s) => s.machine!.key),
    ledgerTopicOf: async (account) => skills.find((s) => s.machine?.account === account)?.machine?.topic ?? null,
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

function setup(): { deployments: string; accounts: string } {
  const d = tempDeployments((doc) => {
    doc.topics.skills = SKILLS_TOPIC;
  });
  const accounts = join(d.dir, "accounts.json");
  writeFileSync(accounts, JSON.stringify({ $comment: "test", team: ["0.0.11735545"], platform: [PLATFORM], operators: ["0.0.11735542"] }));
  return { deployments: d.path, accounts };
}

const sendEnv = { PLATFORM_ACCOUNT_ID: PLATFORM, PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY };

async function run(argv: string[], env: Record<string, string>, chain: RewardsChain, w = fakeWriter()) {
  const { deployments, accounts } = setup();
  const io = capture();
  const code = await rewardsEpochCli([...argv, "--deployments", deployments, "--accounts", accounts], { env, out: io.out, err: io.err }, { chain: () => chain, writer: w.factory, now: () => NOW_MS });
  return { code, text: io.text(), w };
}

describe("rewards-epoch: the dry run", () => {
  it("plans from Hedera, prints every skill and exclusion, and sends nothing (no key needed)", async () => {
    const { code, text, w } = await run([], {}, fakeChain([theirs, ours, flagged]));
    expect(code).toBe(0);
    expect(w.made()).toBe(0);
    expect(text).toContain("dry run (nothing is sent)");
    expect(text).toContain("epoch 1, rule v1, window 1796427302.948771104 to 1796489000.000000000");
    expect(text).toContain("pool 2.00 USDC");
    expect(text).toMatch(/video-cut 1\.0\.0: verified; votes 2, average rating 4\.50; paid calls 2; weight 1800; .* paid 1\.00 USDC to 0\.0\.9000001/);
    expect(text).toMatch(/our-skill .* excluded \(ours: team\), its 1\.00 USDC stays in the pool/);
    expect(text).toMatch(/trapped-demo .* excluded \(flagged\)/);
    expect(text).toContain("payouts: 0.0.9000001 1.00 USDC; paid 1.00 USDC, stays in the pool 1.00 USDC");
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
    expect(w.calls[0]?.args).toEqual({ tokenId: "0.0.429274", from: PLATFORM, payouts: [{ account: "0.0.9000001", amount: 1_000_000n }], memo: "sealcell rewards-epoch 1 from 1796427302.948771104" });
    const posted = w.calls[1]?.args as { topicId: string; json: unknown };
    expect(posted.topicId).toBe(SKILLS_TOPIC);
    const m = RewardsEpochMessageSchema.parse(posted.json);
    expect(m).toMatchObject({ epoch: 1, transferTxId: `${PLATFORM}-1796489001-000000000`, payouts: [{ account: "0.0.9000001", amount: "1000000" }], pool: { amount: "2000000", paid: "1000000", remainder: "1000000" } });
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
    const m = RewardsEpochMessageSchema.parse((w.calls[0]?.args as { json: unknown }).json);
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
