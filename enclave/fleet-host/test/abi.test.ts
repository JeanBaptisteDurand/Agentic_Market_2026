import { readFileSync } from "node:fs";
import { formatAbiItem } from "viem/utils";
import { toEventSelector, toFunctionSelector, type Abi, type AbiEvent, type AbiFunction } from "viem";
import { describe, expect, it } from "vitest";
import { AGENT_VAULT_ABI, ENCLAVE_REGISTRY_ABI, VAULT_ACTION, VAULT_VENUE } from "../src/abi.ts";

const committed = (name: string): Abi => JSON.parse(readFileSync(new URL(`../../../contracts/abi/${name}.json`, import.meta.url), "utf8")) as Abi;

function selectors(abi: Abi): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of abi) {
    if (item.type === "function") out.set(`fn:${item.name}`, toFunctionSelector(formatAbiItem(item as AbiFunction)));
    if (item.type === "event") out.set(`ev:${item.name}`, toEventSelector(formatAbiItem(item as AbiEvent)));
  }
  return out;
}

describe("ABI fragments match the committed contract ABIs", () => {
  for (const [name, mine] of [
    ["AgentVault", AGENT_VAULT_ABI],
    ["EnclaveRegistry", ENCLAVE_REGISTRY_ABI],
  ] as const) {
    it(name, () => {
      const theirs = selectors(committed(name));
      for (const [key, selector] of selectors(mine as Abi)) {
        expect(theirs.get(key), `${name} ${key}`).toBe(selector);
      }
    });
  }

  it("keeps the enums in the contract's order", () => {
    const vault = readFileSync(new URL("../../../contracts/src/AgentVault.sol", import.meta.url), "utf8");
    expect(vault).toMatch(/enum Venue \{\s*V2,\s*V1\s*\}/);
    expect(VAULT_VENUE).toEqual({ v2: 0, v1: 1 });
    expect(vault).toMatch(/enum Action \{\s*Pay,\s*TopUp,\s*Swap\s*\}/);
    expect(VAULT_ACTION).toEqual({ pay: 0, topUp: 1, swap: 2 });
  });
});
