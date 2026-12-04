import { readFileSync } from "node:fs";
import { formatAbiItem } from "viem/utils";
import { toEventSelector, toFunctionSelector, type Abi, type AbiEvent, type AbiFunction } from "viem";
import { describe, expect, it } from "vitest";
import { ENCLAVE_REGISTRY_READ_ABI, VAULT_ACTION, VAULT_FACTORY_ABI, VAULT_OWNER_ABI, VAULT_VENUE } from "../abi.ts";

const committed = (name: string): Abi => JSON.parse(readFileSync(new URL(`../../../../../../contracts/abi/${name}.json`, import.meta.url), "utf8")) as Abi;

type Param = { type: string; components?: readonly Param[] };
const shape = (p: Param): string => (p.type.startsWith("tuple") ? `(${(p.components ?? []).map(shape).join(",")})${p.type.slice(5)}` : p.type);

/** Selector and output types of each function, selector of each event. */
function selectors(abi: Abi): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of abi) {
    if (item.type === "function") {
      const f = item as AbiFunction;
      out.set(`fn:${f.name}`, `${toFunctionSelector(formatAbiItem(f))} -> ${f.outputs.map(shape).join(",")}`);
    }
    if (item.type === "event") out.set(`ev:${item.name}`, toEventSelector(formatAbiItem(item as AbiEvent)));
  }
  return out;
}

describe("the owner's ABI fragments match the committed contract ABIs", () => {
  for (const [name, mine] of [
    ["AgentVaultFactory", VAULT_FACTORY_ABI],
    ["AgentVault", VAULT_OWNER_ABI],
    ["EnclaveRegistry", ENCLAVE_REGISTRY_READ_ABI],
  ] as const) {
    it(name, () => {
      const theirs = selectors(committed(name));
      for (const [key, selector] of selectors(mine as Abi)) expect(theirs.get(key), `${name} ${key}`).toBe(selector);
    });
  }

  it("keeps the venues and actions in the contract's order", () => {
    const vault = readFileSync(new URL("../../../../../../contracts/src/AgentVault.sol", import.meta.url), "utf8");
    expect(vault).toMatch(/enum Venue \{\s*V2,\s*V1\s*\}/);
    expect(VAULT_VENUE).toEqual({ V2: 0, V1: 1 });
    expect(vault).toMatch(/enum Action \{\s*Pay,\s*TopUp,\s*Swap\s*\}/);
    expect(VAULT_ACTION).toEqual({ pay: 0, topUp: 1, swap: 2 });
  });
});
