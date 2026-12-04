import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DemoCreditResponseSchema } from "../../../packages/cli/src/init/funding.ts";
import { createFaucetApp, DAY_MS, type FaucetAppDeps } from "../src/app.ts";
import { limitKeyOf } from "../src/clientKey.ts";
import { loadConfig } from "../src/config.ts";
import { startFaucet } from "../src/server.ts";
import { FaucetStore } from "../src/store.ts";
import { TransferError, sentOfExecuteError, type FaucetTransfer, type Grant } from "../src/transfer.ts";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const C = "0x3333333333333333333333333333333333333333";
const D = "0x4444444444444444444444444444444444444444";

function fakeTransfer(behaviour: (g: Grant) => Promise<{ txId: string; account: string | null }> = async () => ({ txId: "0.0.5005-1796380000-000000001", account: "0.0.9001" })): FaucetTransfer & { grants: Grant[] } {
  const grants: Grant[] = [];
  return { funder: "0.0.5005", grants, send: async (g) => (grants.push(g), behaviour(g)) };
}

async function setup(overrides: Partial<FaucetAppDeps> & { ip?: () => string } = {}) {
  const store = new FaucetStore(await mkdtemp(join(tmpdir(), "faucet-test-")));
  const transfer = (overrides.transfer as ReturnType<typeof fakeTransfer> | undefined) ?? fakeTransfer();
  let clock = Date.parse("2026-12-05T10:00:00Z");
  let ip = "203.0.113.7";
  const app = createFaucetApp({ store, transfer, clientAddress: () => ip, now: () => clock, ...overrides });
  const ask = (address: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    app.request("/", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ address, ...extra }) });
  return {
    store,
    transfer,
    ask,
    app,
    setIp: (v: string) => (ip = v),
    advance: (ms: number) => (clock += ms),
  };
}

