import { readFileSync } from "node:fs";
import { formatAbiItem } from "viem/utils";
import { toEventSelector, toFunctionSelector, type Abi, type AbiEvent, type AbiFunction } from "viem";
import { describe, expect, it } from "vitest";
import { ENCLAVE_REGISTRY_READ_ABI, VAULT_FACTORY_ABI, VAULT_OWNER_ABI } from "../abi.ts";

const committed = (name: string): Abi => JSON.parse(readFileSync(new URL(`../../../../../../contracts/abi/${name}.json`, import.meta.url), "utf8")) as Abi;

function selectors(abi: Abi): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of abi) {
    if (item.type === "function") out.set(`fn:${item.name}`, toFunctionSelector(formatAbiItem(item as AbiFunction)));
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
});
