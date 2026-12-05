// « Built for Hedera » (accueil) : ses preuves viennent de l'indexeur (jamais écrites en dur), chaque identifiant est
// un lien HashScan, une réponse inattendue ne montre rien plutôt qu'un lien faux.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentProofs, factoryOf, readHedera } from "@/data/hedera";
import { exampleFleet, exampleHealth } from "@/data/example";

const FRONT = join(import.meta.dirname, "..");

describe("Built for Hedera's proofs", () => {
  it("reads the running agent's vault, journal and host admission from the fleet", () => {
    const a = agentProofs(exampleFleet);
    expect(a?.name).toBe("dca-1");
    expect(a?.vault?.href).toMatch(/^https:\/\/hashscan\.io\/testnet\/contract\/0\.0\.\d+$/);
    expect(a?.journal?.href).toMatch(/^https:\/\/hashscan\.io\/testnet\/topic\/0\.0\.\d+$/);
    expect(a?.page).toMatch(/^\/agents\/dca-1\?owner=0\.0\.\d+$/);
  });

  it("shows nothing for an unexpected answer", () => {
    expect(agentProofs(null)).toBeNull();
    expect(agentProofs({ owner: "x", agents: [] })).toBeNull();
    expect(agentProofs({ owner: "0.0.1", agents: [{ name: "Bad Name!", vault: "0.0.2" }] })).toBeNull();
    expect(agentProofs({ owner: "0.0.1", agents: [{ name: "ok", vault: "javascript:alert(1)", host: { admissionLink: "https://evil.com" } }] })).toMatchObject({ vault: null, hostAdmission: null });
    expect(factoryOf({})).toBeNull();
  });

  it("reads the vault factory from the deployment", () => {
    const health = { ...exampleHealth, deployment: { contracts: { AgentVaultFactory: { contractId: "0.0.42" } }, topics: {} } };
    expect(factoryOf(health)).toEqual({ label: "AgentVaultFactory", id: "0.0.42", href: "https://hashscan.io/testnet/contract/0.0.42" });
  });

  it("marks example data as such", async () => {
    const p = await readHedera({ demo: true });
    expect(p.demo).toBe(true);
    expect(p.agent?.name).toBe("dca-1");
  });

  it("never writes a Hedera id in the section's sources", () => {
    for (const f of ["src/components/HederaScene.tsx", "src/data/hedera.ts"]) {
      expect(readFileSync(join(FRONT, f), "utf8"), f).not.toMatch(/0\.0\.\d{3,}/);
    }
  });
});