describe("POST / (the CLI's demo credit call)", () => {
  it("answers the CLI's format: 200 {account, funder, hbar, usdc}", async () => {
    const { ask, transfer, store } = await setup();
    const response = await ask(A);
    expect(response.status).toBe(200);
    const json = (await response.json()) as Record<string, unknown>;
    expect(DemoCreditResponseSchema.parse(json)).toEqual({ account: "0.0.9001", funder: "0.0.5005", hbar: "1", usdc: "0.50" });
    expect(transfer.grants).toEqual([{ to: A, tinybars: 100_000_000n, usdc: 500_000n }]);
    // The served list (I12): address and amount, no IP.
    const served = await store.served();
    expect(served).toEqual([expect.objectContaining({ address: A, account: "0.0.9001", usdc: "0.50", usdcBaseUnits: "500000", funder: "0.0.5005", txId: "0.0.5005-1796380000-000000001" })]);
    expect(await readFile(join(store.dir, "served.jsonl"), "utf8")).not.toContain("203.0.113.7");
  });

  it("I12: three fast requests give one grant", async () => {
    const { ask, transfer } = await setup();
    const responses = await Promise.all([ask(A), ask(A), ask(A)]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 429, 429]);
    expect(transfer.grants).toHaveLength(1);
    expect(responses.find((r) => r.status === 429)?.headers.get("retry-after")).toMatch(/^\d+$/);
  });

  it("once per IP, per address and per device in 24 h", async () => {
    const { ask, setIp, advance, transfer } = await setup();
    expect((await ask(A, { device: "device-one" })).status).toBe(200);
    expect((await ask(B)).status).toBe(429); // same IP, other address
    setIp("198.51.100.9");
    expect((await ask(A)).status).toBe(429); // same address, other IP
    expect((await ask(C, { device: "device-one" })).status).toBe(429); // same device
    expect((await ask(C, {}, { "x-device-id": "device-one" })).status).toBe(429); // same device, in the header
    expect((await ask(C)).status).toBe(200); // a new IP, address and device
    advance(DAY_MS + 1000);
    setIp("203.0.113.7");
    expect((await ask(B)).status).toBe(200); // 24 h later
    expect(transfer.grants.map((g) => g.to)).toEqual([A, C, B]);
  });

  it("an IPv6 client is limited by its /64", async () => {
    expect(limitKeyOf("2001:db8:1:2:aaaa::1")).toBe(limitKeyOf("2001:db8:1:2:bbbb::2"));
    expect(limitKeyOf("2001:db8:1:3::1")).not.toBe(limitKeyOf("2001:db8:1:2::1"));
    expect(limitKeyOf("::ffff:203.0.113.7")).toBe("203.0.113.7");
    const { ask, setIp } = await setup();
    setIp("2001:db8:1:2::10");
    expect((await ask(A)).status).toBe(200);
    setIp("2001:db8:1:2::20");
    expect((await ask(B)).status).toBe(429);
  });

  it("red team F1: one IPv6 /48 (a free tunnel broker gives one) cannot take the day's demo credit, nor one IPv4 /24", async () => {
    const { ask, setIp, transfer } = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) {
      setIp(`2001:db8:abcd:${(i + 1).toString(16)}::1`); // 40 different /64 of one /48
      statuses.push((await ask(`0x${(i + 1).toString(16).padStart(40, "a")}`)).status);
    }
    // Before the fix: 40 grants (the whole day's cap), and the next visitor got 503.
    expect(statuses.filter((s) => s === 200)).toHaveLength(3);
    expect(statuses.slice(3).every((s) => s === 429)).toBe(true);
    setIp("2001:db8:beef:1::1"); // another /48
    expect((await ask(C)).status).toBe(200);
    for (const [i, address] of [A, B, D].entries()) {
      setIp(`198.51.100.${i + 1}`);
      expect((await ask(address)).status).toBe(200);
    }
    setIp("198.51.100.200");
    expect((await ask("0x5555555555555555555555555555555555555555")).status).toBe(429);
    expect(transfer.grants).toHaveLength(7);
  });

  it("stops at the global daily cap (grants and USDC), and serves again the next UTC day", async () => {
    const { ask, setIp, advance } = await setup({ options: { dailyGrants: 2 } });
    for (const [i, address] of [A, B].entries()) {
      setIp(`192.0.2.${i + 1}`);
      expect((await ask(address)).status).toBe(200);
    }
    setIp("192.0.2.3");
    const capped = await ask(C);
    expect(capped.status).toBe(503);
    expect(Number(capped.headers.get("retry-after"))).toBeGreaterThan(0);
    advance(DAY_MS);
    expect((await ask(D)).status).toBe(200);

    const usdcCap = await setup({ options: { dailyUsdc: 900_000n } });
    expect((await usdcCap.ask(A)).status).toBe(200);
    usdcCap.setIp("192.0.2.50");
    expect((await usdcCap.ask(B)).status).toBe(503);
  });

  it("keeps the limits across a restart (state on disk)", async () => {
    const first = await setup();
    expect((await first.ask(A)).status).toBe(200);
    const again = createFaucetApp({ store: new FaucetStore(first.store.dir), transfer: fakeTransfer(), clientAddress: () => "198.51.100.1", now: () => Date.parse("2026-12-05T11:00:00Z") });
    const response = await again.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: A }) });
    expect(response.status).toBe(429);
  });

  it("gives the limits back when nothing was sent; keeps them when the outcome is unknown", async () => {
    let mode: "no" | "unknown" | "ok" = "no";
    const transfer = fakeTransfer(async () => {
      if (mode === "ok") return { txId: "0.0.5005-1796380000-000000002", account: null };
      throw new TransferError("x", mode, mode === "unknown" ? "0.0.5005-1796380000-000000009" : null);
    });
    const { ask, store } = await setup({ transfer });
    expect((await ask(A)).status).toBe(502);
    mode = "ok";
    expect((await ask(A)).status).toBe(200);
    mode = "unknown";
    const other = await setup({ transfer });
    expect((await other.ask(B)).status).toBe(502);
    mode = "ok";
    expect((await other.ask(B)).status).toBe(429);
    expect(await store.served()).toHaveLength(1);
    expect((await store.served())[0]?.status).toBe("sent");
    // The unknown grant is in the served list (I12), as pending, under its transaction id.
    expect(await other.store.served()).toEqual([expect.objectContaining({ address: B.toLowerCase(), status: "pending", txId: "0.0.5005-1796380000-000000009", usdcBaseUnits: "500000" })]);
    const listed = (await (await other.app.request("/served")).json()) as { served: Array<{ status: string }> };
    expect(listed.served.map((l) => l.status)).toEqual(["pending"]);
  });

  it("an execute() failure means nothing was sent only for a precheck refusal other than DUPLICATE_TRANSACTION", () => {
    class Precheck extends Error {
      status: string;
      constructor(status: string) {
        super(status);
        this.status = status;
      }
    }
    const isPrecheck = (e: unknown) => e instanceof Precheck;
    const isDuplicate = (e: unknown) => (e as Precheck).status === "DUPLICATE_TRANSACTION";
    expect(sentOfExecuteError(new Precheck("INSUFFICIENT_PAYER_BALANCE"), isPrecheck, isDuplicate)).toBe("no");
    expect(sentOfExecuteError(new Precheck("DUPLICATE_TRANSACTION"), isPrecheck, isDuplicate)).toBe("unknown");
    expect(sentOfExecuteError(new Error("timeout"), isPrecheck, isDuplicate)).toBe("unknown");
  });

  it("refuses bad input, and answers 503 while not configured", async () => {
    const { ask } = await setup();
    expect((await ask("0x123")).status).toBe(400);
    expect((await ask(`0x${"0".repeat(32)}00068cda`)).status).toBe(400);
    expect((await ask(A, { device: "x" })).status).toBe(400);
    const off = await setup({ transfer: null });
    expect((await off.ask(A)).status).toBe(503);
    const big = await setup();
    const response = await big.app.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: A, pad: "x".repeat(2000) }) });
    expect(response.status).toBe(413);
  });
});

