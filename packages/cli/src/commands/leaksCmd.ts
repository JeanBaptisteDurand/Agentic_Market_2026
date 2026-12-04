/**
 * `<name> leaks`: the leak counter, from the running bridge or from `leaks.json` (spec S3 § 4).
 * The bridge's detail page needs the local token, which a browser cannot send: the command reads it
 * (after the bridge's proof) and writes it to `leaks.html` in the config folder (0600).
 */
import { join } from "node:path";
import { BridgeStatusSchema } from "@am/sdk";
import { contactBridge } from "../bridge/client.ts";
import { configPath, type ResolvedConfig } from "../config.ts";
import { createLeakCounter, formatBytes } from "../ledger.ts";
import { writeAtomic } from "../secureFile.ts";
import { BridgeTokenFileError, readBridgeToken } from "../wallets.ts";

/** The detail page, written by `leaks` from the running bridge (a browser cannot send the local token). */
export const LEAKS_PAGE_FILE = "leaks.html";

export async function showLeaks(config: ResolvedConfig, deps: { fetch: typeof globalThis.fetch; log: (line: string) => void }): Promise<number> {
  const totals = await createLeakCounter(configPath(config.configDir, "leaks")).read();
  let page: string | null = null;
  try {
    const token = await readBridgeToken(config.configDir);
    const contact = token === null ? null : await contactBridge(deps.fetch, config.bridgePort, token);
    if (contact?.ok) {
      const status = await deps.fetch(`${contact.url}/local/status`, { headers: { accept: "application/json", ...contact.headers } });
      if (status.ok && BridgeStatusSchema.safeParse(await status.json()).success) {
        const html = await deps.fetch(`${contact.url}/local/leaks`, { headers: { accept: "text/html", ...contact.headers } });
        if (html.ok) {
          page = join(config.configDir, LEAKS_PAGE_FILE);
          await writeAtomic(page, await html.text());
        }
      }
    }
  } catch (error) {
    page = null;
    // the token file is refused (a link, readable by others): say why, the counts below still print
    if (error instanceof BridgeTokenFileError) deps.log(error.message);
  }
  deps.log(`Sent in clear to unverified machines: ${formatBytes(totals.sentInClearToUnverifiedBytes)}`);
  deps.log(`Encrypted (HPKE) to machines verified on Hedera: ${formatBytes(totals.sentEncryptedToVerifiedBytes)} in ${totals.requests} requests, since ${totals.since}`);
  for (const [address, machine] of Object.entries(totals.byMachine)) {
    deps.log(`  ${machine.role.padEnd(20)} ${address}  ${formatBytes(machine.encryptedBytes).padStart(9)}  ${machine.requests} requests`);
  }
  deps.log(
    page !== null
      ? `Detail page (from the running bridge, open it in a browser): ${page}`
      : "The bridge is not running: the detail page is written while it runs.",
  );
  deps.log("Counted before encryption, per destination; no content is kept. Our machines receive the content too: each is verified on Hedera first.");
  return 0;
}
