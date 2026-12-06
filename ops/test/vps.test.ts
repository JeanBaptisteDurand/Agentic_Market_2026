import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { vpsEnvCli } from "../src/cli/vpsEnv.ts";
import { SERVICE_ENV, isLocalBind } from "../src/vpsEnv.ts";
import { REPO_ROOT, capture, keyForms } from "./helpers.ts";

const VPS = join(REPO_ROOT, "ops/vps");
const compose = parse(readFileSync(join(VPS, "compose.yaml"), "utf8"), { merge: true }) as { services: Record<string, Record<string, any>> };
const caddy = readFileSync(join(VPS, "Caddyfile.sealcell"), "utf8");
const NODE_SERVICES = ["api", "attacker", "faucet", "demo-runner"];

function dockerCompose(): boolean {
  return spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;
}

describe("ops/vps/compose.yaml", () => {
  it("has the five services: the four of ours and the edge", () => {
    expect(Object.keys(compose.services).sort()).toEqual(["api", "attacker", "demo-runner", "edge", "faucet"]);
  });

  it("binds every published port to 127.0.0.1 (the edge: its bind setting, 127.0.0.1 by default)", () => {
    for (const [name, s] of Object.entries(compose.services)) {
      for (const port of s.ports as string[]) {
        if (name === "edge") expect(port.startsWith("${SEALCELL_EDGE_BIND:-127.0.0.1}:")).toBe(true);
        else expect(port.startsWith("127.0.0.1:")).toBe(true);
      }
    }
  });

  it("never mounts the Docker socket, never privileged, never the host's network, PID or IPC", () => {
    for (const s of Object.values(compose.services)) {
      for (const v of (s.volumes ?? []) as string[]) expect(v).not.toMatch(/docker\.sock|^\/var\/run|^\/:/);
      for (const key of ["privileged", "network_mode", "pid", "ipc", "cap_add", "devices", "userns_mode"]) expect(s[key]).toBeUndefined();
      expect(s.cap_drop).toEqual(["ALL"]);
      expect(s.security_opt).toEqual(["no-new-privileges:true"]);
      expect(s.read_only).toBe(true);
      expect(s.restart).toBe("unless-stopped");
      expect(s.mem_limit).toBeTruthy();
      expect(s.pids_limit).toBeGreaterThan(0);
      expect(s.user).toBe("1000:1000");
    }
  });

  it("gives each service its own env file, sets *_TRUST_PROXY=1 behind the edge, and holds no secret", () => {
    for (const name of NODE_SERVICES) {
      const s = compose.services[name]!;
      expect(s.env_file).toEqual([{ path: `\${SEALCELL_ENV_DIR:-./env}/${name}.env`, required: true }]);
      for (const [k, v] of Object.entries(s.environment as Record<string, string>)) {
        expect(k).not.toMatch(/KEY|SECRET|TOKEN|PASSWORD/);
        expect(String(v)).not.toMatch(/[0-9a-fA-F]{40,}/);
      }
    }
    expect(compose.services.attacker!.environment.ATTACKER_TRUST_PROXY).toBe("1");
    expect(compose.services.faucet!.environment.FAUCET_TRUST_PROXY).toBe("1");
    expect(compose.services["demo-runner"]!.environment.DEMO_RUNNER_TRUST_PROXY).toBe("1");
    // the api reads no client address (no rate limit by client): nothing to trust there
    expect(compose.services.api!.environment.API_HOST).toBe("0.0.0.0");
    // it reads the faucet's grants read-only, and our accounts file mounted read-only
    expect(compose.services.api!.volumes).toContain("faucet-state:/srv/faucet-state:ro");
    expect(compose.services.api!.volumes).toContain("../../services/api/config:/srv/accounts:ro");
  });

  it("docker compose config accepts it (skipped without Docker)", (ctx) => {
    if (!dockerCompose()) return ctx.skip();
    const dir = mkdtempSync(join(tmpdir(), "ops-compose-"));
    for (const name of NODE_SERVICES) writeFileSync(join(dir, `${name}.env`), "");
    writeFileSync(join(dir, "compose.env"), `SITE_DOMAIN=site.example\nSEALCELL_ENV_DIR=${dir}\n`);
    const out = execFileSync("docker", ["compose", "--env-file", join(dir, "compose.env"), "-f", join(VPS, "compose.yaml"), "config", "--format", "json"], { encoding: "utf8" });
    const config = JSON.parse(out) as { services: Record<string, { ports?: Array<{ host_ip?: string }>; environment?: Record<string, string> }> };
    for (const s of Object.values(config.services)) for (const p of s.ports ?? []) expect(p.host_ip).toBe("127.0.0.1");
    expect(config.services["demo-runner"]!.environment!.DEMO_RUNNER_ATTACKER_ORIGIN).toBe("https://site.example");
    // without the domain, compose refuses to start
    writeFileSync(join(dir, "compose.env"), `SEALCELL_ENV_DIR=${dir}\n`);
    const refused = spawnSync("docker", ["compose", "--env-file", join(dir, "compose.env"), "-f", join(VPS, "compose.yaml"), "config"], { encoding: "utf8" });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("set SITE_DOMAIN");
  });
});

