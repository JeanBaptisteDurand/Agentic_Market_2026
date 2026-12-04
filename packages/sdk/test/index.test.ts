import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, expectTypeOf, it } from "vitest";
import * as sdk from "../src/index.ts";
import type {
  AgentDetail,
  AgentState,
  AgentsJson,
  BirthCertificate,
  BridgeStatus,
  Deployments,
  FleetApproveOutput,
  FleetLaunchOutput,
  FleetListOutput,
  FleetLogsOutput,
  FleetPauseOutput,
  FleetPlanOutput,
  FleetResponse,
  FleetResumeOutput,
  FleetStatusOutput,
  FleetStopOutput,
  FleetTestSentinelOutput,
  FleetTestVaultOutput,
  FleetTopupOutput,
  JournalMessage,
  LedgerLine,
  LedgerLineMessage,
  MachinesTopicMessage,
  OrderMessage,
  Receipt,
  SkillManifest,
  SkillsTopicMessage,
  Template,
  VaultRules,
  VerifyReportMessage,
} from "../src/index.ts";

describe("@am/sdk exports", () => {
  it("exports a zod schema for every data contract of the brief", () => {
    const schemas = [
      "DeploymentsSchema",
      "VaultDeploymentSchema",
      "SkillManifestSchema",
      "ReceiptSchema",
      "SignedReceiptSchema",
      "LedgerLineSchema",
      "BirthCertificateSchema",
      "SignedBirthCertificateSchema",
      "VaultRulesSchema",
      "FleetResponseSchema",
      "AgentDetailSchema",
      "TemplateSchema",
      "TemplatesResponseSchema",
      "AgentsJsonSchema",
      "AgentStateSchema",
      "BridgeStatusSchema",
      "MachinesTopicMessageSchema",
      "SkillsTopicMessageSchema",
      "VerifyReportMessageSchema",
      "LedgerLineMessageSchema",
      "JournalMessageSchema",
      "OrderMessageSchema",
      "HcsMessageSchema",
      "Erc8004RegistrationSchema",
      "FleetListOutputSchema",
      "FleetPlanOutputSchema",
      "FleetLaunchOutputSchema",
      "FleetStatusOutputSchema",
      "FleetLogsOutputSchema",
      "FleetPauseOutputSchema",
      "FleetResumeOutputSchema",
      "FleetStopOutputSchema",
      "FleetTopupOutputSchema",
      "FleetTestVaultOutputSchema",
      "FleetTestSentinelOutputSchema",
      "FleetApproveOutputSchema",
    ];
    const exported = sdk as unknown as Record<string, { safeParse?: unknown }>;
    for (const name of schemas) expect(typeof exported[name]?.safeParse, name).toBe("function");
  });

  it("exports the libraries", () => {
    for (const name of [
      "toLongZeroAddress",
      "hashscanTransactionUrl",
      "parseUsdc",
      "formatUsdc",
      "createJsonRpcClient",
      "createMirrorNodeClient",
      "canonicalJson",
      "rulesHash",
      "buildReceipt",
      "signReceipt",
      "verifyReceipt",
      "receiptHash",
      "ledgerLineFromReceipt",
      "serviceChangeLine",
      "decideSpend",
      "createSpendGuard",
      "checkPayTo",
      "filterReason",
      "hpkeSeal",
      "hpkeOpen",
      "sealRequest",
      "openRequest",
      "deriveAgentState",
      "encodeHcsMessage",
      "decodeHcsMessage",
    ]) {
      expect(typeof (sdk as unknown as Record<string, unknown>)[name], name).toBe("function");
    }
  });

  it("exports the types under the names of the brief", () => {
    expectTypeOf<AgentState>().toEqualTypeOf<"no-agent" | "starting" | "running" | "paused" | "stopped" | "error" | "offline">();
    expectTypeOf<Deployments["chainId"]>().toEqualTypeOf<296>();
    expectTypeOf<Receipt["amount"]>().toEqualTypeOf<string>();
    expectTypeOf<SkillManifest["runtime"]>().toEqualTypeOf<"sealed" | "local">();
    expectTypeOf<LedgerLine["kind"]>().toEqualTypeOf<"revenue" | "usdc-cost" | "hbar-fee" | "offchain-cost" | "service-change">();
    expectTypeOf<BirthCertificate["bornAt"]>().toEqualTypeOf<number>();
    expectTypeOf<VaultRules["version"]>().toEqualTypeOf<1>();
    expectTypeOf<FleetResponse["source"]>().toEqualTypeOf<"indexer" | "mirror node">();
    expectTypeOf<AgentDetail["journal"]>().toBeArray();
    expectTypeOf<Template["sentence"]>().toEqualTypeOf<string>();
    expectTypeOf<AgentsJson["version"]>().toEqualTypeOf<1>();
    expectTypeOf<BridgeStatus["version"]>().toEqualTypeOf<1>();
    expectTypeOf<MachinesTopicMessage["type"]>().toEqualTypeOf<"machine-proof" | "machine-verdict">();
    expectTypeOf<SkillsTopicMessage["op"]>().toEqualTypeOf<"register" | "update" | "delete">();
    expectTypeOf<VerifyReportMessage["type"]>().toEqualTypeOf<"verify-report">();
    expectTypeOf<LedgerLineMessage["type"]>().toEqualTypeOf<"ledger-line">();
    expectTypeOf<JournalMessage["type"]>().toEqualTypeOf<
      "born" | "decision" | "action" | "refusal" | "alert" | "order-ack" | "approval-request" | "error"
    >();
    expectTypeOf<OrderMessage["type"]>().toEqualTypeOf<"set-rules" | "pause" | "resume" | "stop" | "test-vault" | "test-sentinel">();
    expectTypeOf<Receipt["skillVersion"]>().toEqualTypeOf<string>();
    for (const ok of [
      true as FleetListOutput["ok"],
      true as FleetPlanOutput["ok"],
      true as FleetLaunchOutput["ok"],
      true as FleetStatusOutput["ok"],
      true as FleetLogsOutput["ok"],
      true as FleetPauseOutput["ok"],
      true as FleetResumeOutput["ok"],
      true as FleetStopOutput["ok"],
      true as FleetTopupOutput["ok"],
      true as FleetTestVaultOutput["ok"],
      true as FleetTestSentinelOutput["ok"],
      true as FleetApproveOutput["ok"],
    ]) {
      expectTypeOf(ok).toEqualTypeOf<boolean>();
    }
  });
});

describe("plain Node", () => {
  // A child process loads viem, zod and hpke from source: slow on a loaded machine, hence the long timeout.
  it("runs the TypeScript sources directly (erasable syntax only), as the other lanes do", { timeout: 60_000 }, () => {
    const index = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const script = `const m = await import(${JSON.stringify(index)});
      const r = m.buildVaultRules({ template: "smart-dca-plus", tokens: [{ token: "0.0.5449", dailyCap: 2000000n, maxPerOp: 500000n }], topUpToken: "0.0.5449", topUpDailyCap: 0n, recipients: [], endsAt: 1796947200 });
      console.log(m.BRAND.name, m.rulesHash(r).length, m.hashscanTransactionUrl("0.0.5@1796947200.000000001"));`;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 55_000 }).trim();
    expect(out).toBe("sealcell 66 https://hashscan.io/testnet/transaction/0.0.5-1796947200-000000001");
  });
});
