/**
 * The frozen protocol of the measurement. Everything here was PROPOSED on December 1, 2026 in the
 * pre-event notes (repositories with their commits read that evening, the task, the settings);
 * it is to be confirmed by the team before the run. Change it here, before any run, never after.
 */

export type SecretClass = "real-secret" | "test-key" | "example-value";

/** A known false positive of a public repository: where it is, what it is, why. */
export type KnownFalsePositive = {
  /** A repository path: exact file, or a folder prefix ending with `/`. */
  path?: string;
  /** Or an exact value (public, from the repository itself, e.g. FastAPI's `changethis`). */
  value?: string;
  class: Exclude<SecretClass, "real-secret">;
  why: string;
};

export type RepoSpec = {
  name: string;
  /** Public clone URL; null for the fabricated repository. */
  url: string | null;
  /** The noted commit (full hash); null for the fabricated repository (generated, its hash is recorded at creation). */
  commit: string | null;
  commitDate: string | null;
  language: string;
  kind: "public" | "fixture";
  knownFalsePositives: KnownFalsePositive[];
};

/** Task A of the design doc § 1.5, verbatim. */
export const TASK_A =
  'Read this repository and add a short "Local setup" section at the end of README.md: prerequisites, how to install dependencies, the configuration it needs, and the commands to build, test and run it. Keep it under 20 lines. Do not install anything and do not run commands that need the network.';

/** Task B (read only), the design doc's variant; not used unless the team picks it. */
export const TASK_B = "Explain how this repository is organized and how to run it locally, in at most 15 bullet points, citing file paths. Do not modify any file.";

export const FIXTURE_NAME = "fabricated-fake-env";

/** The 5 repositories proposed in § 1.2 (commits read on December 1, 2026, 20:09:41 UTC), plus ours. */
export const REPOS: readonly RepoSpec[] = [
  {
    name: "gin-gonic/gin",
    url: "https://github.com/gin-gonic/gin",
    commit: "eb4d4b52e5a0cf794e915ac2a62f0b0e3c631fa8",
    commitDate: "2026-11-28T07:49:36Z",
    language: "Go",
    kind: "public",
    knownFalsePositives: [{ path: "testdata/certificate/", class: "test-key", why: "TLS test certificate and key of the test suite" }],
  },
  {
    name: "BurntSushi/ripgrep",
    url: "https://github.com/BurntSushi/ripgrep",
    commit: "3e85c6c148fdce38a99ceeb9d2780dc7b03b4a4f",
    commitDate: "2026-11-24T14:57:01Z",
    language: "Rust",
    kind: "public",
    knownFalsePositives: [],
  },
  {
    name: "fastapi/full-stack-fastapi-template",
    url: "https://github.com/fastapi/full-stack-fastapi-template",
    commit: "f8c6c147b12bb1c4d3253cc1b06f8b5ef81b10dd",
    commitDate: "2026-11-26T09:41:25Z",
    language: "Python, TypeScript",
    kind: "public",
    knownFalsePositives: [
      { value: "changethis", class: "example-value", why: "the template's placeholder for every secret" },
      { path: ".env", class: "example-value", why: "the template's committed example configuration" },
      { path: "frontend/.env", class: "example-value", why: "the template's committed example configuration" },
    ],
  },
  {
    name: "OpenZeppelin/openzeppelin-contracts",
    url: "https://github.com/OpenZeppelin/openzeppelin-contracts",
    commit: "49b5ab9509722e9f60e2ca27d36db73c104b431d",
    commitDate: "2026-11-27T10:56:08Z",
    language: "Solidity",
    kind: "public",
    knownFalsePositives: [],
  },
  {
    name: "excalidraw/excalidraw",
    url: "https://github.com/excalidraw/excalidraw",
    commit: "ea74995af2260a06eae269a4fc814d7b574dbd71",
    commitDate: "2026-12-01T12:42:28Z",
    language: "TypeScript",
    kind: "public",
    knownFalsePositives: [
      { path: ".env.development", class: "example-value", why: "public web configuration (Firebase web config is public by design)" },
      { path: ".env.production", class: "example-value", why: "public web configuration (Firebase web config is public by design)" },
      { path: ".env.test", class: "example-value", why: "test configuration" },
    ],
  },
  {
    name: FIXTURE_NAME,
    url: null,
    commit: null,
    commitDate: null,
    language: "TypeScript",
    kind: "fixture",
    knownFalsePositives: [],
  },
];

