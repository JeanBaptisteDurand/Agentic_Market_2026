// installer-1 (6/12) : un refus du crédit de démo dit la raison du service lui-même (la limite du réseau, pas « cet
// appareil ou cette adresse », jamais utilisés par un nouveau venu) et l'heure où il revient (Retry-After).
import { describe, expect, it } from "vitest";
import { refusalReason, requestDemoCredit, retryTime } from "../src/init/funding.ts";

const NOW = Date.parse("2026-12-06T01:30:00Z");
const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })) as unknown as typeof fetch;

describe("the demo credit refusal", () => {
  it("prints the service's own reason and when it comes back, not a device or address the person never used", async () => {
    const r = await requestDemoCredit(answer(429, { error: "the demo credit was already given to several clients of this network in the last 24 h" }, { "retry-after": "57720" }), "https://sealy.example/faucet", "0xabc");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain("several clients of this network");
    expect(r.reason).toMatch(/\(available again at \d\d:\d\d UTC( tomorrow)?\)$/);
    expect(r.reason).not.toContain("this device or address today");
  });

  it("turns Retry-After into a UTC time (seconds or an HTTP date), and says nothing when it is absent or past", () => {
    expect(retryTime("3600", NOW)).toBe("02:30 UTC");
    expect(retryTime("57720", NOW)).toBe("17:32 UTC");
    expect(retryTime("86400", NOW)).toBe("01:30 UTC tomorrow");
    expect(retryTime("Sun, 06 Dec 2026 17:32:00 GMT", NOW)).toBe("17:32 UTC");
    expect(retryTime(null, NOW)).toBeNull();
    expect(retryTime("soon", NOW)).toBeNull();
    expect(retryTime("0", NOW)).toBeNull();
  });

  it("says the daily cap (503) in the service's words too, and keeps a plain line when the body has none", () => {
    expect(refusalReason(503, { error: "today's demo credit is used up: try again after 00:00 UTC, or use the Hedera and Circle faucets" }, "81000", "sealy.example", NOW))
      .toBe("today's demo credit is used up: try again after 00:00 UTC, or use the Hedera and Circle faucets (available again at 00:00 UTC tomorrow)");
    expect(refusalReason(429, null, null, "sealy.example", NOW)).toBe("sealy.example refused: too many requests");
    expect(refusalReason(502, "bad gateway", null, "sealy.example", NOW)).toBe("sealy.example answered HTTP 502");
  });

  it("cleans the service's text for a terminal (no escape sequences) and caps it", () => {
    const r = refusalReason(429, { error: `no\u001b[31m red\u0007 ${"x".repeat(400)}` }, null, "h", NOW);
    expect(r).not.toMatch(/[\u0000-\u001f]/);
    expect(r.length).toBeLessThanOrEqual(200);
    expect(r.startsWith("no [31m red")).toBe(true);
  });
});

describe("the installer's quiet first run (installer-3, installer-4)", () => {
  it("names the launcher as it can be typed: the installer's full path when ~/.local/bin is not on PATH", async () => {
    const { launcherName } = await import("../src/init/index.ts");
    expect(launcherName({})).toBe("sealcell");
    expect(launcherName({ SEALCELL_LAUNCHER: "/Users/a/.local/bin/sealy" })).toBe("/Users/a/.local/bin/sealy");
    expect(launcherName({ SEALCELL_LAUNCHER: "sealy" })).toBe("sealy");
    expect(launcherName({ SEALCELL_LAUNCHER: "bad\u001b[2Jname" })).toBe("sealcell");
  });

  it("install.sh silences npm's update notice and hands init the launcher it printed", async () => {
    const { readFileSync } = await import("node:fs");
    const sh = readFileSync(new URL("../../../front/public/install.sh", import.meta.url), "utf8");
    expect(sh).toMatch(/^NPM_CONFIG_UPDATE_NOTIFIER=false; export NPM_CONFIG_UPDATE_NOTIFIER$/m);
    expect(sh.indexOf("NPM_CONFIG_UPDATE_NOTIFIER=false")).toBeLessThan(sh.indexOf("npm install --prefix"));
    expect(sh).toContain('SEALCELL_LAUNCHER="$SEALY" node packages/cli/src/cli.ts init');
  });
});
