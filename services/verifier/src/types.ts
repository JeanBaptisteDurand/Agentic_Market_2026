/**
 * The verifier's data: findings, checks, the report (spec S5 § 8, docs/contracts/services.md).
 *
 * The report is the evidence for one status. Everything in it is deterministic for the same
 * package and the same image (no clock, no temporary path, no build log): its sha256 over the
 * canonical JSON is `reportHash`, so the same verification gives the same hash.
 */
import type { VERIFY_FINDINGS } from "@am/sdk";

/** The four rule families of spec S5 § 8.2 (the sdk's `VERIFY_FINDINGS`, the `verify` topic). */
export type FindingKind = (typeof VERIFY_FINDINGS)[number];

/** One piece of evidence for a finding. `source: "rules"` is the static analysis; `"run"` is the network-less run. */
export type Finding = {
  kind: FindingKind;
  source: "rules" | "run" | "secrets";
  /** Which rule matched (`http-url`, `dotenv-file`, `eval`…). */
  rule: string;
  /** The file, relative to the package (posix), or `run` for the run. */
  file: string;
  /** 1-based line; 0 when not applicable. */
  line: number;
  /** A short excerpt (at most 120 characters); for a secret, never the secret itself. */
  excerpt: string;
};

export type SkillStatusVerdict = "verified" | "flagged" | "rejected";

export type CheckResult = { ok: boolean; problems: string[] };

export type BuildResult =
  | {
      ok: true;
      /** `registry/name@sha256:<64 hex>` when pushed; `sha256:<64 hex>` (the local image id) otherwise. */
      imageRef: string;
      /** The 64 hex digits of the digest. */
      digest: string;
      pushed: boolean;
    }
  | { ok: false; error: string };

export type RunOutput = { name: string; bytes: number; sha256: string };

export type RunResult =
  | {
      ok: boolean;
      exitCode: number | null;
      timedOut: boolean;
      outputs: RunOutput[];
      /** Connection attempts seen in the worker's output: they all failed (no network). */
      networkAttempts: number;
      problems: string[];
    }
  | { ok: false; skipped: true; problems: string[] };

/**
 * What one build of the worker image is made of, as hashes (`src/reuse.ts`): the regenerated
 * Dockerfile with our wrapper stage, the build context (every file's path and sha256), the
 * supervisor, the build's network. `hash` = sha256 of the canonical JSON of the other fields; the
 * image carries it in a label of ours.
 */
export type BuildInputs = {
  format: string;
  dockerfileSha256: string;
  contextSha256: string;
  supervisorSha256: string;
  network: "none" | "default";
  hash: `0x${string}`;
};

/** What the creator published in `SkillRegistry` (or gave on the command line). */
export type Published = { imageId: `0x${string}`; packageHash: `0x${string}` };

/** The full report (its canonical JSON is hashed). */
export type VerifyReport = {
  v: 1;
  type: "skill-verification";
  skill: string | null;
  version: string | null;
  manifestHash: `0x${string}`;
  status: SkillStatusVerdict;
  /** One line: `verified`, `flagged: …`, `rejected: …`. */
  summary: string;
  findings: FindingKind[];
  checks: {
    manifest: CheckResult;
    /** `network`: the build's network ("default" only for an allowed apt step), `aptPackages` installed by it. */
    /** `modes`: the commands the supervisor runs per mode in the worker image (the wrapper stage). */
    template: CheckResult & { dockerfile: "package" | "verifier-template" | "none"; network: "none" | "default"; aptPackages: string[]; modes: Record<string, string[]> };
    context: CheckResult & { files: number; bytes: number };
    build: { ok: boolean; problems: string[] };
    run: { ok: boolean; skipped: boolean; exitCode: number | null; timedOut: boolean; networkAttempts: number; outputs: RunOutput[]; problems: string[] };
    /** I13: the published fingerprints against the measured ones. */
    fingerprints: {
      compared: boolean;
      imageIdMatches: boolean | null;
      packageHashMatches: boolean | null;
      /** The manifest's `image` field against the image built here. */
      manifestImage: "matches" | "placeholder" | "differs" | "not-built" | "not-sealed";
      problems: string[];
    };
  };
  measured: {
    /**
     * The worker image built from source (the one that runs, I13): the creator's stages, then our
     * wrapper stage (the skill base's supervisor as entry point). The manifest's `image` and the
     * skill compose's `workerImage` must name this one.
     */
    workerImage: string | null;
    workerDigest: string | null;
    composeHash: `0x${string}` | null;
    imageId: `0x${string}` | null;
    packageHash: `0x${string}`;
    /** sha256 of the supervisor file put in the worker image. */
    supervisorSha256: string;
    /** What the image was built from (null when the package was refused before the build). */
    buildInputs: BuildInputs | null;
  };
  published: Published | null;
  evidence: Finding[];
  /** How much evidence was cut (the report keeps at most 50 lines). */
  evidenceOmitted: number;
  verifier: { name: string; version: string; rules: string };
};
