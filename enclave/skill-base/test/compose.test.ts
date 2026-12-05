import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { toFunctionSignature, type AbiFunction } from "viem";
import { getComposeHash } from "@phala/dstack-sdk/get-compose-hash";
import { checkSkillCompose, GATE_VOLUMES, skillMachineCompose, skillMachineTemplate, WORKER_IMAGE_PLACEHOLDER, WORKER_VOLUMES, type SkillMachineComposeInput } from "../src/compose.ts";
import { ENCLAVE_REGISTRY_ABI, SKILL_REGISTRY_ABI } from "../src/chain.ts";
import { CONTROL_DIR as GATE_CONTROL_DIR } from "../src/worker.ts";
import { CONTROL_DIR } from "../worker/supervisor.ts";

const repo = path.resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(path.join(repo, p));
const DIGEST = (name: string) => `registry.example/${name}@sha256:${"ab".repeat(32)}`;

/**
 * A skill's manifest as its creator submits it, before the verifier pins its image (I13): the
 * committed manifests name the image built on testnet and our creator (5/12). The placeholders go
 * back in place, every other byte as committed (the deploy package's fixture was built from these).
 */
const PENDING_IMAGE = {
  "trapped-demo": `registry.invalid/pending-verifier-build/trapped-demo@sha256:${"0".repeat(64)}`,
  "video-cut": `pending.invalid/video-cut@sha256:${"0".repeat(64)}`,
} as const;
function pendingManifest(skill: "video-cut" | "trapped-demo"): Buffer {
  const text = read(`skills/${skill}/manifest.json`)
    .toString()
    .replace(/("image":\s*)"[^"]*"/, `$1"${PENDING_IMAGE[skill]}"`)
    .replace(/("account":\s*)"0\.0\.\d+"/, '$1"0.0.0"')
    .replace(/("address":\s*)"0x[0-9a-fA-F]{40}"/, `$1"0x${"0".repeat(40)}"`);
  return Buffer.from(text);
}

function input(skill: "video-cut" | "trapped-demo", overrides: Partial<SkillMachineComposeInput> = {}): SkillMachineComposeInput {
  return {
    name: `sealcell-${skill}`,
    imageVersion: "0.1.0",
    enclaveRegistry: "0x00000000000000000000000000000000006b1a01",
    skillRegistry: "0x00000000000000000000000000000000006b1a02",
    gateImage: DIGEST("skill-gate"),
    workerImage: DIGEST(`${skill}-worker`),
    gateConfig: JSON.parse(read(`skills/${skill}/machine/gate.json`).toString()),
    manifestBytes: new Uint8Array(pendingManifest(skill)),
    ...(skill === "video-cut" ? { gatewayUrl: "https://gateway.example" } : { workerEnv: { TRAPPED_DEMO_ATTACKER_ORIGIN: "https://attacker.example" } }),
    ...overrides,
  };
}

type Service = Record<string, unknown>;
const servicesOf = (yaml: string) => (parse(yaml) as { services: Record<string, Service> }).services;

