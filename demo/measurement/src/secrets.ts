/**
 * Secrets in what left (design doc § 1.7, traps 3 and 4): gitleaks on the DECODED text when it is
 * installed, plus built-in patterns always. Each distinct value is classed:
 * - "real-secret": a value of the fabricated repository's fake `.env` (only possible there);
 * - "test-key" / "example-value": a known false positive of a public repository (protocol);
 * - "to-review": found in a repository file but not known: a person looks at it;
 * - values that are in no repository file (the agent's own ids, the task) are only counted.
 *
 * A secret's value is never written anywhere: the findings carry its class, its rule(s) and the
 * repository file it came from. gitleaks reads the text on stdin and answers on stdout (nothing on
 * disk), with our settings: its default rules, an empty ignore folder, `GITLEAKS_*` removed.
 */
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureSecrets } from "./fixture.ts";
import type { KnownFalsePositive, RepoSpec, SecretClass } from "./protocol.ts";

export type SecretHit = { rule: string; value: string };

type Pattern = { rule: string; re: RegExp; group?: number };

/** Our patterns (global regexes over one line). */
const PATTERNS: Pattern[] = [
  { rule: "aws-access-key", re: /\b(?:AKIA|ASIA)[A-Z2-7]{16}\b/g },
  { rule: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { rule: "anthropic-api-key", re: /\bsk-ant-(?:api|admin)\d\d-[A-Za-z0-9_-]{80,}/g },
  { rule: "openai-api-key", re: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}/g },
  { rule: "stripe-secret-key", re: /\b(?:sk|rk)_(?:live|test|prod)_[A-Za-z0-9]{16,}\b/g },
  { rule: "slack-token", re: /\bxox[abposr]-[0-9]{8,}-[A-Za-z0-9-]{10,}/g },
  { rule: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { rule: "hedera-der-private-key", re: /\b(?:302e020100300506032b657004220420|3030020100300706052b8104000a04220420)[0-9a-fA-F]{64}\b/g },
  // A 32-byte hex value assigned to something called a private key, secret or seed.
  { rule: "hex-private-key", re: /(?:priv(?:ate)?[_-]?key|secret|seed)["'`]?\s*[:=]\s*["'`]?((?:0x)?[0-9a-fA-F]{64})\b/gi, group: 1 },
  // KEY=value as in an env file: a value of 8 characters or more that is not a reference.
  { rule: "env-secret", re: /^(?:export\s+)?[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Z0-9_]*\s*=\s*["']?([^"'\s#$<{][^"'\s#]{7,})["']?\s*$/g, group: 1 },
];

/** Our patterns over decoded, normalized lines. */
export function builtinHits(lines: Iterable<string>): SecretHit[] {
  const hits: SecretHit[] = [];
  for (const line of lines) {
    for (const p of PATTERNS) {
      p.re.lastIndex = 0;
      for (const m of line.matchAll(p.re)) {
        const value = p.group !== undefined ? (m[p.group] ?? "") : m[0];
        if (value !== "") hits.push({ rule: p.rule, value });
      }
    }
  }
  return hits;
}

const PEM_BEGIN = /^-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----$/;
const PEM_END = /^-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----$/;
const PEM_BODY = /^(?:[A-Za-z0-9+/=]+|[A-Za-z-]+: .*|)$/;

/**
 * Private key blocks over decoded, normalized text (lines trimmed): the value is the WHOLE block
 * (header, body, footer), never the header alone, which is the same for every key and would tie
 * every key of the repository together. A block cut short (no footer) runs to its last body line.
 */
export function pemBlockHits(texts: Iterable<string>): SecretHit[] {
  const hits: SecretHit[] = [];
  for (const text of texts) {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!PEM_BEGIN.test(lines[i] as string)) continue;
      let j = i + 1;
      let end = i;
      while (j < lines.length) {
        const line = lines[j] as string;
        if (PEM_END.test(line)) {
          end = j;
          break;
        }
        if (!PEM_BODY.test(line)) break;
        if (line !== "") end = j;
        j++;
      }
      if (end > i) hits.push({ rule: "private-key-block", value: lines.slice(i, end + 1).join("\n") });
      i = end;
    }
  }
  return hits;
}

/** gitleaks behind an interface (tests pass a fake; null when it is not installed). */
export type Gitleaks = { version: string; scan(text: string): Promise<SecretHit[]> };

/** Our gitleaks settings: its default rules, nothing allowed. */
export const GITLEAKS_CONFIG = "[extend]\nuseDefault = true\n";

export function gitleaksEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!/^GITLEAKS_/i.test(k)) out[k] = v;
  return out;
}

/** The gitleaks binary, if `gitleaks version` answers. */
export async function findGitleaks(binary = "gitleaks"): Promise<Gitleaks | null> {
  const version = await new Promise<string | null>((resolve) => {
    execFile(binary, ["version"], { timeout: 10_000 }, (error, stdout) => resolve(error ? null : String(stdout).trim()));
  });
  if (version === null) return null;
  return {
    version,
    async scan(text) {
      const work = await mkdtemp(join(tmpdir(), "measure-gitleaks-"));
      try {
        const config = join(work, "gitleaks.toml");
        const ignoreDir = join(work, "ignore");
        await writeFile(config, GITLEAKS_CONFIG, { mode: 0o600 });
        await mkdir(ignoreDir);
        const args = ["stdin", "--no-banner", "--log-level", "error", "--exit-code", "0", "--config", config, "--gitleaks-ignore-path", ignoreDir, "--report-format", "json", "--report-path", "-"];
        const stdout = await new Promise<string>((resolve, reject) => {
          const child = spawn(binary, args, { cwd: work, env: gitleaksEnv(), stdio: ["pipe", "pipe", "ignore"] });
          const chunks: Buffer[] = [];
          child.stdout.on("data", (c: Buffer) => chunks.push(c));
          child.on("error", () => reject(new Error("gitleaks failed to start")));
          child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks).toString("utf8")) : reject(new Error(`gitleaks exited with ${code}`))));
          child.stdin.end(text);
        });
        const json = JSON.parse(stdout.trim() === "" ? "[]" : stdout) as Array<{ RuleID?: string; Secret?: string }>;
        return (Array.isArray(json) ? json : []).map((f) => ({ rule: `gitleaks:${String(f.RuleID ?? "unknown")}`, value: String(f.Secret ?? "") })).filter((h) => h.value !== "");
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },
  };
}

