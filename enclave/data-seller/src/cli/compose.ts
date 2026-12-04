/**
 * Builds the data seller's compose and checks it (I14):
 *
 *   node enclave/data-seller/src/cli/compose.ts --config enclave/data-seller/deploy/data-seller.json --out out/data-seller
 *
 * Writes `docker-compose.yml` (for `phala deploy -c`) and `app-compose.json` (sha256 of its bytes
 * is the compose hash), prints the compose hash and the checks, and exits 1 if one fails.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { dataSellerCompose, type DataSellerComposeInput } from "../compose.ts";

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const { values } = parseArgs({ options: { config: { type: "string" }, out: { type: "string" } } });
if (!values.config || !values.out) fail("usage: compose.ts --config <data-seller.json> --out <dir>");
const text = readFileSync(values.config!, "utf8");
if (/"[^"]*todo[^"]*"/i.test(text)) fail(`${values.config} still has TODO values: fill them first`);
let built: ReturnType<typeof dataSellerCompose>;
try {
  built = dataSellerCompose(JSON.parse(text) as DataSellerComposeInput);
} catch (error) {
  fail(error instanceof Error ? error.message : "cannot build the compose");
}
mkdirSync(values.out!, { recursive: true });
writeFileSync(join(values.out!, "docker-compose.yml"), built!.dockerCompose);
writeFileSync(join(values.out!, "app-compose.json"), built!.appComposeJson);
process.stdout.write(`${JSON.stringify({ role: built!.role, composeHash: built!.composeHash, check: built!.check, files: ["docker-compose.yml", "app-compose.json"] }, null, 2)}\n`);
if (!built!.check.ok) process.exit(1);
