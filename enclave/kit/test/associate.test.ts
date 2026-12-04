import { HEDERA_TESTNET_EXTERNAL } from "@am/sdk";
import type { TransactionReceipt } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Machine } from "../src/machine.ts";
import { ASSOCIATE_ATTEMPTS } from "../src/machine.ts";
import { createTestMachine } from "../src/testing.ts";

const machines: Machine[] = [];
afterEach(() => {
  for (const m of machines.splice(0)) m.stop();
});

async function booted(options: Parameters<typeof createTestMachine>[0] = {}) {
  const t = await createTestMachine(options);
  machines.push(t.machine);
  await t.boot();
  return t;
}

const USDC = HEDERA_TESTNET_EXTERNAL.usdc.tokenId;

describe("B14: Circle USDC associated at boot, paid by the machine itself", () => {
  it("associates after its ledger topic and before its admission is ever read", async () => {
    const t = await createTestMachine({ admitted: false });
    machines.push(t.machine);
    // one shared record of the boot's operations, in the order they happen
    const order: string[] = [];
    const createTopic = t.hedera.createTopic.bind(t.hedera);
    const associate = t.hedera.associateToken!.bind(t.hedera);
    const isAdmitted = t.admission.isAdmitted.bind(t.admission);
    t.hedera.createTopic = async (payer, memo) => (order.push("topic"), createTopic(payer, memo));
    t.hedera.associateToken = async (payer, tokenId) => (order.push("associate"), associate(payer, tokenId));
    t.admission.isAdmitted = async (...args: Parameters<typeof isAdmitted>) => (order.push("admission"), isAdmitted(...args));
    const booting = t.machine.start();
    await vi.waitFor(() => expect(order).toContain("admission"));
    expect(t.machine.admitted).toBe(false);
    expect(order.indexOf("topic")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("topic")).toBeLessThan(order.indexOf("associate"));
    expect(order.indexOf("associate")).toBeLessThan(order.indexOf("admission"));
    expect(order.filter((o) => o === "associate")).toHaveLength(1);
    t.admission.admitted = true;
    await booting;
    expect(order.filter((o) => o === "associate")).toHaveLength(1);
  });

  it("associates Circle USDC with its own account once, after its ledger topic and before its admission (the machine is the payer)", async () => {
    const t = await booted();
    expect(t.hedera.associations).toEqual([{ accountId: "0.0.7019029", tokenId: USDC, txId: expect.stringMatching(/^0\.0\.7019029-/) }]);
    // the ledger topic came first (it completes the hollow account), paid by the same account
    expect(t.hedera.topics.map((x) => x.payer)).toEqual(["0.0.7019029"]);
    expect(t.machine.state.tokenAssociated).toBe(USDC);
    expect(await (await t.machine.app.request("/health")).json()).toMatchObject({ tokenAssociated: USDC });
    // a second start (or any later step) never sends it again
    await t.machine.start();
    expect(t.hedera.associations).toHaveLength(1);
  });

  it("sends nothing when the mirror node says the account is associated already", async () => {
    const t = await booted({ hedera: { associated: [USDC] } });
    expect(t.hedera.associations).toHaveLength(0);
    expect(t.machine.state.tokenAssociated).toBe(USDC);
  });

  it("tries again after a node error, a few times at most, and boots anyway when it gives up", async () => {
    const retried = await booted({ hedera: { associateFailures: 2 } });
    expect(retried.hedera.associations).toHaveLength(1);
    expect(retried.machine.state.tokenAssociated).toBe(USDC);

    const gaveUp = await booted({ hedera: { associateFailures: ASSOCIATE_ATTEMPTS + 3 } });
    expect(gaveUp.hedera.associations).toHaveLength(0);
    expect(gaveUp.hedera.associateFailures).toBe(3);
    expect(gaveUp.machine.state.tokenAssociated).toBeNull();
    expect(gaveUp.machine.admitted).toBe(true);
  });

  it("associates the configured token, or none", async () => {
    const other = await booted({ config: { associateToken: "0.0.5449" } });
    expect(other.hedera.associations.map((a) => a.tokenId)).toEqual(["0.0.5449"]);
    const none = await booted({ config: { associateToken: null } });
    expect(none.hedera.associations).toHaveLength(0);
    expect(none.machine.state.tokenAssociated).toBeNull();
    // the fleet host receives no x402 payment: it spends nothing on an association by default
    const host = await booted({ role: "fleet-host" });
    expect(host.hedera.associations).toHaveLength(0);
    expect(host.machine.state.tokenAssociated).toBeNull();
    const asked = await booted({ role: "fleet-host", config: { associateToken: USDC } });
    expect(asked.hedera.associations).toHaveLength(1);
  });
});

describe("the real Hedera ops' association receipt", () => {
  it("reads TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT as already done, and throws any other receipt error", async () => {
    const { ReceiptStatusError, Status, TransactionId } = await import("@hiero-ledger/sdk");
    const { associationOutcome } = await import("../src/hedera.ts");
    const failed = (status: InstanceType<typeof Status>) => async () => {
      throw new ReceiptStatusError({ status, transactionId: TransactionId.fromString("0.0.7019029@1796900100.000000000"), transactionReceipt: { status } as unknown as TransactionReceipt });
    };
    const txId = "0.0.7019029-1796900100-000000000";
    expect(await associationOutcome(txId, async () => ({}))).toEqual({ txId, already: false });
    expect(await associationOutcome(txId, failed(Status.TokenAlreadyAssociatedToAccount))).toEqual({ txId, already: true });
    await expect(associationOutcome(txId, failed(Status.InsufficientPayerBalance))).rejects.toThrow(/INSUFFICIENT_PAYER_BALANCE/);
    // a node error that merely names the status in its text is not taken for it
    await expect(
      associationOutcome(txId, async () => {
        throw new Error("timeout while waiting for TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT");
      }),
    ).rejects.toThrow(/timeout/);
  });
});

describe("the real Hedera ops' association read", () => {
  it("reads the account's token relationship on the mirror node (no relationship: not associated)", async () => {
    const { createHederaOps } = await import("../src/hedera.ts");
    const { createMachineKeys } = await import("../src/keys.ts");
    const urls: string[] = [];
    let tokens: unknown[] = [];
    const ops = createHederaOps({
      keys: await createMachineKeys(),
      mirrorBaseUrl: "https://mirror.example",
      fetch: async (url) => {
        urls.push(url);
        return new Response(JSON.stringify({ tokens, links: { next: null } }), { status: 200 });
      },
    });
    expect(await ops.isAssociated!("0.0.7019029", USDC)).toBe(false);
    tokens = [{ token_id: USDC, balance: 0 }];
    expect(await ops.isAssociated!("0.0.7019029", USDC)).toBe(true);
    expect(urls[0]).toBe(`https://mirror.example/api/v1/accounts/0.0.7019029/tokens?token.id=${USDC}&limit=1`);
  });
});
