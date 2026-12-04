/**
 * Invariant audit (docs/invariants.md, I17): a tripwire tied to the Solidity test itself.
 * `GuardianOnlyPausesTest.test_I17_theGuardianCanCallNothingButPause` (contracts/test/Invariants.t.sol)
 * must call every non-view function of AgentVault as the guardian. This test reads the exported
 * ABI (which CI keeps equal to the source) and the Solidity test's body, and fails when a
 * state-changing function is not called between `vm.startPrank(sentinel)` and `vm.stopPrank()`:
 * a new function in the contract, or a call removed from the guardian test.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../../..");
type AbiItem = { type: string; name?: string; stateMutability?: string };

/** The calls made as the guardian: the body of the test between startPrank(sentinel) and stopPrank(). */
function guardianCalls(): string {
  const source = readFileSync(join(root, "contracts/test/Invariants.t.sol"), "utf8");
  const start = source.indexOf("function test_I17_theGuardianCanCallNothingButPause()");
  expect(start, "the guardian test exists").toBeGreaterThanOrEqual(0);
  const body = source.slice(start);
  const from = body.indexOf("vm.startPrank(sentinel);");
  expect(from, "the guardian test pranks as the sentinel").toBeGreaterThanOrEqual(0);
  const to = body.indexOf("vm.stopPrank();", from);
  expect(to, "the guardian test stops its prank").toBeGreaterThan(from);
  // Comments do not count as calls.
  return body.slice(from, to).replace(/\/\/[^\n]*/g, "");
}

describe("I17 tripwire: the guardian test covers every state-changing function of AgentVault", () => {
  const abi = JSON.parse(readFileSync(join(root, "contracts/abi/AgentVault.json"), "utf8")) as AbiItem[];
  const mutating = [
    ...new Set(
      abi
        .filter((item) => item.type === "function" && item.stateMutability !== "view" && item.stateMutability !== "pure")
        .map((item) => item.name ?? ""),
    ),
  ].sort();

  it("the ABI has state-changing functions to check (a guard against an empty read)", () => {
    expect(mutating.length).toBeGreaterThan(10);
    expect(mutating).toContain("pause");
  });

  it.each(mutating)("the guardian test calls vault.%s( as the guardian", (name) => {
    expect(guardianCalls()).toContain(`vault.${name}(`);
  });
});
