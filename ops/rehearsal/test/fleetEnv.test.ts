// The rehearsal's fleet host settings: the host there has no OWNER_ALLOWLIST, so the open policy of the
// review of PR #130 applies (one live agent per owner outside TEAM_OWNERS by default), and the rehearsal
// launches three agents for one owner (Smart DCA+, the Sentinel, the one with AI).
import { describe, expect, it } from "vitest";
import { readFleetHostEnv } from "../../../enclave/fleet-host/src/index.ts";
import { REHEARSAL_FLEET_HOST_ENV } from "../src/fleet.ts";

describe("the rehearsal's fleet host settings", () => {
  it("let the rehearsal's owner launch its three agents on a host without an allowlist", () => {
    const env = readFleetHostEnv({ ...REHEARSAL_FLEET_HOST_ENV });
    expect(env.OWNER_ALLOWLIST ?? null).toBeNull();
    expect(env.MAX_AGENTS).toBeGreaterThanOrEqual(3);
    expect(env.MAX_AGENTS_PER_OWNER).toBeGreaterThanOrEqual(3);
    expect(env.MAX_AGENTS_PER_OPEN_OWNER).toBeGreaterThanOrEqual(3);
  });
});