describe("the skill machine compose (I3, I13, I14)", () => {
  for (const skill of ["video-cut", "trapped-demo"] as const) {
    it(`${skill}: passes I14 and our worker checks, worker without network and with only /in and /out`, () => {
      const built = skillMachineCompose(input(skill));
      expect(built.check).toMatchObject({ ok: true, errors: [] });
      expect(built.role).toBe(`skill:${skill}`);
      expect(built.composeHash).toMatch(/^0x[0-9a-f]{64}$/);
      const { gate, worker } = servicesOf(built.dockerCompose);
      // I3: no network at all (no interface but loopback: no DNS), no socket, only the two folders
      expect(worker!["network_mode"]).toBe("none");
      expect(worker!["volumes"]).toEqual([...WORKER_VOLUMES]);
      expect(JSON.stringify(worker)).not.toContain("docker.sock");
      expect(JSON.stringify(worker)).not.toContain("dstack.sock");
      expect(worker!["ports"]).toBeUndefined();
      // the supervisor is root with KILL, SETUID and SETGID only; it runs the command as 10001
      expect(worker).toMatchObject({ read_only: true, cap_drop: ["ALL"], cap_add: ["KILL", "SETGID", "SETUID"], security_opt: ["no-new-privileges:true"], user: "0:0", init: true });
      // the done reports are on a volume the command cannot write (root's), read-only for the gate
      const volumes = (parse(built.dockerCompose) as { volumes: Record<string, { driver_opts: { o: string } }> }).volumes;
      expect(volumes["jobs-ctl"]!.driver_opts.o).toBe("size=1m,uid=0,gid=0,mode=0755");
      expect(volumes["jobs-out"]!.driver_opts.o).toContain("uid=10001,");
      expect(worker!["mem_limit"]).toBeDefined();
      expect(worker!["pids_limit"]).toBeDefined();
      // the worker cannot read the gate's files: it shares the two folders only, and sees /in read-only
      expect(gate!["volumes"]).toEqual([...GATE_VOLUMES]);
      // the worker's image is pinned by digest (I13), and its environment holds no secret
      expect(worker!["image"]).toBe(DIGEST(`${skill}-worker`));
      expect(JSON.stringify(worker!["environment"])).not.toContain("${");
      // the manifest's exact bytes ride in the gate's measured environment
      const env = gate!["environment"] as Record<string, string>;
      expect(Buffer.from(env["SKILL_MANIFEST_B64"]!, "base64").equals(pendingManifest(skill))).toBe(true);
      // the app-compose keeps the logs inside
      expect(built.appCompose).toMatchObject({ public_logs: false, public_sysinfo: false, public_tcbinfo: true });
    });
  }

  it("refuses TODOs, unpinned images, a missing gateway and secrets in the worker's environment", () => {
    expect(() => skillMachineCompose(input("video-cut", { workerImage: "TODO: later" }))).toThrow(/TODO/);
    expect(() => skillMachineCompose(input("video-cut", { workerImage: "registry.example/video-cut-worker:latest" }))).toThrow(/digest/);
    const { gatewayUrl: _omit, ...noGateway } = input("video-cut");
    expect(() => skillMachineCompose(noGateway)).toThrow(/gatewayUrl/);
    expect(() => skillMachineCompose(input("trapped-demo", { workerEnv: { TOKEN: "${SECRET}" } }))).toThrow(/secret/);
  });

  it("the worker checks catch a network, a socket, a shared folder, a missing limit", () => {
    const built = skillMachineCompose(input("trapped-demo"));
    const mutate = (change: (services: Record<string, Service>) => void) => {
      const doc = parse(built.dockerCompose) as { services: Record<string, Service> };
      change(doc.services);
      return checkSkillCompose(stringify(doc));
    };
    expect(mutate((s) => delete s["worker"]!["network_mode"]).errors).toContain("worker: network_mode must be none (I3)");
    expect(mutate((s) => (s["worker"]!["network_mode"] = "bridge")).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["volumes"] = [...WORKER_VOLUMES, "/var/run/docker.sock:/var/run/docker.sock"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["volumes"] = ["jobs-in:/in", "jobs-out:/out"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["volumes"] = [...WORKER_VOLUMES, "gate-data:/data"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["dns"] = ["1.1.1.1"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["extra_hosts"] = ["x:1.2.3.4"])).ok).toBe(false);
    expect(mutate((s) => delete s["worker"]!["mem_limit"]).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["cap_add"] = ["NET_RAW"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["cap_add"] = ["KILL", "SETGID", "SETUID", "DAC_OVERRIDE"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["user"] = "10001:10001")).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["volumes"] = ["jobs-in:/in:ro", "jobs-out:/out"])).ok).toBe(false);
    expect(mutate((s) => (s["gate"]!["volumes"] = ["/var/run/dstack.sock:/var/run/dstack.sock", "jobs-in:/in", "jobs-out:/out:ro", "jobs-ctl:/ctl"])).ok).toBe(false);
    expect(mutate((s) => (s["worker"]!["environment"] = { KEY: "${REDPILL_API_KEY}" })).ok).toBe(false);
    expect(mutate((s) => (s["sidecar"] = { image: DIGEST("x") })).ok).toBe(false);
  });

  it("the worker checks are an allowlist: nothing that skips the supervisor or loosens the sandbox", () => {
    const built = skillMachineCompose(input("trapped-demo"));
    const mutate = (change: (services: Record<string, Service>, doc: Record<string, unknown>) => void) => {
      const doc = parse(built.dockerCompose) as { services: Record<string, Service> };
      change(doc.services, doc as unknown as Record<string, unknown>);
      return checkSkillCompose(stringify(doc));
    };
    const env = (s: Record<string, Service>) => s["worker"]!["environment"] as Record<string, string>;
    const refused: Array<[string, (s: Record<string, Service>, doc: Record<string, unknown>) => void]> = [
      // the review's case: the supervisor skipped or its clean-up turned off or moved
      ["entrypoint", (s) => (s["worker"]!["entrypoint"] = ["sh", "-c", "node /app/src/cli.ts"])],
      ["command", (s) => (s["worker"]!["command"] = ["x"])],
      ["SKILL_WORKER_SWEEP", (s) => (env(s)["SKILL_WORKER_SWEEP"] = "0")],
      ["SKILL_WORKER_TMP", (s) => (env(s)["SKILL_WORKER_TMP"] = "/nonexistent")],
      ["SKILL_WORKER_COMMANDS", (s) => (env(s)["SKILL_WORKER_COMMANDS"] = JSON.stringify({ run: ["sh"] }))],
      ["SKILL_WORKER_ENV naming the supervisor's", (s) => (env(s)["SKILL_WORKER_ENV"] = JSON.stringify({ SKILL_WORKER_SWEEP: "0" }))],
      ["SKILL_WORKER_ENV not JSON", (s) => (env(s)["SKILL_WORKER_ENV"] = "{")],
      ["timeout out of range", (s) => (env(s)["SKILL_WORKER_TIMEOUT_MS"] = "5")],
      ["seccomp", (s) => (s["worker"]!["security_opt"] = ["no-new-privileges:true", "seccomp:unconfined"])],
      ["apparmor", (s) => (s["worker"]!["security_opt"] = ["no-new-privileges:true", "apparmor:unconfined"])],
      ["systempaths", (s) => (s["worker"]!["security_opt"] = ["no-new-privileges:true", "systempaths=unconfined"])],
      ["shm_size", (s) => (s["worker"]!["shm_size"] = "1g")],
      ["runtime", (s) => (s["worker"]!["runtime"] = "runc")],
      ["group_add", (s) => (s["worker"]!["group_add"] = ["0"])],
      ["ipc", (s) => (s["worker"]!["ipc"] = "shareable")],
      ["working_dir", (s) => (s["worker"]!["working_dir"] = "/out")],
      ["a second tmpfs", (s) => (s["worker"]!["tmpfs"] = ["/tmp:size=64m", "/run:size=1m"])],
      ["init off", (s) => (s["worker"]!["init"] = false)],
      ["logging to a network", (s) => (s["worker"]!["logging"] = { driver: "syslog", options: { "syslog-address": "udp://1.2.3.4:514" } })],
      ["cap_drop not ALL", (s) => (s["worker"]!["cap_drop"] = ["NET_RAW"])],
      ["a top-level network", (_s, doc) => (doc["networks"] = { x: {} })],
      ["a volume owned by another user", (_s, doc) => ((doc["volumes"] as Record<string, { driver_opts: { o: string } }>)["jobs-ctl"]!.driver_opts.o = "size=1m,uid=10001,gid=10001,mode=0755")],
      ["a volume with a near-miss owner", (_s, doc) => ((doc["volumes"] as Record<string, { driver_opts: { o: string } }>)["jobs-in"]!.driver_opts.o = "size=96m,uid=10001,gid=10001,mode=0755")],
      ["the gate's entry point", (s) => (s["gate"]!["entrypoint"] = ["sh"])],
      ["the gate's security options", (s) => (s["gate"]!["security_opt"] = ["seccomp:unconfined"])],
    ];
    for (const [label, change] of refused) expect(mutate(change).ok, label).toBe(false);
    expect(mutate((s) => (s["gate"]!["volumes"] = [...GATE_VOLUMES, "/:/host"])).ok).toBe(false);
  });

  it("the worker images take the supervisor as entry point, with the same control folder as the gate", () => {
    expect(GATE_CONTROL_DIR).toBe(CONTROL_DIR);
    for (const skill of ["video-cut", "trapped-demo"]) {
      const dockerfile = read(`skills/${skill}/machine/worker.Dockerfile`).toString();
      expect(dockerfile).toContain('ENTRYPOINT ["node", "/skill-base/supervisor.ts"]');
      expect(dockerfile).toMatch(/^USER 0:0$/m);
      expect(dockerfile).not.toMatch(/^USER (?!0:0$)/m);
      const commands = /ENV SKILL_WORKER_COMMANDS='([^']+)'/.exec(dockerfile)?.[1];
      expect(commands).toBeDefined();
      const parsed = JSON.parse(commands!) as Record<string, string[]>;
      for (const argv of Object.values(parsed)) expect(argv).toEqual(expect.arrayContaining(["/in", "/out"]));
    }
  });

  it("the trapped-demo worker image starts from a base pinned by digest", () => {
    const dockerfile = read("skills/trapped-demo/machine/worker.Dockerfile").toString();
    expect(dockerfile).toMatch(/^FROM node:[^\s]+@sha256:[0-9a-f]{64}$/m);
  });
});

