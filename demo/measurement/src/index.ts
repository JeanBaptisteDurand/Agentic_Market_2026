/** The measurement (BUILD-PLAN "Le transverse", spec S3 § 4): relay, analyzer, fixture, runner. */
export { startRelay, checkUpstream, targetUrl, recordedPath, RELAY_HOST, PROVIDER_HOSTS, type Relay, type RelayOptions, type RecordedRequest } from "./relay.ts";
export { bodyTexts, normalizeLine, readRecording } from "./decode.ts";
export { buildIndex, indexRepository, matchContent, filesContaining, WINDOW, MIN_WINDOW_CHARS, type RepoIndex, type ContentMatch } from "./repoIndex.ts";
export { builtinHits, classifySecrets, findGitleaks, type Gitleaks, type SecretFinding, type SecretSummary, type FindingClass } from "./secrets.ts";
export { analyzeBodies, analyzeRecording, distinctChunks, type SessionAnalysis } from "./analyze.ts";
export { fixtureFiles, fixtureSecrets, writeFixture, FAKE_MARKER } from "./fixture.ts";
export { REPOS, RESERVE, SETTINGS, PERMISSION, LIMITS, TASK_A, TASK_B, FIXTURE_NAME, findRepo, type RepoSpec, type SecretClass } from "./protocol.ts";
export { ResultsSchema, AfterSchema, buildResults, type Results, type AfterResult } from "./results.ts";
export { planLines, prepare, installAgent, runBefore, runAfter, analyze, publish, verifyCheckout, checkCleanAncestors, agentArgs, agentEnv, openCodeConfig, agentBinary, realDeps, type RunnerDeps } from "./run.ts";