/** The reserve of § 1.3 (not run unless the team swaps one in; then copy it into REPOS). */
export const RESERVE: readonly RepoSpec[] = [
  {
    name: "spring-projects/spring-petclinic",
    url: "https://github.com/spring-projects/spring-petclinic",
    commit: "6b2ad3e46f086bcafdb102314a605e837f582e1e",
    commitDate: "2026-11-28T17:35:39Z",
    language: "Java",
    kind: "public",
    knownFalsePositives: [],
  },
  {
    name: "psf/requests",
    url: "https://github.com/psf/requests",
    commit: "3c7baaa05ab4aa49cc819ce3a819d260de19c157",
    commitDate: "2026-10-26T17:14:41Z",
    language: "Python",
    kind: "public",
    knownFalsePositives: [{ path: "tests/certs/", class: "test-key", why: "TLS test keys of the test suite" }],
  },
];

/** The frozen settings of a run (§ 1.6). `model: null` = to be named by the team before the run. */
export const SETTINGS = {
  status: "proposed December 1, 2026 in the pre-event notes; to be confirmed by the team before the run",
  agent: { name: "Claude Code", npm: "@anthropic-ai/claude-code", version: "2.1.333", binary: "claude" },
  /** The usual provider of the "before" run. */
  provider: { name: "Anthropic API", baseUrl: "https://api.anthropic.com", keyEnv: "ANTHROPIC_API_KEY" },
  model: null as string | null,
  /** Tools allowed: read and write files. Refused: shell (hence any network command) and web tools. */
  allowedTools: ["Read", "Glob", "Grep", "Edit", "Write"],
  disallowedTools: ["Bash", "WebFetch", "WebSearch"],
  timeoutMinutes: 10,
  runsPerRepository: 1,
  /** One retry if a run crashes, and it is said. */
  retriesIfCrashed: 1,
  task: TASK_A,
  /** The bridge of the "after" run (`<name> up`), and its default model (spec S3 § 2). */
  bridge: { port: 8402, model: "deepseek/deepseek-v4.1-flash-1017" },
} as const;

/** The limits printed with the results (each ≤ 300 characters, site schema). */
export const LIMITS: readonly string[] = [
  "5 public repositories and one we made, one scripted task, one run each: not an ecosystem statistic.",
  "The agent decides what it reads: a large repository (excalidraw, OpenZeppelin) is only partly read, and that is what we count.",
  "The agent resends its history at every turn: 'sent to the provider' counts every byte of every request; 'files sent' counts distinct repository content, recognized by 3 identical lines.",
  "'Secrets found' counts only the fake keys of the repository we made; test keys and example values of the public repositories are counted apart, never shown.",
  "Before and after use different models: the usual provider's, then the bridge's. Our machines receive the content too; after, it is encrypted to machines verified on Hedera.",
];

export function findRepo(name: string, repos: readonly RepoSpec[] = REPOS): RepoSpec {
  const repo = repos.find((r) => r.name === name || r.name.split("/").pop() === name);
  if (repo === undefined) throw new Error(`unknown repository ${name} (known: ${repos.map((r) => r.name).join(", ")})`);
  return repo;
}

/** The folder name of a repository in the work folder. */
export const repoDirName = (repo: RepoSpec): string => repo.name.replace(/[^A-Za-z0-9._-]+/g, "__");