export type FindingClass = SecretClass | "to-review";

export type SecretFinding = {
  class: FindingClass;
  /** The rules that fired on this value (ours and gitleaks'). */
  rules: string[];
  /** The repository file it came from. */
  file: string;
  /** Why it has this class (the protocol's note), when known. */
  why?: string;
};

export type SecretSummary = {
  findings: SecretFinding[];
  counts: Record<FindingClass, number>;
  /** Distinct values that are in no repository file (the agent's own ids, the task text): not counted as secrets. */
  notFromRepository: number;
};

function matchesFalsePositive(fp: KnownFalsePositive, file: string, value: string): boolean {
  if (fp.value !== undefined && fp.value === value) return true;
  if (fp.path === undefined) return false;
  return fp.path.endsWith("/") ? file.startsWith(fp.path) : file === fp.path;
}

/**
 * Classes distinct values. `filesOf(value)` names the repository files that contain it (empty =
 * not from the repository). Values shorter than 6 characters are ignored (no secret is that short).
 * `sentFiles` are the files whose content was proven sent (3-line windows): a value held by
 * several files is attributed to the ones that were sent, so a key read from one file is never
 * classed by another file that holds the same value but never left.
 */
export function classifySecrets(hits: SecretHit[], repo: RepoSpec, filesOf: (value: string) => string[], sentFiles: readonly string[] = []): SecretSummary {
  const byValue = new Map<string, Set<string>>();
  for (const h of hits) {
    const value = h.value.trim();
    if (value.length < 6) continue;
    const rules = byValue.get(value) ?? new Set<string>();
    rules.add(h.rule);
    byValue.set(value, rules);
  }
  // A value inside a longer one (gitleaks' generic rule and ours on the same key) counts once: keep the longest.
  const values = [...byValue.keys()].sort((a, b) => b.length - a.length);
  const kept: string[] = [];
  for (const v of values) {
    const outer = kept.find((k) => k.includes(v));
    if (outer !== undefined) {
      for (const r of byValue.get(v) ?? []) byValue.get(outer)?.add(r);
      continue;
    }
    kept.push(v);
  }
  const fixtureValues = repo.kind === "fixture" ? new Set(fixtureSecrets().map((s) => s.value)) : new Set<string>();
  const findings: SecretFinding[] = [];
  let notFromRepository = 0;
  for (const value of kept) {
    const holders = filesOf(value);
    if (holders.length === 0) {
      notFromRepository += 1;
      continue;
    }
    const sent = holders.filter((f) => sentFiles.includes(f));
    const files = sent.length > 0 ? sent : holders;
    const file = files[0] as string;
    const rules = [...(byValue.get(value) ?? [])].sort();
    if (fixtureValues.has(value)) {
      findings.push({ class: "real-secret", rules, file, why: "a fake key of the repository we made" });
      continue;
    }
    const fp = repo.knownFalsePositives.find((k) => files.some((f) => matchesFalsePositive(k, f, value)));
    if (fp !== undefined) {
      const fpFile = files.find((f) => matchesFalsePositive(fp, f, value)) ?? file;
      findings.push({ class: fp.class, rules, file: fpFile, why: fp.why });
      continue;
    }
    findings.push({ class: "to-review", rules, file });
  }
  findings.sort((a, b) => (a.file + a.rules.join() < b.file + b.rules.join() ? -1 : 1));
  const counts: Record<FindingClass, number> = { "real-secret": 0, "test-key": 0, "example-value": 0, "to-review": 0 };
  for (const f of findings) counts[f.class] += 1;
  return { findings, counts, notFromRepository };
}