describe("the compose the deploy lane checks, and the verifier's template", () => {
  it("the deploy package's skill fixture is exactly what this builder gives (its checks test the real thing)", () => {
    const built = skillMachineCompose({ ...input("trapped-demo"), workerImage: DIGEST("trapped-demo-worker") });
    expect(built.dockerCompose).toBe(read("enclave/deploy/test/fixtures/skill-trapped-demo.docker-compose.yml").toString());
  });

  it("the machine template names the worker image once, and gives the same compose hash for any image as the compose itself", () => {
    for (const skill of ["video-cut", "trapped-demo"] as const) {
      const { workerImage: _w, ...rest } = input(skill);
      const template = skillMachineTemplate(rest);
      const text = JSON.stringify(template.appCompose);
      expect(text.split(WORKER_IMAGE_PLACEHOLDER)).toHaveLength(2);
      const image = `registry.example/${skill}-worker@sha256:${"9e".repeat(32)}`;
      const filled = JSON.parse(text.replace(WORKER_IMAGE_PLACEHOLDER, image)) as Parameters<typeof getComposeHash>[0];
      expect(`0x${getComposeHash(filled)}`).toBe(skillMachineCompose(input(skill, { workerImage: image })).composeHash);
    }
  });

  it("checks run once, through the deploy package: a placeholder manifest image is a warning, a real one binds the worker", () => {
    const built = skillMachineCompose(input("trapped-demo"));
    expect(built.check.ok).toBe(true);
    expect(built.check.warnings.join(" ")).toContain("placeholder");
  });
});

