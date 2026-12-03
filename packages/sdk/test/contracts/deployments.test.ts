import { describe, expect, it } from "vitest";
import { HEDERA_TESTNET_EXTERNAL } from "../../src/constants.ts";
import {
  DeploymentsSchema,
  MissingDeploymentError,
  VaultDeploymentSchema,
  requireContract,
  requireContractId,
  requireTopic,
} from "../../src/contracts/deployments.ts";

const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

/** The shape of COMMON.md, with real-looking values in place of "0x…" and "0.0.x". */
export const exampleDeployments = {
  network: "hedera-testnet",
  chainId: 296,
  updatedAt: "2026-12-04T10:00:00Z",
  contracts: {
    EnclaveRegistry: { address: "0x00000000000000000000000000000000006b1a01", contractId: "0.0.7019009", deployTx: tx(1) },
    SkillRegistry: { address: "0x00000000000000000000000000000000006b1a02", contractId: "0.0.7019010", deployTx: tx(2) },
    ReceiptVotes: { address: "0x00000000000000000000000000000000006b1a03", contractId: "0.0.7019011", deployTx: tx(3) },
  },
  external: HEDERA_TESTNET_EXTERNAL,
  topics: { machines: "0.0.7019020", skills: "0.0.7019021", verify: "0.0.7019022" },
};

describe("deployments/hedera-testnet.json", () => {
  it("parses the format of COMMON.md", () => {
    const parsed = DeploymentsSchema.parse(exampleDeployments);
    expect(requireContract(parsed, "EnclaveRegistry").contractId).toBe("0.0.7019009");
    expect(requireTopic(parsed, "machines")).toBe("0.0.7019020");
  });

  it("accepts a partly deployed file, and says clearly what is missing", () => {
    const partial = DeploymentsSchema.parse({
      ...exampleDeployments,
      contracts: { EnclaveRegistry: exampleDeployments.contracts.EnclaveRegistry },
      topics: {},
    });
    expect(() => requireContract(partial, "ReceiptVotes")).toThrow(MissingDeploymentError);
    expect(() => requireTopic(partial, "skills")).toThrow(/skills topic/);
  });

  it("accepts what contracts/script/record-deployment.mjs writes before the topics exist", () => {
    const fresh = DeploymentsSchema.parse({ ...exampleDeployments, topics: { machines: "", skills: "", verify: "" } });
    expect(() => requireTopic(fresh, "machines")).toThrow(MissingDeploymentError);
    const offline = DeploymentsSchema.parse({
      ...exampleDeployments,
      contracts: { EnclaveRegistry: { ...exampleDeployments.contracts.EnclaveRegistry, contractId: "" } },
    });
    expect(requireContract(offline, "EnclaveRegistry").address).toBe(exampleDeployments.contracts.EnclaveRegistry.address);
    expect(() => requireContractId(offline, "EnclaveRegistry")).toThrow(/no 0.0.x id yet/);
    expect(requireContractId(DeploymentsSchema.parse(exampleDeployments), "ReceiptVotes")).toBe("0.0.7019011");
  });

  it("accepts an extra contract, for example a vault factory", () => {
    const parsed = DeploymentsSchema.parse({
      ...exampleDeployments,
      contracts: { ...exampleDeployments.contracts, AgentVaultFactory: exampleDeployments.contracts.ReceiptVotes },
    });
    expect(requireContract(parsed, "AgentVaultFactory").address).toBe(exampleDeployments.contracts.ReceiptVotes.address);
  });

  it("refuses another network, a placeholder and a bad checksum", () => {
    expect(DeploymentsSchema.safeParse({ ...exampleDeployments, chainId: 295 }).success).toBe(false);
    expect(DeploymentsSchema.safeParse({ ...exampleDeployments, network: "hedera-mainnet" }).success).toBe(false);
    expect(
      DeploymentsSchema.safeParse({
        ...exampleDeployments,
        contracts: { EnclaveRegistry: { address: "0x…", contractId: "0.0.x", deployTx: "0x…" } },
      }).success,
    ).toBe(false);
    const badChecksum = { ...HEDERA_TESTNET_EXTERNAL.erc8004, identity: "0x8004a818BFB912233c491871b3d84c89A494BD9e" };
    expect(
      DeploymentsSchema.safeParse({
        ...exampleDeployments,
        external: { ...HEDERA_TESTNET_EXTERNAL, erc8004: badChecksum },
      }).success,
    ).toBe(false);
  });
});

describe("deployments/vault-<owner>.json", () => {
  it("parses the format of COMMON.md", () => {
    const vault = VaultDeploymentSchema.parse({
      owner: "0.0.7019100",
      vault: { address: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4", contractId: "0.0.7019101", deployTx: tx(9) },
      rulesHash: "0x84dbe720533a2bbeb14259414747f32023ed52fa10201837d07c0e7729ad809c",
      updatedAt: "2026-12-04T23:10:00Z",
    });
    expect(vault.owner).toBe("0.0.7019100");
  });

  it("refuses an uppercase or short rules hash", () => {
    const base = {
      owner: "0.0.7019100",
      vault: { address: "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4", contractId: "0.0.7019101", deployTx: tx(9) },
      updatedAt: "2026-12-04T23:10:00Z",
    };
    expect(VaultDeploymentSchema.safeParse({ ...base, rulesHash: "0x1234" }).success).toBe(false);
    expect(VaultDeploymentSchema.safeParse({ ...base, rulesHash: `0x${"AB".repeat(32)}` }).success).toBe(false);
  });
});
