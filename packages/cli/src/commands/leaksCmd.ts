/** `<name> leaks`: the leak counter, from the running bridge or from `leaks.json` (spec S3 § 4). */
import { BridgeStatusSchema } from "@am/sdk";
import { configPath, type ResolvedConfig } from "../config.ts";
import { createLeakCounter, formatBytes } from "../ledger.ts";

export async function showLeaks(config: ResolvedConfig, deps: { fetch: typeof globalThis.fetch; log: (line: string) => void }): Promise<number> {
  const totals = await createLeakCounter(configPath(config.configDir, "leaks")).read();
  let running = false;
  try {
    const response = await deps.fetch(`http://127.0.0.1:${config.bridgePort}/local/status`, { headers: { accept: "application/json" } });
    running = response.ok && BridgeStatusSchema.safeParse(await response.json()).success;
  } catch {
    running = false;
  }
  deps.log(`Sent in clear to unverified machines: ${formatBytes(totals.sentInClearToUnverifiedBytes)}`);
  deps.log(`Encrypted (HPKE) to machines verified on Hedera: ${formatBytes(totals.sentEncryptedToVerifiedBytes)} in ${totals.requests} requests, since ${totals.since}`);
  for (const [address, machine] of Object.entries(totals.byMachine)) {
    deps.log(`  ${machine.role.padEnd(20)} ${address}  ${formatBytes(machine.encryptedBytes).padStart(9)}  ${machine.requests} requests`);
  }
  deps.log(
    running
      ? `Detail page: http://127.0.0.1:${config.bridgePort}/local/leaks`
      : "The bridge is not running: the detail page opens on 127.0.0.1 while it runs.",
  );
  deps.log("Counted before encryption, per destination; no content is kept. Our machines receive the content too: each is verified on Hedera first.");
  return 0;
}