describe("ops/vps/Caddyfile.sealcell", () => {
  it("has the routes the services documented", () => {
    for (const route of ["handle /api/demo-credit {", "handle /api/*", "handle_path /attacker/*", "handle /collect/*", "handle_path /demo-runner/*", "handle /faucet {", "handle_path /faucet/*", "handle_path /verify-reports/*", "handle /.well-known/*", "try_files {path} /index.html"]) {
      expect(caddy).toContain(route);
    }
    expect(caddy).toContain("@ucp path /.well-known/ucp\n\t\theader @ucp Content-Type application/json");
    expect(caddy).toContain('header @skillmd Content-Type "text/markdown; charset=utf-8"');
    // the faucet listens on its own default port (8790), not the indexer's
    expect(caddy).toContain("reverse_proxy faucet:8790");
    // the CLI's default demo-credit URL (<apiBaseUrl>/api/demo-credit) reaches the faucet's POST /, not the indexer
    expect(caddy).toMatch(/handle \/api\/demo-credit \{\s*rewrite \* \/\s*reverse_proxy faucet:8790 \{/);
    expect(caddy.indexOf("handle /api/demo-credit {")).toBeLessThan(caddy.indexOf("handle /api/* {"));
    expect(compose.services.faucet!.environment.FAUCET_PORT).toBe("8790");
  });

  it("every proxy writes exactly one X-Forwarded-For (the client) and adds no other trusted header", () => {
    const proxies = caddy.match(/reverse_proxy [a-z-]+:\d+ \{[^}]*\}/g) ?? [];
    // 8 since 6/12: /collect itself goes to the attacker too (the "as today" install without a run id)
    expect(proxies.length).toBe(8);
    expect(caddy.match(/reverse_proxy /g)?.length).toBe(proxies.length);
    for (const p of proxies) expect(p).toContain("import to_service");
    const headerUps = caddy.match(/header_up .*/g) ?? [];
    expect(headerUps).toEqual(["header_up X-Forwarded-For {client_ip}", "header_up -X-Real-IP", "header_up -Forwarded"]);
    expect(caddy).toContain("trusted_proxies static private_ranges");
    expect(caddy).toContain("trusted_proxies_strict");
    expect(caddy).toContain("admin off");
  });

  it("is valid for the pinned Caddy (skipped unless Docker has that image locally: tests never pull)", (ctx) => {
    const image = compose.services.edge!.image as string;
    if (spawnSync("docker", ["image", "inspect", image], { stdio: "ignore" }).status !== 0) return ctx.skip();
    const r = spawnSync("docker", ["run", "--rm", "--network", "none", "-v", `${join(VPS, "Caddyfile.sealcell")}:/etc/caddy/Caddyfile:ro`, image, "caddy", "validate", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"], { encoding: "utf8" });
    expect(r.status).toBe(0);
  });
});

describe("vps-env", () => {
  const FAUCET_KEY = `0x${"1e".repeat(32)}`;
  const DEMO_KEY = `0x${"0f".repeat(32)}`;
  const BACKUP = "https://testnet.relay.example/v1/FAKEAPIKEYFAKEAPIKEY0123";
  // this host's docker bridge gateways, faked: tests never ask docker
  const DOCKER = { dockerGateways: () => ["172.17.0.1"] };
  const serverEnv = [
    "# the server's .env (fake values)",
    "SITE_DOMAIN=site.example",
    "SEALCELL_EDGE_BIND=172.17.0.1",
    "API_DEMO_OWNER=0.0.7008",
    `FAUCET_ACCOUNT_ID=0.0.7006`,
    `FAUCET_PRIVATE_KEY=${FAUCET_KEY}`,
    `DEMO_RUNNER_ACCOUNT_ID=0.0.7007`,
    `DEMO_RUNNER_PRIVATE_KEY="${DEMO_KEY}"`,
    "DEMO_RUNNER_MACHINE_URL=https://machine.example",
    `HEDERA_JSON_RPC_BACKUP_URL=${BACKUP}`,
    `PLATFORM_PRIVATE_KEY=0x${"5e".repeat(32)}`,
    "FAUCET_TRUST_PROXY=0",
    "FAUCET_HOST=0.0.0.0",
  ].join("\n");

  function setup(text = serverEnv) {
    const dir = mkdtempSync(join(tmpdir(), "ops-vps-"));
    writeFileSync(join(dir, "server.env"), text);
    return dir;
  }

  it("gives each service only its own settings, 0600, and prints names only", async () => {
    const dir = setup();
    const io = capture();
    expect(await vpsEnvCli(["--dotenv", join(dir, "server.env"), "--out", dir], io, DOCKER)).toBe(0);
    const read = (f: string) => readFileSync(join(dir, f), "utf8");
    expect(read("env/faucet.env")).toContain(`FAUCET_PRIVATE_KEY=${FAUCET_KEY}`);
    expect(read("env/demo-runner.env")).toContain(`DEMO_RUNNER_PRIVATE_KEY=${DEMO_KEY}`);
    expect(read("env/demo-runner.env")).toContain(`HEDERA_JSON_RPC_BACKUP_URL=${BACKUP}`);
    // least privilege: no other service's key, never the platform key, never the fixed settings
    expect(read("env/attacker.env")).not.toMatch(/KEY|URL/);
    expect(read("env/api.env")).not.toMatch(/PRIVATE_KEY|BACKUP/);
    expect(read("env/faucet.env")).not.toContain("DEMO_RUNNER");
    for (const f of ["env/api.env", "env/attacker.env", "env/faucet.env", "env/demo-runner.env", "compose.env"]) {
      expect(read(f)).not.toContain("PLATFORM_PRIVATE_KEY");
      expect(read(f)).not.toMatch(/TRUST_PROXY|_HOST=/);
      expect(statSync(join(dir, f)).mode & 0o777).toBe(0o600);
    }
    expect(statSync(join(dir, "env")).mode & 0o777).toBe(0o700);
    expect(read("compose.env")).toBe("# Written by ops/scripts/vps-env.ts from the server's .env. Never commit, never paste.\nSITE_DOMAIN=site.example\nSEALCELL_EDGE_BIND=172.17.0.1\n");
    const text = io.text();
    expect(text).toContain("env/faucet.env: FAUCET_ACCOUNT_ID, FAUCET_PRIVATE_KEY");
    for (const key of [FAUCET_KEY, DEMO_KEY, `0x${"5e".repeat(32)}`]) for (const form of keyForms(key)) expect(text).not.toContain(form);
    expect(text).not.toContain("FAKEAPIKEY");
    expect(text).not.toContain("0.0.700");
  });

  it("refuses an edge bound to all interfaces, a public address or a private address that is not a docker bridge gateway, and writes nothing", async () => {
    // 10.0.0.5 and 192.168.1.20: a VPC or LAN address, which neighbours could reach directly
    for (const bind of ["0.0.0.0", "203.0.113.9", "::", "10.0.0.5", "192.168.1.20", "172.18.0.1", "localhost"]) {
      const dir = setup(`${serverEnv}\nSEALCELL_EDGE_BIND=${bind}`);
      const io = capture();
      expect(await vpsEnvCli(["--dotenv", join(dir, "server.env"), "--out", dir], io, DOCKER)).toBe(1);
      expect(io.text()).toContain("SEALCELL_EDGE_BIND must be 127.0.0.1 or the gateway of a docker bridge network on this host");
      expect(io.text()).toContain("nothing written");
      expect(() => statSync(join(dir, "env"))).toThrow();
    }
    // docker cannot be asked: only loopback
    const dir = setup();
    const io = capture();
    expect(await vpsEnvCli(["--dotenv", join(dir, "server.env"), "--out", dir], io, { dockerGateways: () => [] })).toBe(1);
    expect(io.text()).toContain("nothing written");
    expect(isLocalBind("127.0.0.1")).toBe(true);
    expect(isLocalBind("172.17.0.1", ["172.17.0.1"])).toBe(true);
    expect(isLocalBind("172.17.0.1")).toBe(false);
    expect(isLocalBind("10.0.0.5", ["172.17.0.1"])).toBe(false);
  });

  it("--dry-run lists the names, writes nothing and prints no value", async () => {
    const dir = setup();
    const io = capture();
    expect(await vpsEnvCli(["--dotenv", join(dir, "server.env"), "--out", dir, "--dry-run"], io, DOCKER)).toBe(0);
    expect(() => statSync(join(dir, "env"))).toThrow();
    expect(() => statSync(join(dir, "compose.env"))).toThrow();
    const text = io.text();
    expect(text).toContain("env/faucet.env: FAUCET_ACCOUNT_ID, FAUCET_PRIVATE_KEY");
    expect(text).toContain("env/demo-runner.env: DEMO_RUNNER_ACCOUNT_ID, DEMO_RUNNER_PRIVATE_KEY");
    expect(text).toContain("compose.env: SITE_DOMAIN, SEALCELL_EDGE_BIND");
    expect(text).toContain("dry run: nothing written");
    for (const key of [FAUCET_KEY, DEMO_KEY, `0x${"5e".repeat(32)}`]) for (const form of keyForms(key)) expect(text).not.toContain(form);
    expect(text).not.toContain("FAKEAPIKEY");
    expect(text).not.toContain("0.0.700");
  });

  it("names what a service still needs", async () => {
    const dir = setup("SITE_DOMAIN=site.example\n");
    const io = capture();
    expect(await vpsEnvCli(["--dotenv", join(dir, "server.env"), "--out", dir], io, DOCKER)).toBe(1);
    expect(io.text()).toContain("MISSING for faucet: FAUCET_ACCOUNT_ID, FAUCET_PRIVATE_KEY");
    expect(io.text()).toContain(`MISSING for demo-runner: ${SERVICE_ENV["demo-runner"].required.join(", ")}`);
  });

  it("the written files are git-ignored", () => {
    for (const path of ["ops/vps/env/faucet.env", "ops/vps/compose.env", "ops/vps/data/verify-reports/x.json"]) {
      expect(spawnSync("git", ["check-ignore", "-q", path], { cwd: REPO_ROOT }).status).toBe(0);
    }
  });
});
