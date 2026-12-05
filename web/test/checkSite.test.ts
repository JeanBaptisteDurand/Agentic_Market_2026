import { describe, expect, it } from "vitest";
import { FRONT_PAGES, expectedFailure, liveOwner } from "../scripts/check-site.ts";
import { routeOf } from "../scripts/serve-site.ts";

describe("the site check's expected failures", () => {
  it("allows only the indexer's 503 and the unpublished measurement's 404", () => {
    expect(expectedFailure("http://localhost:4173/api/fleet?owner=0.0.1", 503)).toBe(true);
    expect(expectedFailure("http://localhost:4173/measurement/results.json", 404)).toBe(true);
  });

  it("reports a missing script, font or route, and any other status", () => {
    expect(expectedFailure("http://localhost:4173/assets/index-abc.js", 404)).toBe(false);
    expect(expectedFailure("http://localhost:4173/assets/inter-latin-400.woff2", 404)).toBe(false);
    expect(expectedFailure("http://localhost:4173/api/nope", 404)).toBe(false);
    expect(expectedFailure("http://localhost:4173/api/fleet", 500)).toBe(false);
    expect(expectedFailure("http://localhost:4173/measurement/results.json", 503)).toBe(false);
    expect(expectedFailure("http://localhost:4173/demo-runner/run", 503)).toBe(false);
  });
});

describe("the owner of the non-demo agent page (SITE_CHECK_OWNER)", () => {
  it("keeps the example owner when unset, and takes a Hedera account id", () => {
    expect(liveOwner(undefined)).toBe("0.0.7019100");
    expect(liveOwner("")).toBe("0.0.7019100");
    expect(liveOwner("0.0.4321")).toBe("0.0.4321");
  });

  it("refuses anything that is not an account id, so nothing else reaches the page's URL", () => {
    for (const bad of ["4321", "0.0.", "0.0.12&demo=1", "0.0.1/../x", " 0.0.1", "0.1.5"]) expect(() => liveOwner(bad)).toThrow(/SITE_CHECK_OWNER/);
  });
});

describe("the pages of Florent's front in the check (one site)", () => {
  it("opens / and /market, which the edge and the local server answer with the front", () => {
    expect(FRONT_PAGES.map(([, path]) => path)).toEqual(["/", "/market"]);
    for (const [, path] of FRONT_PAGES) expect(routeOf(new URL(path, "http://localhost").pathname)).toEqual({ kind: "front-page" });
  });
});
