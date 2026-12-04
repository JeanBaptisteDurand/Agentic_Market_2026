/**
 * Tests written by the mutation lane (docs/mutation.md): each kills a mutant of a guard that
 * survived every other test of this package. The mutant's id is in the test's name; the runner
 * (`node ops/mutation/run.ts --only <id>`) shows it killed.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { describe, expect, it, vi } from "vitest";
import type { ChainReads } from "../src/chain.ts";
import { createConfirmer } from "../src/mcp/confirm.ts";
import { MachineRefusedError, verifyMachine, verifyModelAttestation } from "../src/machine.ts";
import { createX402Payer, PaymentRefusedError, type PaymentExpectation } from "../src/payments.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { INIT_WALLET_CAPS } from "@am/sdk";
import { addMachine, emptyWorld, fakeChain, fakeSigner, GATEWAY_ACCOUNT, GATEWAY_AGENT_ID, makeMachine, paywall, signedModelAttestation } from "./fakes.ts";
import { tempDir } from "./helpers.ts";

const BASE = "https://gw.test";
const gateway = await makeMachine("gateway", "inference", GATEWAY_ACCOUNT, GATEWAY_AGENT_ID);

/** The machine's `/attestation`, as it claims it (role and key may lie). */
function attestationFetch(claim: { role?: string; address?: string; hpkePublicKey?: string } = {}): typeof globalThis.fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/attestation")) {
      return Response.json({
        v: 1,
        role: claim.role ?? "inference",
        address: claim.address ?? gateway.address,
        hpkePublicKey: claim.hpkePublicKey ?? gateway.hpkePublicHex,
        erc8004: { agentId: GATEWAY_AGENT_ID },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;
}

async function refusedCode(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(MachineRefusedError);
  return (error as MachineRefusedError).code;
}

describe("verifyMachine (I1), the cases the other tests left open", () => {
  it("M003: an admission that ends at this very millisecond is expired", async () => {
    const world = emptyWorld();
    const expiresAt = 4_000_000_000;
    addMachine(world, gateway, { expiresAt });
    const reads = { ...fakeChain(world), isAdmitted: async () => true } satisfies ChainReads;
    const code = await refusedCode(verifyMachine({ baseUrl: BASE, role: "inference", reads, fetch: attestationFetch(), now: () => expiresAt * 1000 }));
    expect(code).toBe("not-admitted");
    // one millisecond before, it is still admitted
    const machine = await verifyMachine({ baseUrl: BASE, role: "inference", reads, fetch: attestationFetch(), now: () => expiresAt * 1000 - 1 });
    expect(machine.expiresAt).toBe(expiresAt);
  });

  it("M004: a key the relay calls admitted but with no admission record (no HPKE key on chain) is refused", async () => {
    const world = emptyWorld();
    addMachine(world, gateway);
    const reads = { ...fakeChain(world), admissionOf: async () => null } satisfies ChainReads;
    expect(await refusedCode(verifyMachine({ baseUrl: BASE, role: "inference", reads, fetch: attestationFetch() }))).toBe("no-hpke-key");
  });

  it("M006: with a configured key, a machine answering as another key is refused, even when the configured key is admitted", async () => {
    const world = emptyWorld();
    addMachine(world, gateway);
    const other = await makeMachine("other gateway", "inference", "0.0.7019011", "214");
    const code = await refusedCode(verifyMachine({ baseUrl: BASE, role: "inference", knownKey: gateway.address, reads: fakeChain(world), fetch: attestationFetch({ address: other.address }) }));
    expect(code).toBe("wrong-key");
  });

  it("M007 (also killed by the P2 tests): without a configured key, a machine that claims another role is refused before any read on chain", async () => {
    const world = emptyWorld();
    addMachine(world, gateway);
    const code = await refusedCode(verifyMachine({ baseUrl: BASE, role: "inference", reads: fakeChain(world), fetch: attestationFetch({ role: "fleet-host" }) }));
    expect(code).toBe("wrong-role");
    expect(world.calls.filter((c) => c.startsWith("isAdmitted"))).toEqual([]);
  });
});

describe("verifyModelAttestation (I2): signed by the admitted key is not enough", () => {
  it("M010: a signed attestation that reports the GPU as not verified is refused", async () => {
    const raw = await signedModelAttestation(gateway, { ok: false });
    const check = await verifyModelAttestation(raw, gateway.address, Date.now());
    expect(check.ok).toBe(false);
    expect(check.ok ? "" : check.reason).toMatch(/not verified/);
  });

  it("M011: a signed attestation past its expiry is refused, and accepted just before", async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const raw = await signedModelAttestation(gateway, { expiresAt });
    expect((await verifyModelAttestation(raw, gateway.address, Date.parse(expiresAt) - 1)).ok).toBe(true);
    const late = await verifyModelAttestation(raw, gateway.address, Date.parse(expiresAt));
    expect(late.ok).toBe(false);
    expect(late.ok ? "" : late.reason).toMatch(/expired/);
  });
});

