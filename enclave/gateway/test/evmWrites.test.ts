/**
 * B2 (docs/rehearsal.md): the relay estimates gas on the mirror node's state, a few seconds behind,
 * so an EVM write sent with the relay's bare estimate can fail with INSUFFICIENT_GAS. Every EVM
 * write the gateway's machine sends (its own code, and the kit's boot steps it runs: `setOperator`,
 * the ERC-8004 identity and verdict) must set `gas` from the kit's `estimateGasLimit`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WRITE = /\b(writeContract|sendTransaction|sendRawTransaction|deployContract)\s*\(/;

function sources(dir: string): Array<{ file: string; text: string }> {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && e.name !== "testing.ts")
    .map((e) => ({ file: join(e.parentPath, e.name), text: readFileSync(join(e.parentPath, e.name), "utf8") }));
}

/** The calls that send an EVM write, each with the code of its argument list (to the closing parenthesis). */
function writeCalls(text: string): string[] {
  const calls: string[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("*") || trimmed.startsWith("//")) continue;
    if (WRITE.test(line)) calls.push(trimmed);
  }
  return calls;
}

describe("B2: the gateway's machine sends every EVM write with the kit's gas margin", () => {
  const gateway = sources(join(import.meta.dirname, "../src"));
  const kit = sources(join(import.meta.dirname, "../../kit/src"));

  it("the gateway's own code sends no EVM write (its payments are settled by the x402 facilitators)", () => {
    expect(gateway.flatMap((s) => writeCalls(s.text).map((c) => `${s.file}: ${c}`))).toEqual([]);
  });

  it("each write of the kit it runs sets gas from estimateGasLimit", () => {
    const calls = kit.flatMap((s) => writeCalls(s.text).map((c) => ({ file: s.file, call: c })));
    expect(calls.length).toBeGreaterThan(0);
    for (const { file, call } of calls) expect(call, file).toMatch(/gas:\s*await estimateGasLimit\(/);
  });
});