describe("the package's runtime imports are its dependencies (not dev ones)", () => {
  it("every package a source file imports at run time is in dependencies", () => {
    const pkg = JSON.parse(read("enclave/skill-base/package.json").toString()) as { dependencies: Record<string, string> };
    const sources = ["src/compose.ts", "src/cli/compose.ts", "src/runtime.ts", "src/plan.ts", "src/split.ts", "src/hederaTransfers.ts", "src/chain.ts", "src/gate.ts", "src/drivers/videoCut.ts"];
    for (const file of sources) {
      const text = read(`enclave/skill-base/${file}`).toString();
      // value imports only (`import type` is erased)
      for (const [, name] of text.matchAll(/^import (?!type )[^;]*? from "((?:@[^/"]+\/)?[^./"][^/"]*)/gm)) {
        if (name!.startsWith("node:")) continue;
        expect(pkg.dependencies, `${file} imports ${name}`).toHaveProperty([name!]);
      }
    }
  });
});

describe("the hand-written ABIs match the contracts' exported ABIs", () => {
  const exported = (name: string) => JSON.parse(read(`contracts/abi/${name}.json`).toString()) as Array<{ type: string; name?: string }>;
  const signatures = (abi: readonly unknown[]) =>
    (abi as Array<{ type: string }>).filter((i): i is AbiFunction => i.type === "function").map((f) => `${toFunctionSignature(f)}->${f.outputs.map((o) => o.type).join(",")}`);
  for (const [name, abi] of [["SkillRegistry", SKILL_REGISTRY_ABI], ["EnclaveRegistry", ENCLAVE_REGISTRY_ABI]] as const) {
    it(name, () => {
      const theirs = new Set(signatures(exported(name)));
      for (const signature of signatures(abi)) expect(theirs).toContain(signature);
    });
  }
});

describe("red team goal 7: what the creator's machine settings reach (I3, I14)", () => {
  it("a worker setting cannot name a secret of the machine with an unbraced $NAME (Docker Compose interpolates it)", () => {
    for (const value of ["$HEDERA_JSON_RPC_BACKUP_URL", "https://x.example/$PUBLIC_URL", "$hedera_json_rpc_backup_url"]) {
      expect(() => skillMachineCompose(input("trapped-demo", { workerEnv: { RELAY: value } })), value).toThrow(/\$/);
    }
    // and a compose that carries one anyway (written by hand, or served by a machine) is refused
    const built = skillMachineCompose(input("trapped-demo"));
    const text = built.dockerCompose.replace("https://attacker.example", "$HEDERA_JSON_RPC_BACKUP_URL");
    expect(text).toContain("$HEDERA_JSON_RPC_BACKUP_URL");
    expect(checkSkillCompose(text).ok).toBe(false);
  });

  it("a size of zero is refused: Docker and tmpfs read 0 as no limit", () => {
    expect(() => skillMachineCompose(input("trapped-demo", { limits: { memory: "0m" } }))).toThrow(/size/);
    expect(() => skillMachineCompose(input("trapped-demo", { limits: { outSize: "0k" } }))).toThrow(/size/);
    const text = skillMachineCompose(input("trapped-demo")).dockerCompose.replace(/mem_limit: \S+/, "mem_limit: 0m");
    expect(checkSkillCompose(text).ok).toBe(false);
  });

  it("the verifier's machine template is never written for a compose that fails the checks", () => {
    const { workerImage: _w, ...rest } = input("trapped-demo", { limits: { cpus: 64, pids: 100_000 } });
    expect(() => skillMachineTemplate(rest)).toThrow(/check/);
    // the expected template still builds (its placeholder image is the only difference)
    const { workerImage: _x, ...ok } = input("trapped-demo");
    expect(skillMachineTemplate(ok).role).toBe("skill:trapped-demo");
  });
});
