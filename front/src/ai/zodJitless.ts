// Chargé avant le sdk dans la partie chiffrée du chat : les analyseurs compilés de zod sondent `new Function` à leur
// première lecture, ce que la politique du site refuse (pas d'`unsafe-eval`, web/csp.ts). Les analyseurs simples
// donnent les mêmes réponses (comme web/src/zodConfig.ts).
import { config } from "zod";

config({ jitless: true });
