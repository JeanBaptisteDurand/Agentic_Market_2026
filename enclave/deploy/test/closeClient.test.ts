/**
 * The admission command exits once it has printed its result: the operator's Hedera client is
 * closed at the end. Unclosed, its 24-hour address-book update timer kept Node's event loop alive, and every
 * `admit.ts` run of December 5, 2026 printed its result and never returned. Offline: the client
 * is only built and closed; nothing is sent.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdmissionWrites } from "../src/adapters.ts";

afterEach(() => vi.restoreAllMocks());

describe("the admission frees its Hedera client", () => {
  it("close() closes the operator's client, and only when called", () => {
    const close = vi.spyOn(Client.prototype, "close");
    const writes = createAdmissionWrites({ rpcUrls: ["http://127.0.0.1:1"], enclaveRegistry: "0x00000000000000000000000000000000006b1a01", operatorId: "0.0.7019603", operatorKey: PrivateKey.generateECDSA().toStringRaw() });
    expect(close).not.toHaveBeenCalled();
    writes.close?.();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("admit.ts closes it right after printing the result", () => {
    const source = readFileSync(join(import.meta.dirname, "../src/cli/admit.ts"), "utf8");
    const printed = source.lastIndexOf("printJson({ ...result, identity });");
    expect(printed).toBeGreaterThan(-1);
    expect(source.slice(printed).trimEnd()).toBe("printJson({ ...result, identity });\nwrites.close?.();");
  });
});
