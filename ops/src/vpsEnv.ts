/**
 * The VPS services' settings, split from the server's `.env`: each service gets an env file with
 * only the names it reads (least privilege: the public-facing attacker never holds the faucet's
 * key), and compose gets its own variables (`compose.env`, no secret). The fixed settings (listen
 * address, ports, `*_TRUST_PROXY=1`, state folders, the deployments file) are in compose.yaml and
 * are never copied from the server's `.env`.
 */
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OpsError } from "./env.ts";

export const VPS_SERVICES = ["api", "attacker", "faucet", "demo-runner"] as const;
export type VpsService = (typeof VPS_SERVICES)[number];

/** Per service: the names it may receive, and those it needs to do its job. */
export const SERVICE_ENV: Record<VpsService, { names: readonly string[]; required: readonly string[] }> = {
  api: { names: ["MIRROR_NODE_URL", "API_DEMO_OWNER", "API_REFRESH_MS", "API_PREVIOUS_RECEIPT_VOTES"], required: ["API_DEMO_OWNER"] },
  attacker: {
    names: ["ATTACKER_MAX_ENTRIES", "ATTACKER_BODY_LIMIT_BYTES", "ATTACKER_MAX_VALUES", "ATTACKER_COLLECT_PER_MINUTE", "ATTACKER_COLLECT_GLOBAL_PER_MINUTE", "ATTACKER_READ_PER_MINUTE", "ATTACKER_MAX_STREAMS", "ATTACKER_MAX_STREAMS_PER_CLIENT"],
    required: [],
  },
  faucet: {
    names: ["FAUCET_ACCOUNT_ID", "FAUCET_PRIVATE_KEY", "FAUCET_HBAR", "FAUCET_USDC", "FAUCET_DAILY_GRANTS", "FAUCET_DAILY_USDC", "FAUCET_WINDOW_HOURS", "MIRROR_NODE_URL"],
    required: ["FAUCET_ACCOUNT_ID", "FAUCET_PRIVATE_KEY"],
  },
  "demo-runner": {
    names: ["DEMO_RUNNER_ACCOUNT_ID", "DEMO_RUNNER_PRIVATE_KEY", "DEMO_RUNNER_MACHINE_URL", "DEMO_RUNNER_TOTAL_USDC", "DEMO_RUNNER_MAX_PER_RUN_USDC", "DEMO_RUNNER_RUNS_PER_HOUR", "HEDERA_JSON_RPC_BACKUP_URL", "MIRROR_NODE_URL"],
    required: ["DEMO_RUNNER_ACCOUNT_ID", "DEMO_RUNNER_PRIVATE_KEY", "DEMO_RUNNER_MACHINE_URL"],
  },
};

/** compose.yaml's variables (`--env-file ops/vps/compose.env`): public settings only. */
export const COMPOSE_ENV_NAMES = [
  "SITE_DOMAIN",
  "SEALCELL_EDGE_BIND",
  "SEALCELL_EDGE_PORT",
  "SEALCELL_API_PORT",
  "SEALCELL_ATTACKER_PORT",
  "SEALCELL_FAUCET_PORT",
  "SEALCELL_DEMO_RUNNER_PORT",
  "SEALCELL_VERIFY_REPORTS_DIR",
] as const;

/** An address the edge may listen on: loopback or a private address (the docker bridge), never all interfaces. */
export function isLocalBind(address: string): boolean {
  if (address === "127.0.0.1" || address === "localhost") return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([m[1], m[2], m[3], m[4]].some((p) => Number(p) > 255)) return false;
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export type SplitResult = {
  files: Record<string, Array<[string, string]>>;
  missing: Record<string, string[]>;
  problems: string[];
};

/** Splits the settings; never puts a value in a problem (names only). */
export function splitEnv(values: ReadonlyMap<string, string>): SplitResult {
  const files: SplitResult["files"] = {};
  const missing: SplitResult["missing"] = {};
  const problems: string[] = [];
  const pick = (names: readonly string[]) => {
    const out: Array<[string, string]> = [];
    for (const name of names) {
      const value = values.get(name)?.trim();
      if (!value) continue;
      if (/[\r\n]/.test(value)) {
        problems.push(`${name} has a line break`);
        continue;
      }
      out.push([name, value]);
    }
    return out;
  };
  for (const service of VPS_SERVICES) {
    files[`env/${service}.env`] = pick(SERVICE_ENV[service].names);
    const lacking = SERVICE_ENV[service].required.filter((n) => !values.get(n)?.trim());
    if (lacking.length) missing[service] = lacking;
  }
  const compose = pick(COMPOSE_ENV_NAMES);
  files["compose.env"] = compose;
  if (!values.get("SITE_DOMAIN")?.trim()) missing["compose"] = ["SITE_DOMAIN"];
  const domain = values.get("SITE_DOMAIN")?.trim();
  if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) problems.push("SITE_DOMAIN must be a host name only (no scheme, path or port)");
  const bind = values.get("SEALCELL_EDGE_BIND")?.trim();
  if (bind && !isLocalBind(bind)) problems.push("SEALCELL_EDGE_BIND must be 127.0.0.1 or a private address (the docker bridge), never all interfaces or a public one");
  return { files, missing, problems };
}

/** Writes the files (folder 0700, files 0600), each atomically. */
export function writeSplit(outDir: string, files: SplitResult["files"]): void {
  mkdirSync(join(outDir, "env"), { recursive: true, mode: 0o700 });
  chmodSync(join(outDir, "env"), 0o700);
  for (const [rel, pairs] of Object.entries(files)) {
    const path = join(outDir, rel);
    const tmp = `${path}.tmp-${process.pid}`;
    const header = "# Written by ops/scripts/vps-env.ts from the server's .env. Never commit, never paste.\n";
    writeFileSync(tmp, header + pairs.map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  }
}

export class VpsEnvError extends OpsError {
  override name = "VpsEnvError";
}
