/**
 * The VPS services' settings, split from the server's `.env`: each service gets an env file with
 * only the names it reads (least privilege: the public-facing attacker never holds the faucet's
 * key), and compose gets its own variables (`compose.env`, no secret). The fixed settings (listen
 * address, ports, `*_TRUST_PROXY=1`, state folders, the deployments file) are in compose.yaml and
 * are never copied from the server's `.env`.
 */
import { spawnSync } from "node:child_process";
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

/**
 * An address the edge may listen on: loopback, or the gateway of a docker bridge network on this
 * host (where a front Caddy in a container reaches the host). Never all interfaces, a public
 * address, or any other private address: on a VPS whose private network (VPC, LAN) is shared, a
 * neighbour could reach the edge directly and choose its own X-Forwarded-For.
 */
export function isLocalBind(address: string, dockerGateways: readonly string[] = []): boolean {
  return address === "127.0.0.1" || (/^\d{1,3}(\.\d{1,3}){3}$/.test(address) && dockerGateways.includes(address));
}

/** The gateways of this host's docker bridge networks (`docker network inspect`); empty when docker cannot be asked. */
export function dockerBridgeGateways(): string[] {
  const ids = spawnSync("docker", ["network", "ls", "-q", "--filter", "driver=bridge"], { encoding: "utf8" });
  const list = ids.status === 0 ? ids.stdout.split(/\s+/).filter(Boolean) : [];
  if (!list.length) return [];
  const r = spawnSync("docker", ["network", "inspect", "-f", "{{range .IPAM.Config}}{{.Gateway}} {{end}}", ...list], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.split(/\s+/).filter((g) => /^\d{1,3}(\.\d{1,3}){3}$/.test(g)) : [];
}

export type SplitResult = {
  files: Record<string, Array<[string, string]>>;
  missing: Record<string, string[]>;
  problems: string[];
};

/** Splits the settings; never puts a value in a problem (names only). */
export function splitEnv(values: ReadonlyMap<string, string>, dockerGateways: readonly string[] = []): SplitResult {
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
  if (bind && !isLocalBind(bind, dockerGateways)) problems.push("SEALCELL_EDGE_BIND must be 127.0.0.1 or the gateway of a docker bridge network on this host (docker network inspect bridge), never all interfaces, a public address or another private one");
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
