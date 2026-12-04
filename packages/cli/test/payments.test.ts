import { join } from "node:path";
import { INIT_WALLET_CAPS, parseUsdc, type SpendCaps } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { createX402Payer, PaymentRefusedError, type PaymentExpectation } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { addMachine, emptyWorld, fakeChain, fakeSigner, GATEWAY_ACCOUNT, GATEWAY_AGENT_ID, makeMachine, paywall } from "./fakes.ts";
import { tempDir } from "./helpers.ts";

const PACK = { token: "credit-token", requests: 10 };
/** The gateway's key is deterministic (`makeMachine` derives it from its label): it is the verified payee. */
const GATEWAY_ADDRESS = (await makeMachine("gateway", "inference", GATEWAY_ACCOUNT, GATEWAY_AGENT_ID)).address;
const INFERENCE: PaymentExpectation = { role: "inference", agentId: GATEWAY_AGENT_ID, payee: GATEWAY_ADDRESS };

async function setup(caps: SpendCaps = INIT_WALLET_CAPS) {
  const dir = await tempDir();
  const world = emptyWorld();
  const gateway = await makeMachine("gateway", "inference", GATEWAY_ACCOUNT, GATEWAY_AGENT_ID);
  addMachine(world, gateway);
  const guard = createFileSpendGuard({ path: join(dir, "spend.json"), caps });
  const { signer, sign } = fakeSigner();
  return { world, gateway, guard, signer, sign };
}

async function refusal(promise: Promise<unknown>): Promise<PaymentRefusedError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PaymentRefusedError);
  return error as PaymentRefusedError;
}

describe("I11: the init wallet's caps", () => {
  it("refuses a 2 USDC price with a 0.20 cap, without signing", async () => {
    const { world, guard, signer, sign } = await setup();
    const wall = paywall({ amount: "2000000", payTo: GATEWAY_ACCOUNT }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    const error = await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST", body: "{}" }, INFERENCE));
    expect(error.code).toBe("over-per-call-cap");
    expect(error.nothingSigned).toBe(true);
    expect(error.message).toMatch(/nothing signed/);
    expect(sign).not.toHaveBeenCalled();
    expect(wall.calls.paid).toBe(0);
    expect(await guard.spentToday()).toBe(0n);
  });

  it("signs a 0.15 pack, counts it for today and returns the settlement", async () => {
    const { world, guard, signer, sign } = await setup();
    const wall = paywall({ amount: "150000", payTo: GATEWAY_ACCOUNT }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    const { response, payment } = await payer.fetchPaying("https://gw.test/v1/credits", { method: "POST", body: "{}" }, INFERENCE);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PACK);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(wall.calls.paid).toBe(1);
    expect(payment).toMatchObject({ amount: 150000n, payTo: GATEWAY_ACCOUNT, transactionId: "0.0.7019200-1796900000-123456789" });
    expect(await guard.spentToday()).toBe(150000n);
  });

  it("refuses the pack that would pass the daily cap", async () => {
    const { world, guard, signer, sign } = await setup();
    await guard.reserve(parseUsdc("0.20"));
    await guard.reserve(parseUsdc("0.20"));
    await guard.reserve(parseUsdc("0.20"));
    await guard.reserve(parseUsdc("0.20"));
    await guard.reserve(parseUsdc("0.10"));
    const wall = paywall({ amount: "150000", payTo: GATEWAY_ACCOUNT }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    const error = await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, INFERENCE));
    expect(error.code).toBe("over-daily-cap");
    expect(sign).not.toHaveBeenCalled();
    expect(await guard.spentToday()).toBe(parseUsdc("0.90"));
  });

  it("lets a 0.50 pack through only when the per-call cap was raised explicitly", async () => {
    const low = await setup();
    const wall = paywall({ amount: "500000", payTo: GATEWAY_ACCOUNT }, PACK);
    const payerLow = createX402Payer({ signer: low.signer, guard: low.guard, payToReads: fakeChain(low.world), fetch: wall.fetchFn });
    expect((await refusal(payerLow.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, INFERENCE))).code).toBe("over-per-call-cap");

    const raised = await setup({ perCall: parseUsdc("0.50"), daily: parseUsdc("1") });
    const payerRaised = createX402Payer({ signer: raised.signer, guard: raised.guard, payToReads: fakeChain(raised.world), fetch: wall.fetchFn });
    await expect(payerRaised.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, INFERENCE)).resolves.toMatchObject({ payment: { amount: 500000n } });
  });

  it("gives the reservation back when the machine refuses the payment", async () => {
    const { world, guard, signer } = await setup();
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      return paywall({ amount: "150000", payTo: GATEWAY_ACCOUNT }, PACK).fetchFn(new Request(request.url, { method: "POST" }));
    }) as typeof globalThis.fetch;
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: fetchFn });
    expect((await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, INFERENCE))).code).toBe("payment-failed");
    expect(await guard.spentToday()).toBe(0n);
  });

  it("names the signed payment when the paid request fails after it was sent (it may have settled)", async () => {
    const { world, guard, signer, sign } = await setup();
    const wall = paywall({ amount: "150000", payTo: GATEWAY_ACCOUNT }, PACK);
    let calls = 0;
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      if (calls === 2) throw new TypeError("fetch failed: connection reset");
      return wall.fetchFn(input, init);
    }) as typeof globalThis.fetch;
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: fetchFn });
    const error = await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST", body: "{}" }, INFERENCE));
    expect(sign).toHaveBeenCalledTimes(1);
    expect(error.nothingSigned).toBe(false);
    expect(error.unconfirmed).toMatchObject({ amount: 150000n, payTo: GATEWAY_ACCOUNT, transactionId: null });
    expect(await guard.spentToday()).toBe(150000n);
  });
});

