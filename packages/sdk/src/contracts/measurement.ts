/**
 * The published measurement (spec S4 § 1, ARCHITECTURE F8, docs/contracts/measurement.md): what
 * one scripted coding session sends out, before (to its usual provider) and after (through the
 * bridge). Written by `demo/measurement` (`publish`), read by the site's measurement page.
 *
 * Version 1. A writer may add fields (the measurement adds `requests`, `distinctRepoLines`,
 * `testKeys`, …): readers ignore them (zod drops unknown keys).
 */
import { z } from "zod";

export const MeasurementSchema = z.object({
  version: z.literal(1),
  publishedAt: z.string(),
  task: z.string().max(400),
  agent: z.string().max(80),
  model: z.string().max(80),
  repos: z
    .array(
      z.object({
        name: z.string().max(80),
        url: z.string().url().nullable(),
        commit: z.string().max(64).nullable(),
        before: z.object({ bytesToProvider: z.number().int().min(0), filesSent: z.number().int().min(0), secretsFound: z.number().int().min(0) }),
        after: z.object({ bytesInClearToUnverified: z.number().int().min(0), bytesSealed: z.number().int().min(0) }),
      }),
    )
    .max(20),
  limits: z.array(z.string().max(300)).max(20),
  scriptsUrl: z.string().url().nullable(),
});
export type Measurement = z.infer<typeof MeasurementSchema>;
