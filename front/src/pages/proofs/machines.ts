// La lecture des machines admises, partagée par les onglets Machines et Private AI : l'indexeur, ou, en mode exemple
// (?demo=1), les données d'exemple du front (src/data/example.ts), annoncées comme telles.
import { DEMO } from "@/data/api";
import { exampleMachines } from "@/data/example";
import { parseFullMachines, readIndexer, type Loaded, type Machines } from "./read";

export function loadMachines(): Promise<Loaded<Machines>> {
  if (DEMO) {
    try {
      return Promise.resolve({ kind: "ok", data: parseFullMachines(structuredClone(exampleMachines)) });
    } catch {
      return Promise.resolve({ kind: "failed", message: "The example data is not in the expected format." });
    }
  }
  return readIndexer("/api/machines", parseFullMachines);
}
