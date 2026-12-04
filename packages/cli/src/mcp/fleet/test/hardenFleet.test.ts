/**
 * The owner's side of the red team's goal 6, closed (docs/security-review.md):
 * - the price floor: `fleet_plan` quotes each route for the per-operation maximum and drafts half
 *   of that rate as the route's `minRate`; `fleet_launch` measures it again, shows it in the I15
 *   dialog and gives it to `createVault`, so the vault refuses any swap under it;
 * - the owner's signature of the launch: made automatically with the owner key of `owner.json`,
 *   for this host, valid 5 minutes, signed again at each try; checked before the dialog against
 *   the key the mirror node shows, so a launch the host would refuse never creates a vault.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@hiero-ledger/sdk";
import { hexToBytes } from "viem";
import { describe, expect, it } from "vitest";
import { HostCallError } from "../hostClient.ts";
import { launchAuthMessage } from "../launchAuth.ts";
import { routeFloor } from "../plan.ts";
import { createFleetTools } from "../tools.ts";
import { fakeFleet, HOST, OWNER_PUBLIC_KEY, POOL_RATES, START_MS, type FakeFleet } from "./fakes.ts";

const SENTENCE = "buy HBAR every hour when it's cheap, max 2 USDC a day, for a week";

async function plan(f: FakeFleet, sentence = SENTENCE) {
  const tools = createFleetTools(f.deps);
  const out = await tools.call("fleet_plan", { instruction: sentence });
  if (!out.ok || !("draft" in out)) throw new Error(`plan failed: ${JSON.stringify(out)}`);
  return { tools, draft: out.draft };
}

type CreateVaultConfig = { swapRoutes: ReadonlyArray<{ venue: number; path: string; minRate: bigint }> };
const vaultConfig = (f: FakeFleet) => f.ops.find((o) => o.op === "createVault")!.args[1] as CreateVaultConfig;

describe("the price floor on chain (red team goal 6)", () => {
  it("is half of each pool's rate for the per-operation maximum: 21.19 WHBAR on V2 and 19.73 on V1 for 0.50 USDC", () => {
    expect(routeFloor(500_000n, (500_000n * POOL_RATES.V2) / 1_000_000n)).toBe(21_190_403n * 10n ** 12n);
    // The vault's check at the per-operation maximum: half of the quote, rounded down.
    expect((500_000n * routeFloor(500_000n, 21_190_403n)) / 10n ** 18n).toBe(10_595_201n);
  });

  it("fleet_plan without the pools: the routes keep no floor yet, and the summary says it is set at launch", async () => {
    const f = fakeFleet();
    f.pools.V2 = null;
    f.pools.V1 = null;
    const { draft } = await plan(f);
    expect(draft.summary).toMatch(/ · price floor set at launch$/);
    expect(draft.rules.swapRoutes.map((r) => r.minRate)).toEqual([0, 0]);
  });

  it("fleet_launch measures the floor again, shows it in the dialog and gives it to the vault", async () => {
    const f = fakeFleet();
    const { tools, draft } = await plan(f);
    // The pools moved between the plan and the launch: the launch's floor is today's.
    f.pools.V2 = 40_000_000n;
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const dialog = f.confirmRequests[0]!.message;
    expect(dialog).toMatch(/Price floor, held by the vault: at least 0\.2000 HBAR per USDC on V2 and 0\.1973 HBAR per USDC on V1 \(50 % of what each pool gives now for 0\.50 USDC\)/);
    expect(dialog).toMatch(/The vault refuses any swap that would get less, whatever the fleet host sends; while the agent runs the floor can only be raised\./);
    expect(vaultConfig(f).swapRoutes.map((r) => [r.venue, r.minRate])).toEqual([
      [0, 20_000_000n * 10n ** 12n],
      [1, 19_734_684n * 10n ** 12n],
    ]);
    // The rules published on the orders topic (and hashed by the vault) carry the same floors.
    const launch = f.launches[0] as { rulesJson: string };
    expect(JSON.parse(launch.rulesJson).swapRoutes.map((r: { minRate: string }) => r.minRate)).toEqual(["20000000000000000000", "19734684000000000000"]);
  });

  it("leaves out a route that does not quote, and says so", async () => {
    const f = fakeFleet();
    const { tools, draft } = await plan(f);
    f.pools.V1 = null;
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(vaultConfig(f).swapRoutes).toHaveLength(1);
    expect(vaultConfig(f).swapRoutes[0]!.venue).toBe(0);
    expect(f.confirmRequests[0]!.message).toMatch(/the other route did not quote and is left out/);
  });

  it("refuses to launch, before the dialog, when no route quotes: no vault without a floor", async () => {
    const f = fakeFleet();
    const { tools, draft } = await plan(f);
    f.pools.V2 = null;
    f.pools.V1 = null;
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out).toMatchObject({ ok: false, error: { code: "network-error", message: expect.stringMatching(/price floor cannot be set\. Nothing was signed/) } });
    expect(f.confirmRequests).toEqual([]);
    expect(f.opened).toEqual([]);
  });

  it("sets the floor on the threshold order too", async () => {
    const f = fakeFleet();
    const { tools, draft } = await plan(f, "Buy 1 USDC of HBAR if it drops 1 % below now, until Sunday");
    expect(draft.rules.swapRoutes.map((r) => r.minRate)).toEqual(["21190403500000000000", "19734684500000000000"]);
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(f.confirmRequests[0]!.message).toMatch(/Price floor, held by the vault: at least 0\.2119 HBAR per USDC on V2 and 0\.1973 HBAR per USDC on V1 \(50 % of what each pool gives now for 1\.00 USDC\)/);
  });
});

describe("authenticated launches (red team goal 6)", () => {
  it("signs the launch with the owner key, for this host, valid 5 minutes, and the signature verifies with the mirror node's key", async () => {
    const f = fakeFleet();
    const { tools, draft } = await plan(f);
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const sent = f.launches[0] as Record<string, unknown> & { auth: { v: number; host: string; expiresAt: number; signature: `0x${string}` } };
    const { auth, ...body } = sent;
    expect(auth.v).toBe(1);
    expect(auth.host).toBe(HOST);
    expect(auth.expiresAt - Math.floor(f.now() / 1000)).toBeGreaterThan(200);
    expect(auth.expiresAt - Math.floor(START_MS / 1000)).toBeLessThanOrEqual(600);
    const key = PublicKey.fromStringECDSA(OWNER_PUBLIC_KEY);
    expect(key.verify(launchAuthMessage(body, HOST, auth.expiresAt), hexToBytes(auth.signature))).toBe(true);
    // Bound to its body: another cadence does not verify.
    expect(key.verify(launchAuthMessage({ ...body, turnSeconds: 60 }, HOST, auth.expiresAt), hexToBytes(auth.signature))).toBe(false);
  });

  it("signs again at each try on a busy host (a signed launch is used once)", async () => {
    const f = fakeFleet();
    const host = f.deps.host!;
    const real = host.launch.bind(host);
    const bodies: Array<{ auth: { expiresAt: number; signature: string } }> = [];
    let calls = 0;
    host.launch = async (body) => {
      bodies.push(body as (typeof bodies)[number]);
      calls += 1;
      if (calls === 1) throw new HostCallError("busy", "too many launches right now; try again in a minute", 503, true);
      return real(body);
    };
    const { tools, draft } = await plan(f);
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out.ok).toBe(true);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.auth.expiresAt).toBeGreaterThan(bodies[0]!.auth.expiresAt);
    expect(bodies[1]!.auth.signature).not.toBe(bodies[0]!.auth.signature);
  });

  it("refuses before the dialog when owner.json does not hold the key Hedera shows for the owner account", async () => {
    const f = fakeFleet();
    const { tools, draft } = await plan(f);
    f.setOwnerKey({ keyType: "ecdsa", publicKey: `02${"11".repeat(32)}` });
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out).toMatchObject({ ok: false, error: { code: "owner-wallet-missing", message: expect.stringMatching(/not the key Hedera shows for 0\.0\.7019100.*Nothing was signed/) } });
    expect(f.confirmRequests).toEqual([]);
    expect(f.opened).toEqual([]);
  });

  it("refuses before the dialog an owner account with a key list", async () => {
    const f = fakeFleet();
    const { tools, draft } = await plan(f);
    f.setOwnerKey({ keyType: "other", publicKey: null });
    const out = await tools.call("fleet_launch", { draftId: draft.draftId });
    expect(out).toMatchObject({ ok: false, error: { code: "not-supported", message: expect.stringMatching(/key list or a threshold key/) } });
    expect(f.opened).toEqual([]);
  });

  it("says, without owner.json, that the host takes only launches signed with the owner key", async () => {
    const g = fakeFleet();
    const { draft } = await plan(g);
    rmSync(join(g.configDir, "owner.json"));
    const missing = await createFleetTools(g.deps).call("fleet_launch", { draftId: draft.draftId });
    expect(missing).toMatchObject({ ok: false, error: { code: "owner-wallet-missing", message: expect.stringMatching(/fleet host takes only launches signed with the owner key.*nothing was signed/) } });
  });
});
