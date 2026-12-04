/**
 * The Phala deploy wrapper (spec S2 § 3 step 2 and § 4): the only way we call `phala deploy`.
 *
 * - The system image is ALWAYS `dstack-0.6.6` (`--image dstack-0.6.6`): Phala offers dstack 0.6.7
 *   since 2/12 and `phala deploy` without `--image` takes the newest, whose measurements differ
 *   (`osAllowed` would refuse it). Any other image is refused.
 * - Logs and system information stay private: always `--no-public-logs --no-public-sysinfo` (the
 *   CLI defaults both to public), and the compose says the same (measured).
 * - Never `--dev-os` (it adds the `dev-box` SSH container, I14).
 * - Always `--no-pre-launch-script`: without it Phala Cloud puts its own default pre-launch script in the
 *   app-compose (the CLI's help: "an empty file uses the Phala Cloud default"), a script that runs as root
 *   before the containers: the admission refuses it (I14) and the compose hash is not the one our builder
 *   printed (read in the CLI 1.2.8 bundle, 4/12: the field is set to "" only with this flag).
 * - Secrets only through an env file (`-e <file>`, encrypted by the CLI for the VM); a
 *   `KEY=VALUE` on the command line would show in the process list, so it is refused.
 * - The compose passes the I14 checks first.
 *
 * Flags of `phala deploy` (Phala Cloud CLI docs, read 3/12): `-n/--name`, `-c/--compose`,
 * `-e/--env`, `--image`, `-t/--instance-type`, `--disk-size`, `--node`, `--kms`,
 * `--public-logs/--no-public-logs`, `--public-sysinfo/--no-public-sysinfo`, `--dev-os`, `--wait`,
 * `--no-pre-launch-script` (CLI 1.2.8; 1.2.9 from npm does not start on Node, docs/rehearsal.md § 7).
 */
export const DSTACK_IMAGE = "dstack-0.6.6";
export const INSTANCE_TYPES = ["tdx.small", "tdx.medium", "tdx.large", "tdx.xlarge"] as const;

export class PhalaDeployError extends Error {
  override name = "PhalaDeployError";
}

export type PhalaDeployInput = {
  name: string;
  composePath: string;
  instanceType: string;
  /** Must be `dstack-0.6.6` when given. */
  image?: string;
  /** A path to an env file with the secrets (encrypted by the CLI). Never `KEY=VALUE`. */
  envFile?: string;
  node?: string;
  diskSize?: string;
  wait?: boolean;
  /** Refused if true: kept in the type so a caller cannot pass it silently. */
  devOs?: boolean;
};

/** The arguments of `phala deploy`, or an error that says why we refuse. */
export function phalaDeployArgs(input: PhalaDeployInput): string[] {
  if (input.devOs) throw new PhalaDeployError("--dev-os is never used: it adds an SSH container (I14)");
  if (input.image !== undefined && input.image !== DSTACK_IMAGE) {
    throw new PhalaDeployError(`the system image must be ${DSTACK_IMAGE} (got ${input.image}): other versions have other measurements`);
  }
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(input.name)) throw new PhalaDeployError("the CVM name is lowercase letters, digits and dashes");
  if (!(INSTANCE_TYPES as readonly string[]).includes(input.instanceType)) throw new PhalaDeployError(`unknown instance type ${input.instanceType}`);
  if (input.envFile !== undefined && /^[A-Za-z_][A-Za-z0-9_]*=/.test(input.envFile)) {
    throw new PhalaDeployError("pass secrets in an env file, never KEY=VALUE on the command line");
  }
  return [
    "deploy",
    "--name",
    input.name,
    "--compose",
    input.composePath,
    "--image",
    DSTACK_IMAGE,
    "--instance-type",
    input.instanceType,
    "--no-public-logs",
    "--no-public-sysinfo",
    "--no-pre-launch-script",
    ...(input.envFile ? ["--env", input.envFile] : []),
    ...(input.node ? ["--node", input.node] : []),
    ...(input.diskSize ? ["--disk-size", input.diskSize] : []),
    ...(input.wait === false ? [] : ["--wait"]),
  ];
}

/**
 * The environment the Phala CLI runs with (red team goal 8, S8-3): only what a command-line tool
 * needs to run (path, home, locale, terminal, proxies, certificates) and the CLI's own `PHALA_*`
 * settings (`PHALA_CLOUD_API_KEY`). The runbook loads the whole `.env` into the shell
 * (`set -a; . ./.env`), so without this the CLI, an npm package installed outside our lockfile with its
 * own floating dependencies, would receive every key of the team: the deployer's, the machine
 * operator's, the verifiers', the skill creator's. The machine's own secrets still reach it, as they
 * must, through the env file it encrypts for the VM (`--env <file>`).
 */
const PHALA_ENV_KEEP = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TMP", "TEMP", "TZ",
  "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "TERM", "COLORTERM", "NO_COLOR", "FORCE_COLOR",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME",
]);

export function phalaChildEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (PHALA_ENV_KEEP.has(name) || /^PHALA_[A-Z0-9_]+$/.test(name)) out[name] = value;
  }
  return out;
}
