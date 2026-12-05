// Les tests du front (Vitest de la racine), hors ligne : la lecture et la conversion des réponses de l'indexeur, la
// commande d'installation honnête, le nom, les textures fixes. Sans les greffons de la page (React, Tailwind).
import { defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { include: ["test/**/*.test.ts", "test/**/*.test.tsx"], environment: "node" },
});