describe("I16: the payTo check", () => {
  it("refuses a payTo changed by one character, before signing", async () => {
    const { world, guard, signer, sign } = await setup();
    // 0.0.7019011: one character away from the gateway's account; it exists but is not admitted.
    world.accounts.set("0.0.7019011", "0x1f9840a85d5af5bf1d1762f925bdaddc4201f985");
    const wall = paywall({ amount: "150000", payTo: "0.0.7019011" }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    const error = await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, INFERENCE));
    expect(error.code).toBe("pay-to-refused");
    expect(error.message).toMatch(/not a machine admitted now for inference/);
    expect(sign).not.toHaveBeenCalled();
    expect(await guard.spentToday()).toBe(0n);
  });

  it("refuses an EVM payTo changed by one hex digit, before signing", async () => {
    const { world, gateway, guard, signer, sign } = await setup();
    const swapped = `${gateway.address.slice(0, -1)}${gateway.address.endsWith("0") ? "1" : "0"}`;
    const wall = paywall({ amount: "150000", payTo: swapped }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    expect((await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, INFERENCE))).code).toBe("pay-to-refused");
    expect(sign).not.toHaveBeenCalled();
  });

  it("refuses an admitted key that is not the agent wallet of the claimed identity", async () => {
    const { world, guard, signer, sign } = await setup();
    world.agentWallets.set(GATEWAY_AGENT_ID, "0x0000000000000000000000000000000000000abc");
    const wall = paywall({ amount: "150000", payTo: GATEWAY_ACCOUNT }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    expect((await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, INFERENCE))).message).toMatch(/agent wallet/);
    expect(sign).not.toHaveBeenCalled();
  });

  it("refuses a machine admitted for another role (a skill paid as the gateway)", async () => {
    const { world, guard, signer, sign } = await setup();
    const wall = paywall({ amount: "50000", payTo: GATEWAY_ACCOUNT }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    const error = await refusal(payer.fetchPaying("https://skill.test/sealed/v1", { method: "POST" }, { role: "skill:video-cut", agentId: GATEWAY_AGENT_ID, payee: GATEWAY_ADDRESS }));
    expect(error.code).toBe("pay-to-refused");
    expect(sign).not.toHaveBeenCalled();
  });
});

