import { describe, expect, it } from "vitest";
import { USDC_ACCOUNTS, associateUsdcCli } from "../src/cli/associateUsdc.ts";
import { FAKE_CREATOR_KEY, FAKE_PLATFORM_KEY, capture, keyForms } from "./helpers.ts";

const ENV = { PLATFORM_ACCOUNT_ID: "0.0.7001", PLATFORM_PRIVATE_KEY: FAKE_PLATFORM_KEY, SKILL_CREATOR_ACCOUNT_ID: "0.0.7002", SKILL_CREATOR_PRIVATE_KEY: FAKE_CREATOR_KEY };

describe("associate-usdc", () => {
  it("lists the accounts that receive a split, a grant or pay: platform, operator, creator, faucet, demo runner", () => {
    expect(USDC_ACCOUNTS.map((a) => a.idName)).toEqual(["PLATFORM_ACCOUNT_ID", "OPERATOR_ID", "SKILL_CREATOR_ACCOUNT_ID", "FAUCET_ACCOUNT_ID", "DEMO_RUNNER_ACCOUNT_ID"]);
  });

  it("associates only what is not associated yet, each with its own key, then checks the mirror node", async () => {
    const associated = new Set(["0.0.7001"]);
    const sent: string[] = [];
    const io = capture();
    const code = await associateUsdcCli(["--only", "platform,creator"], { env: ENV, ...io }, {
      usdcBalance: async (_env, id) => (associated.has(id) ? 0n : null),
      associate: async (_env, spec) => {
        sent.push(spec.keyName!);
        associated.add("0.0.7002");
        return { txId: "0.0.7002-1796380000-000000001" };
      },
      delayMs: 0,
    });
    expect(code).toBe(0);
    expect(sent).toEqual(["SKILL_CREATOR_PRIVATE_KEY"]);
    expect(io.text()).toContain("platform (PLATFORM_ACCOUNT_ID): already associated");
    expect(io.text()).toContain("skill creator (SKILL_CREATOR_ACCOUNT_ID): associated https://hashscan.io/testnet/transaction/0.0.7002-1796380000-000000001; check ok");
    for (const key of [FAKE_PLATFORM_KEY, FAKE_CREATOR_KEY]) for (const form of keyForms(key)) expect(io.text()).not.toContain(form);
  });

  it("dry run: reads only; an account without its settings is skipped and counted", async () => {
    const io = capture();
    const code = await associateUsdcCli(["--dry-run"], { env: ENV, ...io }, { usdcBalance: async () => null, associate: async () => { throw new Error("must not send"); } });
    expect(code).toBe(1);
    expect(io.text()).toContain("would associate Circle USDC (signed by PLATFORM_PRIVATE_KEY)");
    expect(io.text()).toContain("machine operator: skipped (OPERATOR_ID, OPERATOR_KEY not set)");
  });

  it("refuses mainnet", async () => {
    const io = capture();
    expect(await associateUsdcCli([], { env: { ...ENV, HEDERA_NETWORK: "mainnet" }, ...io })).toBe(1);
    expect(io.text()).toContain("testnet only");
  });
});
