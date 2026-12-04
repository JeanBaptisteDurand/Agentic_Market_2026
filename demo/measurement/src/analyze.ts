/**
 * The analyzer of one recorded session (design doc § 1.7): decode the JSON bodies, then count
 * (a) the bytes sent in all (every request, history included), (b) the DISTINCT repository content
 * that left (3-line windows, distinct files), (c) the secrets, classed. Two figures on purpose:
 * the agent resends its history at every turn.
 *
 * The analysis holds no secret value and no request content: counts, repository paths, classes.
 */
import { bodyTexts, normalizeLine, readBody, readRecording } from "./decode.ts";
import type { RepoSpec } from "./protocol.ts";
import { filesContaining, matchContent, type RepoIndex } from "./repoIndex.ts";
import { builtinHits, classifySecrets, pemBlockHits, type Gitleaks, type SecretFinding, type FindingClass } from "./secrets.ts";

export type SessionAnalysis = {
  v: 1;
  repo: string;
  commit: string | null;
  requests: number;
  /** Every byte of every request body (as sent: the history is counted each time). */
  bytesToProvider: number;
  /** Bytes of the decoded text, distinct chunks only (an indication of the history's weight). */
  distinctDecodedBytes: number;
  distinctRepoLines: number;
  distinctRepoBytes: number;
  /** Repository files with recognized content. */
  filesSent: string[];
  secrets: { counts: Record<FindingClass, number>; notFromRepository: number; findings: SecretFinding[]; scanners: string[] };
  /** The `startedAt` of the session record analyzed (the runner fills it; publish checks it). */
  sessionStartedAt: string | null;
};

/** Decoded, distinct text chunks of a list of bodies (in order of first appearance). */
export function distinctChunks(bodies: Iterable<Uint8Array | string>): string[] {
  const seen = new Set<string>();
  for (const body of bodies) for (const chunk of bodyTexts(body)) seen.add(chunk);
  return [...seen];
}

export async function analyzeBodies(input: {
  bodies: Array<Uint8Array | string>;
  repo: RepoSpec;
  commit: string | null;
  index: RepoIndex;
  gitleaks: Gitleaks | null;
}): Promise<SessionAnalysis> {
  const bytesToProvider = input.bodies.reduce((sum, b) => sum + (typeof b === "string" ? Buffer.byteLength(b, "utf8") : b.byteLength), 0);
  const chunks = distinctChunks(input.bodies);
  const content = matchContent(input.index, chunks);

  // Secrets: on the decoded text, line-number prefixes removed, each distinct chunk once.
  const normalized = chunks.map((c) => c.split(/\r?\n/).map(normalizeLine).join("\n"));
  const hits = [...builtinHits(normalized.flatMap((c) => c.split("\n"))), ...pemBlockHits(normalized)];
  const scanners = ["built-in patterns"];
  if (input.gitleaks !== null) {
    hits.push(...(await input.gitleaks.scan(normalized.join("\n\n"))));
    scanners.push(`gitleaks ${input.gitleaks.version}`);
  }
  const summary = classifySecrets(hits, input.repo, (value) => filesContaining(input.index, value), content.files);

  return {
    v: 1,
    repo: input.repo.name,
    commit: input.commit,
    requests: input.bodies.length,
    bytesToProvider,
    distinctDecodedBytes: chunks.reduce((sum, c) => sum + Buffer.byteLength(c, "utf8"), 0),
    distinctRepoLines: content.distinctLines,
    distinctRepoBytes: content.distinctBytes,
    filesSent: content.files,
    secrets: { ...summary, scanners },
    sessionStartedAt: null,
  };
}

/** Analyzes a recording folder written by the relay. */
export async function analyzeRecording(input: { dir: string; repo: RepoSpec; commit: string | null; index: RepoIndex; gitleaks: Gitleaks | null }): Promise<SessionAnalysis> {
  const recording = await readRecording(input.dir);
  const bodies: Buffer[] = [];
  for (const r of recording.requests) bodies.push(await readBody(recording, r));
  return analyzeBodies({ bodies, repo: input.repo, commit: input.commit, index: input.index, gitleaks: input.gitleaks });
}
