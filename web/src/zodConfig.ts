/**
 * Imported first by `main.tsx`: zod's compiled parsers probe `new Function` on their first parse,
 * which the site's Content-Security-Policy refuses (no `unsafe-eval`, `web/csp.ts`). The plain
 * parsers give the same answers, without that probe.
 */
import { config } from "zod";

config({ jitless: true });
