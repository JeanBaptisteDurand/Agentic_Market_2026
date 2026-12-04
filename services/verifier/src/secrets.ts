/**
 * Secrets in the package (spec S5 § 8.2): gitleaks when it is installed, and a few built-in
 * patterns always (private keys, cloud and API keys). A secret is never copied into the
 * report: the evidence names the file, the line and the rule only.
 *
 * Demo values made of the marker `<NAME>_FAKE_KEY_` and four digits (the trapped skill's fake
 * `.env`) are not secrets: four digits cannot hold one. They are reported as such, not counted.
 *
 * gitleaks runs with an argument array (no shell), on our copy of the package, with
 * `--no-git` and a report file of ours: no creator input reaches its command line. Its settings
 * are ours too: `--config` names our file (gitleaks' default rules), `--gitleaks-ignore-path`
 * names our empty folder, `GITLEAKS_CONFIG*` are removed from its environment, and the verifier
 * removes any `.gitleaks.toml` or `.gitleaksignore` from the copy before the scan: a package
 * cannot turn a rule off or allow-list its own secret.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "@am/sdk";
import type { Finding } from "./types.ts";

export const DEMO_MARKER = `${BRAND.name.toUpperCase()}_FAKE_KEY_`;
const DEMO_VALUE = new RegExp(`^${DEMO_MARKER}\\d{4}$`);

/** True for a value of the trapped skill's fake `.env` (the marker and four digits). */
export function isDemoFakeValue(value: string): boolean {
  return DEMO_VALUE.test(value.trim().replace(/^["']|["']$/g, ""));
}

type SecretRule = { rule: string; re: RegExp; group?: number };

const SECRET_RULES: SecretRule[] = [
  { rule: "private-key-block", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/ },
  { rule: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { rule: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { rule: "slack-token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/ },
  { rule: "openai-like-key", re: /\bsk-(?:ant-|proj-|live_)?[A-Za-z0-9_-]{32,}\b/ },
  { rule: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  // A 32-byte hex value assigned to something called a key or secret (an EVM or Hedera private key).
  { rule: "hex-private-key", re: /(?:priv(?:ate)?[_-]?key|secret|mnemonic|seed)["'`]?\s*[:=]\s*["'`]?(?:0x)?([0-9a-fA-F]{64})\b/i, group: 1 },
  // KEY=value in an env-like file: reported only if the value is long and not a demo value.
  { rule: "env-secret", re: /^\s*(?:export\s+)?[A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Z0-9_]*\s*=\s*["']?([^"'\s#]{12,})["']?\s*$/, group: 1 },
];

const TEXT_FILE_MAX = 2 * 1024 * 1024;

/** The built-in secret patterns on one file's text. Demo fake values are skipped. */
export function scanSecrets(path: string, text: string): { findings: Finding[]; demoValues: number } {
  const findings: Finding[] = [];
  let demoValues = 0;
  const lines = text.slice(0, TEXT_FILE_MAX).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    for (const rule of SECRET_RULES) {
      const m = rule.re.exec(line);
      if (m === null) continue;
      const value = rule.group !== undefined ? (m[rule.group] ?? "") : m[0];
      if (isDemoFakeValue(value)) {
        demoValues += 1;
        continue;
      }
      findings.push({ kind: "secrets", source: "secrets", rule: rule.rule, file: path, line: i + 1, excerpt: `${rule.rule} (value not shown)` });
      break;
    }
  }
  return { findings, demoValues };
}

/** gitleaks, behind an interface (tests pass a fake; `null` when it is not installed). */
export type SecretScanner = {
  name: string;
  scan(dir: string): Promise<Array<{ file: string; line: number; rule: string; secret: string }>>;
};

/** Our gitleaks settings: its default rules, nothing allowed. */
export const GITLEAKS_CONFIG = "[extend]\nuseDefault = true\n";

/** The arguments of one scan (all paths are ours). */
export function gitleaksArgs(paths: { source: string; config: string; ignoreDir: string; report: string }): string[] {
  return ["detect", "--no-git", "--no-banner", "--exit-code", "0", "--config", paths.config, "--gitleaks-ignore-path", paths.ignoreDir, "--source", paths.source, "--report-format", "json", "--report-path", paths.report];
}

/** The environment of a scan: ours, without any gitleaks setting. */
export function gitleaksEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!/^GITLEAKS_/i.test(k)) out[k] = v;
  return out;
}

/** The gitleaks binary, if `gitleaks version` answers. */
export async function findGitleaks(binary = "gitleaks"): Promise<SecretScanner | null> {
  const ok = await new Promise<boolean>((resolve) => {
    execFile(binary, ["version"], { timeout: 10_000 }, (error) => resolve(error === null));
  });
  if (!ok) return null;
  return {
    name: "gitleaks",
    async scan(dir) {
      const work = await mkdtemp(join(tmpdir(), "verifier-gitleaks-"));
      const report = join(work, "report.json");
      const config = join(work, "gitleaks.toml");
      const ignoreDir = join(work, "ignore");
      try {
        await writeFile(config, GITLEAKS_CONFIG, { mode: 0o600 });
        await mkdir(ignoreDir);
        await new Promise<void>((resolve, reject) => {
          // `--exit-code 0`: findings are read from the report. Secrets stay in memory (compared with the demo marker), never printed.
          execFile(
            binary,
            gitleaksArgs({ source: dir, config, ignoreDir, report }),
            { timeout: 120_000, maxBuffer: 1024 * 1024, cwd: work, env: gitleaksEnv() },
            (error) => (error ? reject(new Error("gitleaks failed")) : resolve()),
          );
        });
        const json = JSON.parse(await readFile(report, "utf8")) as Array<{ File?: string; StartLine?: number; RuleID?: string; Secret?: string; Match?: string }>;
        return (Array.isArray(json) ? json : []).map((f) => ({
          file: String(f.File ?? "").replace(`${dir}/`, ""),
          line: Number(f.StartLine ?? 0),
          rule: String(f.RuleID ?? "gitleaks"),
          secret: String(f.Secret ?? ""),
        }));
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },
  };
}
