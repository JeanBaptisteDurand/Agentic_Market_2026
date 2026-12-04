/**
 * Red team, goal 7 (I14): a compose the checks accept but Docker Compose runs differently.
 *
 * Docker Compose interpolates `$NAME` as well as `${NAME}` in every value, from the machine's
 * encrypted environment (dstack's `allowed_envs`), and an `environment` entry with no value (`KEY:`
 * or `- KEY` in a list) takes its value from that environment too. The checks only looked for
 * `${`, so a measured setting could carry an operator's secret (or a value the operator picks
 * after the compose hash is fixed: dstack 0.6.6 passes any encrypted variable, listed in
 * `allowed_envs` or not). Only one form is allowed now: a whole `${NAME}` value in an
 * `environment` mapping (a secret, by design).
 */
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { checkAppCompose, checkDockerCompose, gatewayCompose } from "../src/index.ts";

const IMAGE = `registry.example/gateway@sha256:${"ab".repeat(32)}`;

function compose(environment: unknown, extra: Record<string, unknown> = {}): string {
  return stringify({ services: { gateway: { image: IMAGE, security_opt: ["no-new-privileges:true"], environment, ...extra } } });
}

function app(dockerCompose: string, allowedEnvs: string[]): Record<string, unknown> {
  return { runner: "docker-compose", public_logs: false, public_sysinfo: false, public_tcbinfo: true, allowed_envs: allowedEnvs, docker_compose_file: dockerCompose };
}

const GATEWAY = { name: "g", imageVersion: "1.0.0", enclaveRegistry: "0x00000000000000000000000000000000006b1a01", image: IMAGE, redpillAcceptedComposeHashes: ["ab".repeat(32)] };

describe("I14 under Docker Compose's interpolation (red team goal 7)", () => {
  it("refuses an unbraced $NAME anywhere in a value: Docker replaces it with the encrypted variable", () => {
    for (const value of ["m-$MACHINE_OPERATOR", "$HEDERA_JSON_RPC_BACKUP_URL", "$hedera_json_rpc_backup_url", "a${PUBLIC_URL}", "$${PUBLIC_URL}", "${PUBLIC_URL:-x}"]) {
      const check = checkDockerCompose(compose({ MODEL: value }));
      expect(check.ok, value).toBe(false);
      expect(check.errors.join("\n")).toMatch(/\$/);
    }
    // the builder never writes one into a measured setting either
    expect(gatewayCompose({ ...GATEWAY, extraEnv: { MODEL: "m-$MACHINE_OPERATOR" } }).check.ok).toBe(false);
  });

  it("refuses $ outside an environment value (image, ports, volumes, keys)", () => {
    expect(checkDockerCompose(stringify({ services: { gateway: { image: `registry.example/gate$TAG@sha256:${"ab".repeat(32)}`, security_opt: ["no-new-privileges:true"] } } })).ok).toBe(false);
    expect(checkDockerCompose(compose({ A: "1" }, { tmpfs: ["/tmp:size=$SIZE"] })).ok).toBe(false);
    expect(checkDockerCompose(compose({ $A: "1" })).ok).toBe(false);
  });

  it("refuses an environment entry that takes its value from the machine's environment (no value, or the list form)", () => {
    expect(checkDockerCompose(compose({ REDPILL_API_KEY: null })).ok).toBe(false);
    expect(checkDockerCompose(compose(["REDPILL_API_KEY"])).ok).toBe(false);
    expect(checkDockerCompose(compose(["X=${REDPILL_API_KEY}"])).ok).toBe(false);
  });

  it("keeps the one form our builders write: a whole ${NAME} value of an environment mapping", () => {
    expect(checkDockerCompose(compose({ REDPILL_API_KEY: "${REDPILL_API_KEY}", PORT: "8080" })).ok).toBe(true);
    expect(checkAppCompose(app(compose({ REDPILL_API_KEY: "${REDPILL_API_KEY}" }), ["REDPILL_API_KEY"])).ok).toBe(true);
    expect(gatewayCompose(GATEWAY).check).toMatchObject({ ok: true, errors: [] });
  });

  it("refuses a key written twice by its text: Docker reads 1 and \"1\" as one key, the JS object kept only the last service", () => {
    const service = (extra: string) => `    image: ${IMAGE}\n    security_opt: ["no-new-privileges:true"]\n${extra}`;
    const hidden = `services:\n  1:\n${service("    privileged: true\n")}  "1":\n${service("")}`;
    const check = checkDockerCompose(hidden);
    expect(check.ok).toBe(false);
    expect(check.errors.join("\n")).toMatch(/twice/);
  });
});
