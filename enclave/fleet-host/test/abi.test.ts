import { readFileSync } from "node:fs";
import { formatAbiItem } from "viem/utils";
import { toEventSelector, toFunctionSelector, type Abi, type AbiEvent, type AbiFunction } from "viem";
import { describe, expect, it } from "vitest";
import { AGENT_VAULT_ABI, ENCLAVE_REGISTRY_ABI, VAULT_ACTION, VAULT_REQUEST_TTL_SECONDS, VAULT_VENUE } from "../src/abi.ts";

const committed = (name: string): Abi => JSON.parse(readFileSync(new URL(`../../../contracts/abi/${name}.json`, import.meta.url), "utf8")) as Abi;

type Param = { type: string; indexed?: boolean; components?: readonly Param[] };
const shape = (p: Param): string => (p.type.startsWith("tuple") ? `(${(p.components ?? []).map(shape).join(",")})${p.type.slice(5)}` : p.type);

/** Selector and output types of each function; selector and indexed fields of each event. */
function selectors(abi: Abi): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of abi) {
    if (item.type === "function") {
      const f = item as AbiFunction;
      out.set(`fn:${f.name}`, `${toFunctionSelector(formatAbiItem(f))} -> ${f.outputs.map(shape).join(",")}`);
    }
    if (item.type === "event") {
      const e = item as AbiEvent;
      out.set(`ev:${e.name}`, `${toEventSelector(formatAbiItem(e))} ${e.inputs.map((i) => (i.indexed ? "i" : "-")).join("")}`);
    }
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
    expect(vault).toMatch(/uint64 public constant REQUEST_TTL = 1 hours;/);
    expect(VAULT_REQUEST_TTL_SECONDS).toBe(3600);
  });
});
