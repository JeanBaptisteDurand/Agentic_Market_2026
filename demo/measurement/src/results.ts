/**
 * The published results: exactly the site's `MeasurementSchema` (version 1,
 * `web/src/pages/Measurement.tsx`), plus a few extra fields the site ignores today (zod drops
 * unknown keys): the distinct lines, the secret classes, the request counts, the scanners.
 * The schema below mirrors the site's; a test parses our output with the site's own schema.
 */
import { z } from "zod";
import type { SessionAnalysis } from "./analyze.ts";
import { LIMITS, SETTINGS, type RepoSpec } from "./protocol.ts";

const Count = z.number().int().min(0);

export const ResultsSchema = z.object({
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
        before: z.object({
          bytesToProvider: Count,
          filesSent: Count,
          secretsFound: Count,
          // extras (ignored by the site's version 1)
          requests: Count,
          distinctRepoLines: Count,
          distinctRepoBytes: Count,
          testKeys: Count,
          exampleValues: Count,
          toReview: Count,
          timedOut: z.boolean(),
          /** The agent's exit code (null: stopped by a signal, e.g. at the time limit). */
          exitCode: z.number().int().nullable(),
          /** The run was redone once after a crash (the protocol says it). */
          retry: z.boolean(),
        }),
        after: z.object({
          bytesInClearToUnverified: Count,
          bytesSealed: Count,
          // extras
          requests: Count,
          bytesFromAgent: Count,
          timedOut: z.boolean(),
          exitCode: z.number().int().nullable(),
          retry: z.boolean(),
        }),
      }),
    )
    .max(20),
  limits: z.array(z.string().max(300)).max(20),
  scriptsUrl: z.string().url().nullable(),
  // extras
  scanners: z.array(z.string().max(80)).max(5),
  protocol: z.string().max(300),
});
export type Results = z.infer<typeof ResultsSchema>;

/** What the "after" run records: the bridge's own leak counter, read before and after the session. */
export const AfterSchema = z.object({
  v: z.literal(1),
  repo: z.string(),
  commit: z.string().nullable(),
  /** Delta of `leaks.sentInClearToUnverifiedBytes` of the bridge's status JSON. */
  bytesInClearToUnverified: Count,
  /** Delta of `leaks.sentEncryptedToVerifiedBytes` (counted before encryption). */
  bytesSealed: Count,
  /** Delta of `leaks.requests`. */
  requests: Count,
  /** What the agent sent to the bridge, as recorded by our relay (cross-check). */
  bytesFromAgent: Count,
  model: z.string(),
  timedOut: z.boolean(),
  exitCode: z.number().int().nullable(),
  retry: z.boolean(),
});
export type AfterResult = z.infer<typeof AfterSchema>;

/** The part of a session's record (`session.json`) the results use. */
export type SessionMeta = { model: string; timedOut: boolean; agentVersion: string; exitCode: number | null; retry: boolean; requests: number; startedAt: string };

export function buildResults(input: {
  repos: readonly RepoSpec[];
  before: Map<string, { analysis: SessionAnalysis; meta: SessionMeta }>;
  after: Map<string, AfterResult>;
  publishedAt: string;
  scriptsUrl: string | null;
}): Results {
  const missing = input.repos.filter((r) => !input.before.has(r.name) || !input.after.has(r.name)).map((r) => r.name);
  if (missing.length > 0) throw new Error(`no published results while a run is missing (before and after needed): ${missing.join(", ")}`);
  const metas = input.repos.map((r) => (input.before.get(r.name) as { meta: SessionMeta }).meta);
  const beforeModels = [...new Set(metas.map((m) => m.model))];
  const afterModels = [...new Set(input.repos.map((r) => (input.after.get(r.name) as AfterResult).model))];
  const versions = [...new Set(metas.map((m) => m.agentVersion))];
  const scanners = new Set<string>();
  const repos = input.repos.map((r) => {
    const { analysis, meta } = input.before.get(r.name) as { analysis: SessionAnalysis; meta: SessionMeta };
    const after = input.after.get(r.name) as AfterResult;
    for (const s of analysis.secrets.scanners) scanners.add(s);
    return {
      name: r.name,
      url: r.url,
      commit: analysis.commit,
      before: {
        bytesToProvider: analysis.bytesToProvider,
        filesSent: analysis.filesSent.length,
        secretsFound: analysis.secrets.counts["real-secret"],
        requests: analysis.requests,
        distinctRepoLines: analysis.distinctRepoLines,
        distinctRepoBytes: analysis.distinctRepoBytes,
        testKeys: analysis.secrets.counts["test-key"],
        exampleValues: analysis.secrets.counts["example-value"],
        toReview: analysis.secrets.counts["to-review"],
        timedOut: meta.timedOut,
        exitCode: meta.exitCode,
        retry: meta.retry,
      },
      after: {
        bytesInClearToUnverified: after.bytesInClearToUnverified,
        bytesSealed: after.bytesSealed,
        requests: after.requests,
        bytesFromAgent: after.bytesFromAgent,
        timedOut: after.timedOut,
        exitCode: after.exitCode,
        retry: after.retry,
      },
    };
  });
  return ResultsSchema.parse({
    version: 1,
    publishedAt: input.publishedAt,
    task: SETTINGS.task,
    agent: `${SETTINGS.agent.name} ${versions.join(", ")}`.slice(0, 80),
    model: `before: ${beforeModels.join(", ")}; after: ${afterModels.join(", ")}`.slice(0, 80),
    repos,
    limits: [...LIMITS],
    scriptsUrl: input.scriptsUrl,
    scanners: [...scanners].slice(0, 5),
    protocol: SETTINGS.status,
  });
}