describe("the payer (I16, I11): the cases the other tests left open", () => {
  const PACK = { token: "credit-token", requests: 10 };
  const INFERENCE: PaymentExpectation = { role: "inference", agentId: GATEWAY_AGENT_ID, payee: gateway.address };

  async function setup() {
    const dir = await tempDir();
    const world = emptyWorld();
    addMachine(world, gateway);
    const guard = createFileSpendGuard({ path: join(dir, "spend.json"), caps: INIT_WALLET_CAPS });
    const { signer, sign } = fakeSigner();
    const wall = paywall({ amount: "150000", payTo: GATEWAY_ACCOUNT }, PACK);
    const payer = createX402Payer({ signer, guard, payToReads: fakeChain(world), fetch: wall.fetchFn });
    return { guard, sign, payer };
  }

  it("M022: a payee written with an upper-case 0X prefix is not a well-formed key: refused, nothing signed", async () => {
    const { payer, sign } = await setup();
    const error = await payer.fetchPaying(`${BASE}/v1/credits`, { method: "POST" }, { ...INFERENCE, payee: `0X${gateway.address.slice(2)}` }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(PaymentRefusedError);
    expect((error as PaymentRefusedError).code).toBe("pay-to-refused");
    expect(sign).not.toHaveBeenCalled();
  });

  it("M024: a payment that settled (it has a transaction id) is never given back to the day's count", async () => {
    const { payer, guard } = await setup();
    const { payment } = await payer.fetchPaying(`${BASE}/v1/credits`, { method: "POST" }, INFERENCE);
    expect(payment?.transactionId).not.toBeNull();
    expect(await guard.spentToday()).toBe(150000n);
    expect(await payer.releaseUnsettled(payment!)).toBe(false);
    expect(await guard.spentToday()).toBe(150000n);
    // without a settlement, it is given back
    expect(await payer.releaseUnsettled({ ...payment!, transactionId: null })).toBe(true);
    expect(await guard.spentToday()).toBe(0n);
  });
});

describe("the shared spending file (I11)", () => {
  it("M026: a damaged file stops every payment until it is fixed (never read as a new day at 0)", async () => {
    const dir = await tempDir();
    const path = join(dir, "spend.json");
    await mkdir(dir, { recursive: true });
    await writeFile(path, JSON.stringify({ version: 1, days: { "2026-12-04": "not a number" } }));
    const guard = createFileSpendGuard({ path, caps: INIT_WALLET_CAPS });
    await expect(guard.reserve(100_000n)).rejects.toThrow(/damaged/);
  });
});

describe("the confirmation dialog (I15)", () => {
  it("M037: a host that does not declare form dialogs is refused up front, even if it would answer", async () => {
    const elicitInput = vi.fn(async () => ({ action: "accept", content: { confirm: true } }));
    const server = { getClientCapabilities: () => ({ elicitation: {} }), elicitInput } as unknown as Server;
    const confirmer = createConfirmer(server);
    expect(await confirmer.confirmWithOutcome({ message: "Spend 1 USDC.", requiredField: { kind: "checkbox", name: "confirm", title: "I confirm" } })).toBe("unsupported");
    expect(elicitInput).not.toHaveBeenCalled();
  });
});
