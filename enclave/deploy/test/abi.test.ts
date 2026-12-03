import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ENCLAVE_REGISTRY_OPERATOR_ABI, ENCLAVE_REGISTRY_VALIDATION_ABI } from "@am/enclave-kit";
import { toFunctionSignature, type Abi, type AbiFunction } from "viem";
import { describe, expect, it } from "vitest";
import { ENCLAVE_REGISTRY_ABI } from "../src/adapters.ts";

const committed = JSON.parse(readFileSync(fileURLToPath(new URL("../../../contracts/abi/EnclaveRegistry.json", import.meta.url)), "utf8")) as Abi;
const functions = committed.filter((x): x is AbiFunction => x.type === "function");
// The reviewed EnclaveRegistry (quote used once, admissions bound to their registry): until it is
// on this branch, the committed ABI is the older one and this check waits.
const reviewed = functions.some((f) => f.name === "quoteUsed");

describe("the EnclaveRegistry fragments the machines and the admission script use", () => {
  it.skipIf(!reviewed)("match the committed contract ABI, signature for signature", () => {
    const ours = ([...ENCLAVE_REGISTRY_ABI, ...ENCLAVE_REGISTRY_OPERATOR_ABI, ...ENCLAVE_REGISTRY_VALIDATION_ABI] as readonly AbiFunction[]).filter((x) => x.type === "function");
    for (const fragment of ours) {
      const theirs = functions.filter((f) => f.name === fragment.name).map((f) => toFunctionSignature(f));
      expect(theirs, fragment.name).toContain(toFunctionSignature(fragment));
    }
  });
});
