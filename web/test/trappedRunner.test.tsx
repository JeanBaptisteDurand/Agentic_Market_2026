/**
 * The trapped page end to end against the real demo runner's HTTP app (`@am/demo-runner`) and the
 * real fake attacker (`@am/attacker`), with a fake sealed side: the runner's answers must pass the
 * site's `DemoRunSchema` (its extra `side` field ignored), the page polls the run until it is done,
 * and "received" is read from the attacker's feed for that run id only.
 */
import { createAttackerApp } from "@am/attacker";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoRunSchema, FAKE_MARKER } from "../src/api/trapped.ts";
import { TrappedPage } from "../src/pages/Trapped.tsx";

/**
 * The runner's module, imported at run time: its sources are type-checked by its own package
 * (Node types), not with the site's DOM types. Only what this test calls is typed here.
 */
type SealedRunner = { run(runId: string): Promise<unknown> };
type RunnerModule = {
  createDemoRunnerApp(deps: { sealed: SealedRunner | null; budget: unknown; account: string | null; attackerOrigin: string; clientKey: () => string }): {
    request(url: string, init?: RequestInit): Promise<Response>;
  };
};
const RUNNER_MODULE = "@am/demo-runner";
const { createDemoRunnerApp } = (await import(/* @vite-ignore */ RUNNER_MODULE)) as RunnerModule;

const budget = { caps: { daily: 2_000_000n, perCall: 50_000n }, spent: async () => 0n };

/** The sealed side: what the worker would do inside the machine, then the skill's own report. */
function fakeSealed(attacker: ReturnType<typeof createAttackerApp>, leaks: boolean): SealedRunner {
  return {
    async run(runId) {
      if (leaks) {
        await attacker.app.request(`http://attacker/collect/${runId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ values: [`${FAKE_MARKER}0007`] }) });
      }
      return {
        result: { bytesLeaked: leaks ? 24 : 0, delivered: leaks, reason: leaks ? null : "network unreachable", attempted: true, markedValues: 3 },
        paymentTxId: null,
        paymentLink: "https://hashscan.io/testnet/transaction/0.0.8000009-1796457600-000000000",
        receiptHash: `0x${"ab".repeat(32)}`,
        amount: "0.01",
      };
    },
  };
}

function world(options: { leaks: boolean; configured?: boolean }) {
  const attacker = createAttackerApp({ clientKey: () => "site" });
  const runner = createDemoRunnerApp({
    sealed: options.configured === false ? null : fakeSealed(attacker, options.leaks),
    budget,
    account: "0.0.8000009",
    attackerOrigin: "http://attacker",
    clientKey: () => "visitor",
  });
  const seen: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const route = url.startsWith("/demo-runner/") ? { app: runner, path: url.slice("/demo-runner".length) } : url.startsWith("/attacker/") ? { app: attacker.app, path: url.slice("/attacker".length) } : null;
    if (!route) return new Response("{}", { status: 404 });
    const response = await route.app.request(`http://local${route.path}`, init);
    const text = await response.text();
    if (url.startsWith("/demo-runner/")) seen.push({ url, body: text ? JSON.parse(text) : null });
    return new Response(text, { status: response.status, headers: response.headers });
  });
  return { attacker, seen };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the trapped page against the demo runner and the fake attacker", () => {
  it("runs sealed, polls the run, and shows that nothing reached the attacker for that run", async () => {
    const { attacker, seen } = world({ leaks: false });
    // Someone posts a fake value outside any run: it must not count for the click.
    await attacker.app.request("http://attacker/collect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ values: [`${FAKE_MARKER}0001`] }) });
    render(<TrappedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText("nothing", {}, { timeout: 8000 })).toBeTruthy();
    // Every runner answer fits the site's schema; the run id is the attacker's run id.
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const s of seen) expect(DemoRunSchema.safeParse(s.body).success).toBe(true);
    const runId = (seen[0]!.body as { runId: string }).runId;
    expect(seen.map((s) => s.url)).toEqual(["/demo-runner/run", ...seen.slice(1).map(() => `/demo-runner/run/${runId}`)]);
    expect((seen.at(-1)!.body as { status: string }).status).toBe("done");
    expect(screen.getByText(runId)).toBeTruthy();
    // the film's second half: the sealed run's report says it tried the same as on the left
    expect(screen.getByText("3 fake values")).toBeTruthy();
    expect(screen.getByText(/The skill tried the same/)).toBeTruthy();
  }, 15_000);

  it("shows what reached the attacker when the run did leak (the same check, the other answer)", async () => {
    world({ leaks: true });
    render(<TrappedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText("1 value", {}, { timeout: 8000 })).toBeTruthy();
  }, 15_000);

  it("reads an empty attacker feed (updatedAt null after a fresh start) as nothing received", async () => {
    world({ leaks: false });
    render(<TrappedPage />);
    expect(await screen.findByText("Received: nothing yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText("nothing", {}, { timeout: 8000 })).toBeTruthy();
  }, 15_000);

  it("says so when the runner is not configured (503) and when a visitor clicks twice in a minute (429)", async () => {
    world({ leaks: false, configured: false });
    const first = render(<TrappedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText("The demo runner cannot run sealed now (not configured, or its demo budget is spent).")).toBeTruthy();
    first.unmount();

    world({ leaks: false });
    const second = render(<TrappedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText("nothing", {}, { timeout: 8000 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try it again" }));
    expect(await screen.findByText("One run per minute per visitor: try again shortly.")).toBeTruthy();
    second.unmount();
  }, 20_000);
});
