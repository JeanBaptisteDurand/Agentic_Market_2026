import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Fake keys (never real ones): a repeated byte. */
export const FAKE_PLATFORM_KEY = `0x${"5e".repeat(32)}`;
export const FAKE_VERIFIER_KEY = `0x${"6f".repeat(32)}`;
export const FAKE_MACHINE_VERIFIER_KEY = `0x${"7a".repeat(32)}`;
export const FAKE_CREATOR_KEY = `0x${"4b".repeat(32)}`;

/** A temp copy of the deployments example with contract ids, as record-deployment.mjs writes it. */
export function tempDeployments(mutate?: (doc: Record<string, any>) => void): { dir: string; path: string; read(): Record<string, any> } {
  const dir = mkdtempSync(join(tmpdir(), "ops-test-"));
  const doc = JSON.parse(readFileSync(join(REPO_ROOT, "deployments/hedera-testnet.example.json"), "utf8"));
  doc.contracts.EnclaveRegistry.contractId = "0.0.7019009";
  doc.contracts.SkillRegistry.contractId = "0.0.7019010";
  doc.contracts.ReceiptVotes.contractId = "0.0.7019011";
  doc.contracts.AgentVaultFactory.contractId = "0.0.7019012";
  mutate?.(doc);
  const path = join(dir, "hedera-testnet.json");
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  return { dir, path, read: () => JSON.parse(readFileSync(path, "utf8")) };
}

/** Collects what a CLI prints. */
export function capture(): { out: (t: string) => void; err: (t: string) => void; text(): string } {
  let all = "";
  return { out: (t) => (all += t), err: (t) => (all += t), text: () => all };
}

/** Every form a key could leak in. */
export function keyForms(key: string): string[] {
  const bare = key.replace(/^0x/, "");
  return [bare, bare.toUpperCase(), `0x${bare}`, bare.slice(0, 32)];
}
