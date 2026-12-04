/**
 * docs/contracts/ and the code cannot drift: every JSON example marked
 * `<!-- schema: XxxSchema -->` must parse with that schema, and the test vectors printed in
 * the pages must be what the code computes.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as sdk from "../src/index.ts";

const DOCS = fileURLToPath(new URL("../../../docs/contracts/", import.meta.url));
const read = (name: string) => readFileSync(`${DOCS}${name}`, "utf8");
const pages = readdirSync(DOCS).filter((f) => f.endsWith(".md"));
const EXAMPLE_RE = /<!-- schema: (\w+) -->\s*```json\n([\s\S]*?)```/g;

type Parser = { safeParse: (v: unknown) => { success: boolean; error?: { issues: Array<{ path: PropertyKey[]; message: string }> } } };

describe("docs/contracts examples", () => {
  it("has the five pages of the brief, the fleet host API, the machines' API, the skill machine, the data seller, the measurement, the demo services and an index", () => {
    expect(pages.sort()).toEqual(["README.md", "data-seller.md", "deployments.md", "enclave-api.md", "fleet-api.md", "fleet-host-api.md", "fleet-tools.md", "hcs-messages.md", "measurement.md", "receipts.md", "services.md", "skill-machine.md"]);
  });

  for (const page of pages) {
    const examples = [...read(page).matchAll(EXAMPLE_RE)];
    // The index and the fleet host API (its bodies are checked by the fleet host's own tests) carry no schema examples.
    if (page !== "README.md" && page !== "fleet-host-api.md") {
      it(`${page} has examples`, () => expect(examples.length).toBeGreaterThan(0));
    }
    examples.forEach(([, schemaName, json], i) => {
      it(`${page} example ${i + 1} parses with ${schemaName}`, () => {
        const schema = (sdk as unknown as Record<string, Parser | undefined>)[schemaName!];
        expect(schema, `${schemaName} is exported by @am/sdk`).toBeDefined();
        const result = schema!.safeParse(JSON.parse(json!));
        const issues = result.error?.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ");
        expect(result.success, issues).toBe(true);
      });
    });
  }
});

describe("docs/contracts test vectors", () => {
  it("hcs-messages.md prints the canonical rules bytes and their hash", () => {
    const rules = sdk.buildVaultRules({
      template: "smart-dca-plus",
      tokens: [
        { token: sdk.HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId, dailyCap: 2_000_000n, maxPerOp: 500_000n },
        { token: sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId, dailyCap: 400_000n, maxPerOp: 400_000n },
      ],
      topUpToken: sdk.HEDERA_TESTNET_EXTERNAL.usdc.tokenId,
      topUpDailyCap: 400_000n,
      recipients: [],
      routerV2: sdk.HEDERA_TESTNET_EXTERNAL.saucerswap.swapRouterV2.address,
      routerV1: sdk.HEDERA_TESTNET_EXTERNAL.saucerswap.routerV1.address,
      endsAt: new Date("2026-12-11T00:00:00Z"),
      swapRoutes: [
        { venue: "V2", path: sdk.swapPathV2([sdk.HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId, sdk.WHBAR_TOKEN_ID], [3000]) },
        { venue: "V1", path: sdk.swapPathV1([sdk.HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId, sdk.WHBAR_TOKEN_ID]) },
      ],
    });
    const page = read("hcs-messages.md");
    expect(page).toContain(sdk.canonicalRulesJson(rules));
    expect(page).toContain(sdk.rulesHash(rules));
  });

  it("receipts.md prints the receipt and birth certificate digests the code computes", () => {
    const page = read("receipts.md");
    const receipt = sdk.buildReceipt({
      role: "skill:video-cut",
      skillVersion: "1.0.0",
      payer: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
      amount: 50_000n,
      payment: "0.0.6514537-1796900000-123456789",
      requestHash: sdk.hashBody("example request body"),
      responseHash: sdk.hashBody("example response body"),
      timestamp: 1796900000,
      nonce: `0x${"ab".repeat(32)}`,
    });
    expect(page).toContain(sdk.receiptHash(receipt));
    expect(page).toContain(receipt.requestHash);
    expect(page).toContain(sdk.RECEIPT_TYPE_STRING);
    const certificate = sdk.buildBirthCertificate({
      agent: "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
      owner: "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
      templateId: "smart-dca-plus",
      rulesHash: "0x84dbe720533a2bbeb14259414747f32023ed52fa10201837d07c0e7729ad809c",
      vault: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
      bornAt: 1796950800,
    });
    expect(page).toContain(sdk.birthCertificateHash(certificate));
    expect(page).toContain(sdk.BIRTH_CERTIFICATE_TYPE_STRING);
    expect(page).toContain(sdk.EIP712_DOMAIN_TYPE);
  });

  it("fleet-tools.md names exactly the I15 spend tools", () => {
    const page = read("fleet-tools.md");
    const spendRows = page
      .split("\n")
      .filter((line) => line.startsWith("| `fleet_") && line.includes("**yes**"))
      .map((line) => line.split("`")[1]);
    expect(spendRows.sort()).toEqual([...sdk.FLEET_SPEND_TOOLS].sort());
  });
});