describe("I16 (H4): the payee is the machine that was verified, not the identity it claims", () => {
  it("refuses an admitted payTo that is the agent wallet of the claimed identity but not the verified machine", async () => {
    const { world, guard, signer, sign } = await setup();
    // Another admitted inference machine, with its own ERC-8004 identity: the gateway names it.
    const other = await makeMachine("other-gateway", "inference", "0.0.7019099", "999");
    addMachine(world, other);
    const wall = paywall({ amount: "150000", payTo: other.account }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    const error = await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, { ...INFERENCE, agentId: other.agentId }));
    expect(error.code).toBe("pay-to-refused");
    expect(error.nothingSigned).toBe(true);
    expect(error.message).toMatch(/is not the machine that was verified/);
    expect(sign).not.toHaveBeenCalled();
    expect(wall.calls.paid).toBe(0);
    expect(await guard.spentToday()).toBe(0n);
  });

  it("refuses the same payTo given as the other machine's EVM address", async () => {
    const { world, guard, signer, sign } = await setup();
    const other = await makeMachine("other-gateway", "inference", "0.0.7019099", "999");
    addMachine(world, other);
    const wall = paywall({ amount: "150000", payTo: other.address }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    expect((await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, { ...INFERENCE, agentId: other.agentId }))).code).toBe("pay-to-refused");
    expect(sign).not.toHaveBeenCalled();
  });

  it("refuses a malformed payee (fail closed), and accepts the verified key in any letter case", async () => {
    const { world, guard, signer, sign } = await setup();
    const wall = paywall({ amount: "150000", payTo: GATEWAY_ACCOUNT }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    for (const payee of ["", "0.0.7019010", GATEWAY_ADDRESS.slice(0, -1), `${GATEWAY_ADDRESS} `]) {
      expect((await refusal(payer.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, { ...INFERENCE, payee }))).code).toBe("pay-to-refused");
    }
    expect(sign).not.toHaveBeenCalled();
    const upper = `0x${GATEWAY_ADDRESS.slice(2).toUpperCase()}`;
    const { payment } = await payer.fetchPaying("https://gw.test/v1/credits", { method: "POST" }, { ...INFERENCE, payee: upper });
    expect(payment).toMatchObject({ amount: 150000n, payTo: GATEWAY_ACCOUNT });
    expect(sign).toHaveBeenCalledTimes(1);
  });
});

describe("the other checks before signing", () => {
  it("refuses another asset, another network and an unexpected price", async () => {
    const { world, guard, signer, sign } = await setup();
    const saucer = paywall({ amount: "150000", payTo: GATEWAY_ACCOUNT, asset: "0.0.5449" }, PACK);
    const p1 = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: saucer.fetchFn });
    expect((await refusal(p1.fetchPaying("https://gw.test/x", { method: "POST" }, INFERENCE))).code).toBe("wrong-asset");

    const mainnet = paywall({ amount: "150000", payTo: GATEWAY_ACCOUNT, network: "hedera:mainnet" }, PACK);
    const p2 = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: mainnet.fetchFn });
    expect((await refusal(p2.fetchPaying("https://gw.test/x", { method: "POST" }, INFERENCE))).nothingSigned).toBe(true);

    const pricey = paywall({ amount: "60000", payTo: GATEWAY_ACCOUNT }, PACK);
    const p3 = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: pricey.fetchFn });
    expect((await refusal(p3.fetchPaying("https://gw.test/x", { method: "POST" }, { ...INFERENCE, exactAmount: 50000n }))).code).toBe("unexpected-amount");

    expect(sign).not.toHaveBeenCalled();
    expect(await guard.spentToday()).toBe(0n);
  });

  it("does not pay when the server does not ask", async () => {
    const { world, guard, signer, sign } = await setup();
    const free = (async () => Response.json({ ok: true })) as typeof globalThis.fetch;
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: free });
    const { payment } = await payer.fetchPaying("https://gw.test/x", { method: "GET" }, INFERENCE);
    expect(payment).toBeNull();
    expect(sign).not.toHaveBeenCalled();
  });
});
