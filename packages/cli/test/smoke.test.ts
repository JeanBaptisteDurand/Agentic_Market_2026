import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/index.ts";
import { registerFleetTools } from "../src/mcp/fleet/index.ts";

describe("cli skeleton", () => {
  it("lists the commands of spec S3", () => {
    expect(COMMANDS.map((c) => c.name)).toEqual(["init", "up", "mcp", "opencode", "claude", "skill", "wallet", "leaks"]);
  });
  it("exposes the fleet tools registration point", () => {
    expect(typeof registerFleetTools).toBe("function");
  });
});
