/**
 * Red team, goal 6, P5: the fleet host now answers `busy` to launches beyond its limits. The vault
 * already exists at that step, so `fleet_launch` waits and tries again instead of failing.
 */
import { describe, expect, it } from "vitest";
import { HostCallError } from "../hostClient.ts";
import { createFleetTools, HOST_BUSY_TRIES, HOST_BUSY_WAIT_MS } from "../tools.ts";
import { fakeFleet } from "./fakes.ts";

async function launchWithBusy(busyAnswers: number) {
  const f = fakeFleet();
  const host = f.deps.host!;
  const real = host.launch.bind(host);
  let calls = 0;
  host.launch = async (body) => {
    calls += 1;
    if (calls <= busyAnswers) throw new HostCallError("busy", "too many launches right now; try again in a minute", 503, true);
    return real(body);
  };
  const waits: number[] = [];
  const sleep = f.deps.sleep;
  f.deps.sleep = async (ms) => {
    waits.push(ms);
    await sleep(ms);
  };
  const tools = createFleetTools(f.deps);
  const plan = await tools.call("fleet_plan", { instruction: "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week" });
  if (!plan.ok || !("draft" in plan)) throw new Error("plan failed");
  const out = await tools.call("fleet_launch", { draftId: plan.draft.draftId });
  return { out, calls, waits, f };
}

describe("fleet_launch on a busy host", () => {
  it("waits and tries the birth again, on the same vault", async () => {
    const { out, calls, waits, f } = await launchWithBusy(2);
    expect(out.ok).toBe(true);
    expect(calls).toBe(3);
    expect(waits.filter((w) => w === HOST_BUSY_WAIT_MS)).toHaveLength(2);
    expect(f.ops.filter((o) => o.op === "createVault")).toHaveLength(1);
  });

  it("gives up after its tries, saying what was done", async () => {
    const { out, calls } = await launchWithBusy(HOST_BUSY_TRIES);
    expect(out.ok).toBe(false);
    expect(calls).toBe(HOST_BUSY_TRIES);
    expect(JSON.stringify(out)).toMatch(/busy/);
  });
});