describe("the faucet's key", () => {
  const KEY = `0x${"5e".repeat(32)}`;

  it("never appears in a response, a log or an error", async () => {
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    const transfer = fakeTransfer(async () => {
      throw new Error(`boom ${KEY}`);
    });
    const { ask, app } = await setup({ transfer });
    const texts = [await (await ask(A)).text(), await (await app.request("/health")).text(), await (await app.request("/served")).text()];
    for (const t of texts) expect(t).not.toContain(KEY.slice(2, 20));
    for (const call of [...log.mock.calls, ...error.mock.calls]) expect(String(call)).not.toContain(KEY.slice(2, 20));
    expect(() => loadConfig({ FAUCET_ACCOUNT_ID: "0.0.5005", FAUCET_PRIVATE_KEY: `${KEY}zz` })).toThrow(/32 bytes in hex/);
    try {
      loadConfig({ FAUCET_ACCOUNT_ID: "0.0.5005", FAUCET_PRIVATE_KEY: `${KEY}zz` });
    } catch (e) {
      expect(String(e)).not.toContain(KEY.slice(2, 20));
    }
    log.mockRestore();
    error.mockRestore();
  });
});

describe("behind a proxy", () => {
  it("ignores X-Forwarded-For unless configured, and uses its last entry when it is", async () => {
    const send = (origin: string, address: string, forwarded: string) =>
      fetch(`${origin}/`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": forwarded }, body: JSON.stringify({ address }) });

    const plain = await startFaucet({ store: new FaucetStore(await mkdtemp(join(tmpdir(), "faucet-test-"))), transfer: fakeTransfer(), port: 0 });
    expect((await send(plain.origin, A, "198.51.100.1")).status).toBe(200);
    expect((await send(plain.origin, B, "198.51.100.2")).status).toBe(429); // a forged header changes nothing
    await plain.close();

    const proxied = await startFaucet({ store: new FaucetStore(await mkdtemp(join(tmpdir(), "faucet-test-"))), transfer: fakeTransfer(), port: 0, trustProxy: true });
    expect((await send(proxied.origin, A, "198.51.100.1")).status).toBe(200);
    expect((await send(proxied.origin, B, "198.51.100.1, 198.51.100.2")).status).toBe(200); // the last entry is the proxy's
    expect((await send(proxied.origin, C, "203.0.113.200, 198.51.100.2")).status).toBe(429);
    await proxied.close();
  });
});

describe("under a burst (docs/load.md)", () => {
  it("answers a refusal at once while grants are being sent, sends reserved grants side by side, and never passes the cap", async () => {
    // Transfers that wait until released: the queue a burst builds while Hedera answers in seconds.
    const waiting: Array<() => void> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let n = 0;
    const transfer = fakeTransfer(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => waiting.push(resolve));
      inFlight--;
      return { txId: `0.0.5005-1796380000-${String(++n).padStart(9, "0")}`, account: null };
    });
    let ip = 0;
    // each visitor on its own /24 (the per-network limit, red team F1, is not what this test is about)
    const { app, store } = await setup({ transfer, options: { dailyGrants: 12 }, clientAddress: () => `10.0.${++ip}.1` });
    const ask = (i: number) => app.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: `0x${(0xa000 + i).toString(16).padStart(40, "1")}` }) });
    const grants = Array.from({ length: 12 }, (_, i) => ask(i));
    for (let i = 0; i < 50 && inFlight < 8; i++) await new Promise((r) => setTimeout(r, 5));
    // 8 transfers out at once (the others reserved, waiting for a slot)
    expect(inFlight).toBe(8);
    // the 13th visitor gets the cap's 503 now, without waiting for any of the 12 transfers
    const refused = await ask(99);
    expect(refused.status).toBe(503);
    expect(transfer.grants).toHaveLength(8);
    while (n < 12) {
      waiting.shift()?.();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect((await Promise.all(grants)).map((r) => r.status)).toEqual(Array(12).fill(200));
    expect(maxInFlight).toBe(8);
    expect(transfer.grants).toHaveLength(12);
    expect(await store.served()).toHaveLength(12);
  });

  it("gives back only its own reservation when a transfer fails while others were counted", async () => {
    let fail = true;
    const release: Array<() => void> = [];
    const transfer = fakeTransfer(async (g) => {
      if (g.to === A && fail) throw new TransferError("refused", "no", null);
      await new Promise<void>((resolve) => release.push(resolve));
      return { txId: "0.0.5005-1796380000-000000003", account: null };
    });
    let ip = 0;
    const { app, store } = await setup({ transfer, options: { dailyGrants: 2 }, clientAddress: () => `192.0.2.${++ip}` });
    const ask = (address: string) => app.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
    const b = ask(B);
    await new Promise((r) => setTimeout(r, 10));
    expect((await ask(A)).status).toBe(502); // nothing sent: its slot of the day comes back
    fail = false;
    const c = ask(C); // the day's second grant, the one A gave back
    await new Promise((r) => setTimeout(r, 10));
    expect((await ask(D)).status).toBe(503); // B and C hold the 2 grants; A's grant of this /24 came back too (429 otherwise)
    for (const r of release.splice(0)) r();
    expect((await b).status).toBe(200);
    expect((await c).status).toBe(200);
    const limits = await store.limits();
    expect(Object.values(limits.days)).toEqual([{ grants: 2, usdc: "1000000" }]);
  });
});
