// The one-line install: the same two lines in the READMEs, the site (front/src/lib/brand.ts) and the explorer
// (web/src/config.ts), with the repository's pinned pnpm and its lowest Node. Then the hosted installer itself,
// run offline with stub git, npx, node and assistants: never a download.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/index.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const pkg = JSON.parse(read("package.json")) as { packageManager: string; engines: { node: string } };
const PNPM = pkg.packageManager.replace(/^pnpm@/, "");
const NODE = pkg.engines.node.replace(/^>=/, "");
const REPO = "https://github.com/JeanBaptisteDurand/Agentic_Market_2026";
const SCRIPT = join(ROOT, "front/public/install.sh");

const INSTALLER = "https://sealy-ia-harness.xyz/install.sh";
const line = (assistant: string) => (assistant === "opencode" ? `curl -fsSL ${INSTALLER} | sh` : `curl -fsSL ${INSTALLER} | sh -s -- ${assistant}`);
const byHand = `git clone --depth 1 ${REPO} ${BRAND.name} && cd ${BRAND.name} && npx -y pnpm@${PNPM} install --frozen-lockfile --filter @am/cli... && node packages/cli/src/cli.ts init && node packages/cli/src/cli.ts opencode`;
const OPENCODE_CLAIM = "its model calls go only to the sealed bridge";

describe("the one-line install", () => {
  it("pins the repository's pnpm and names its lowest Node", () => {
    expect(PNPM).toMatch(/^\d+\.\d+\.\d+$/);
    expect(NODE).toBe("22.18");
  });

  it("both lines are in the root README and the CLI's README, word for word, and name real subcommands", () => {
    for (const assistant of ["opencode", "claude"]) {
      expect(COMMANDS.map((c) => c.name)).toContain(assistant);
      expect(read("README.md")).toContain(line(assistant));
      expect(read("packages/cli/README.md")).toContain(line(assistant));
    }
    expect(read("README.md")).toMatch(/^## How to try it$/m);
    expect(read("README.md")).toContain(byHand);
    expect(read("packages/cli/README.md")).toContain(byHand);
  });

  it("says what OpenCode's privacy is (its model calls), the same in the installer and both READMEs", () => {
    for (const file of ["front/public/install.sh", "README.md", "packages/cli/README.md"]) {
      expect(read(file), file).toContain(OPENCODE_CLAIM);
      expect(read(file), file).not.toMatch(/talks only to the sealed bridge/);
    }
  });

  it("the hosted installer pins the same pnpm, runs the same subcommands, and is POSIX sh", () => {
    const sh = read("front/public/install.sh");
    expect(sh).toContain(`PNPM="pnpm@${PNPM}"`);
    expect(sh).toContain('--filter "@am/cli..."');
    expect(sh).toContain("node packages/cli/src/cli.ts init");
    // pnpm's silent reporter hides even fatal errors
    expect(sh).not.toContain("--reporter=silent");
    expect(sh).toContain("--loglevel=error");
    // with npm there, a missing OpenCode is installed for the user, pinned, in ~/.sealy/opencode (never global)
    expect(sh).toContain('OPENCODE_PKG="opencode-ai@1.18.35"');
    expect(sh).toContain('npm install --prefix "$OPENCODE_DIR"');
    expect(sh).not.toMatch(/npm install -g|sudo /);
    execFileSync("/bin/sh", ["-n", SCRIPT]);
    const dash = ["/bin/dash", "/usr/bin/dash"].find((p) => existsSync(p));
    if (dash) execFileSync(dash, ["-n", SCRIPT]);
  });

  it("the site and the explorer build the same lines from the same pins", () => {
    for (const file of ["front/src/lib/brand.ts", "web/src/config.ts"]) {
      const text = read(file);
      expect(text, file).toContain(`export const PNPM = { version: "${PNPM}" } as const;`);
      expect(text, file).toContain(`export const NODE_MIN = "${NODE}";`);
      expect(text, file).toContain(`export const INSTALLER_URL = "${INSTALLER}";`);
      expect(text, file).toContain('{ id: "opencode", label: "OpenCode" }');
      expect(text, file).toContain('{ id: "claude", label: "Claude Code" }');
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The installer run for real, offline. Its PATH holds stubs (git makes an empty clone, npx installs nothing, node
// answers the version check and reports where and on which input the assistant would start) and only the system
// tools it uses, so no real git, node, npm or assistant is ever reached.

const SYSTEM_TOOLS = ["sh", "cat", "mkdir", "dirname", "cp", "chmod", "uname", "grep", "tty", "ps", "tr", "sleep"];
const which = (b: string) => {
  try {
    return execFileSync("/bin/sh", ["-c", `command -v ${b}`], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
};
const SCRIPT_BIN = which("script");
const DEVICE = /^\/dev\/(?:ttys\d+|pts\/\d+)$/;

type Stubs = { opencode?: boolean; claude?: boolean; npm?: boolean };
type Run = { code: number | null; out: string; home: string; start: string; bin: string; report: string; npm: string };

const STUB_GIT = `#!/bin/sh
case "$1" in clone) eval "d=\\\${$#}"; mkdir -p "$d/.git" ;; esac
exit 0
`;
const STUB_NPX = `#!/bin/sh
[ -n "\${STUB_NPX_FAIL:-}" ] && exit 1
exit 0
`;
const STUB_NODE = `#!/bin/sh
if [ "$1" = --version ]; then echo "\${STUB_NODE_VERSION:-v24.1.0}"; exit 0; fi
case "$2" in
  init) echo "stub init"; [ -n "\${STUB_INIT_FAIL:-}" ] && exit 1; exit 0 ;;
  opencode|claude) echo "assistant=$2 cwd=$(pwd) stdin=$(tty)" >>"$STUB_REPORT"; exit 0 ;;
esac
exit 0
`;
// opencode answers its version as OpenCode 1.18.35 does; npm logs its arguments and lays out the package it installs
const STUB_OPENCODE = `#!/bin/sh
[ "$1" = --version ] && echo "\${STUB_OPENCODE_VERSION-1.18.35}"
exit 0
`;
const STUB_NPM = `#!/bin/sh
echo "$*" >>"$STUB_NPM_LOG"
[ -n "\${STUB_NPM_FAIL:-}" ] && exit 1
while [ $# -gt 0 ]; do [ "$1" = --prefix ] && mkdir -p "$2/node_modules/@opencode-ai/plugin"; shift; done
exit 0
`;

function setup(stubs: Stubs) {
  const dir = mkdtempSync(join(tmpdir(), "sealy-installer-"));
  const bin = join(dir, "bin");
  const sys = join(dir, "sys");
  // the folder the line is run from, with a space in its name
  const start = join(realpathSync(dir), "start here");
  for (const d of [bin, sys, start]) mkdirSync(d);
  const stub = (name: string, text: string) => {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  };
  stub("git", STUB_GIT);
  stub("npx", STUB_NPX);
  stub("node", STUB_NODE);
  if (stubs.opencode) stub("opencode", STUB_OPENCODE);
  if (stubs.claude) stub("claude", "#!/bin/sh\nexit 0\n");
  if (stubs.npm) stub("npm", STUB_NPM);
  for (const tool of SYSTEM_TOOLS) {
    const path = which(tool);
    if (path) symlinkSync(path, join(sys, tool));
  }
  const report = join(dir, "assistant.txt");
  writeFileSync(report, "");
  const npmLog = join(dir, "npm.txt");
  writeFileSync(npmLog, "");
  const home = join(dir, "home");
  return { dir, bin, start, home, report, npmLog, env: { PATH: `${bin}:${sys}`, HOME: home, SHELL: "/bin/sh", STUB_REPORT: report, STUB_NPM_LOG: npmLog } };
}

/** No terminal: a new session (detached), where /dev/tty cannot open, as in CI or a coding agent's shell. */
function runDetached(args: string[], stubs: Stubs = {}, extra: Record<string, string> = {}): Promise<Run> {
  const s = setup(stubs);
  return new Promise((resolve) => {
    const p = spawn("/bin/sh", [SCRIPT, ...args], { cwd: s.start, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...s.env, ...extra } });
    let out = "";
    p.stdout.on("data", (d) => (out += String(d)));
    p.stderr.on("data", (d) => (out += String(d)));
    p.on("close", (code) => resolve({ code, out, home: s.home, start: s.start, bin: s.bin, report: readFileSync(s.report, "utf8"), npm: readFileSync(s.npmLog, "utf8") }));
  });
}

/** In a terminal made by script(1), as `curl … | sh` typed by someone: the script comes in on a pipe. */
function runInTerminal(tail: string, input: string, stubs: Stubs = {}): Promise<Run> {
  const s = setup(stubs);
  const done = join(s.dir, "done");
  // inside the terminal: the line, then a mark that it ended (with its exit code kept)
  const inner = `cat "$T_INSTALL" | sh ${tail}; rc=$?; : >"$T_DONE"; exit $rc`;
  const terminal = process.platform === "darwin" ? '"$T_SCRIPT" -q /dev/null /bin/sh -c "$T_INNER"' : '"$T_SCRIPT" -qec "$T_INNER" /dev/null';
  // script(1)'s input is a shell pipe that stays open until the line has ended: on an end of input, macOS's script
  // types ^D into the terminal, and it refuses Node's own pipes (socket pairs). The answer waits in the terminal.
  const outer = `(printf '%s' "$T_TYPED"; while [ ! -e "$T_DONE" ]; do sleep 0.1; done) | ${terminal}`;
  const outFile = join(s.dir, "terminal.txt");
  const outFd = openSync(outFile, "w");
  const env = { ...s.env, T_INSTALL: SCRIPT, T_DONE: done, T_SCRIPT: SCRIPT_BIN as string, T_INNER: inner, T_TYPED: input };
  return new Promise((resolve) => {
    const p = spawn("/bin/sh", ["-c", outer], { cwd: s.start, detached: true, stdio: ["ignore", outFd, outFd], env });
    p.on("close", (code) => {
      closeSync(outFd);
      const out = readFileSync(outFile, "utf8").replace(/\r/g, "");
      resolve({ code, out, home: s.home, start: s.start, bin: s.bin, report: readFileSync(s.report, "utf8"), npm: readFileSync(s.npmLog, "utf8") });
    });
  });
}

describe("the hosted installer, run offline with stubs", () => {
  it("checks what it needs before anything is cloned or downloaded", async () => {
    const claude = await runDetached(["claude"]);
    expect(claude.code).toBe(1);
    expect(claude.out).toContain("Claude Code is not installed: get it at https://code.claude.com/docs/en/setup");
    const opencode = await runDetached(["opencode"]);
    expect(opencode.code).toBe(1);
    expect(opencode.out).toContain("OpenCode is not installed and npm is missing");
    const bogus = await runDetached(["bogus"]);
    expect(bogus.out).toContain("usage: sh install.sh [opencode|claude|none]");
    for (const r of [claude, opencode, bogus]) {
      expect(r.out).not.toContain("which coding assistant");
      expect(r.out).not.toContain("cloning the repository");
    }
  });

  it("refuses a Node.js that cannot run the .ts CLI (below 22.18, and 23.0 to 23.5), before the clone", async () => {
    for (const version of ["v20.19.0", "v22.17.1", "v23.5.0"]) {
      const r = await runDetached(["none"], {}, { STUB_NODE_VERSION: version });
      expect(r.code, version).toBe(1);
      expect(r.out, version).toContain(`Node.js 22.18 or later (23.6 or later in the 23 line) is needed (https://nodejs.org); this one is ${version}`);
      expect(r.out, version).not.toContain("cloning the repository");
    }
    for (const version of ["v22.18.0", "v23.6.0", "v24.1.0", "v25.0.0"]) {
      expect((await runDetached(["none"], {}, { STUB_NODE_VERSION: version })).code, version).toBe(0);
    }
  });

  it("with no terminal and no assistant named, installs only and ends well (no OpenCode install, no question)", async () => {
    const r = await runDetached([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("no terminal here, so no assistant can start: installing only");
    expect(r.out).not.toContain("which coding assistant");
    expect(r.out).not.toContain("OpenCode is not installed");
    expect(r.out).toContain("stub init");
    expect(r.out).toContain(`done: run '${r.home}/.local/bin/sealy opencode' or '${r.home}/.local/bin/sealy claude' in a terminal`);
    expect(r.report).toBe("");
  });

  it("with no terminal and an assistant named, installs, then says to start it in a terminal (exit 0, no device error)", async () => {
    for (const [client, name] of [["opencode", "OpenCode"], ["claude", "Claude Code"]] as const) {
      const r = await runDetached([client], { [client]: true });
      expect(r.code, client).toBe(0);
      expect(r.out, client).toContain("stub init");
      expect(r.out, client).toContain(`done, but no terminal here, so ${name} cannot start: run '${r.home}/.local/bin/sealy ${client}' in a terminal`);
      expect(r.out, client).not.toMatch(/cannot open|Device not configured/);
      expect(r.report, client).toBe("");
    }
  });

  it("a failed dependency install or init ends with the installer's own message", async () => {
    const deps = await runDetached(["none"], {}, { STUB_NPX_FAIL: "1" });
    expect(deps.code).toBe(1);
    expect(deps.out).toContain("installing the dependencies failed (see above): run this line again");
    expect(deps.out).not.toContain("stub init");
    const init = await runDetached(["none"], {}, { STUB_INIT_FAIL: "1" });
    expect(init.code).toBe(1);
    expect(init.out).toContain("your Hedera account is not ready yet (see above): get HBAR as shown, then run this same line again; nothing is lost");
  });

  it("writes two launchers, sealy and sealcell (the name the CLI prints), that run the checked Node.js, and says how to reach them", async () => {
    const r = await runDetached(["none"]);
    expect(r.code).toBe(0);
    const sealy = join(r.home, ".local/bin/sealy");
    const sealcell = join(r.home, ".local/bin/sealcell");
    expect(readFileSync(sealcell, "utf8")).toBe(readFileSync(sealy, "utf8"));
    expect(statSync(sealcell).mode & 0o777).toBe(0o755);
    const text = readFileSync(sealy, "utf8");
    expect(text).toContain(`NODE_BIN="${join(r.bin, "node")}"`);
    expect(text).toContain(`"${join(r.home, ".sealy/app")}/packages/cli/src/cli.ts" "$@"`);
    // ~/.local/bin is not on this PATH: the full path, and the line to add
    expect(r.out).toContain(`type '${sealy}'`);
    expect(r.out).toContain('export PATH="$HOME/.local/bin:$PATH"');
    // the launcher runs the pinned node even with no node on PATH, in the folder it is called from
    const out = execFileSync(sealcell, ["opencode"], { cwd: r.start, env: { PATH: "/usr/bin:/bin", STUB_REPORT: join(r.home, "launch.txt") } });
    expect(String(out)).toBe("");
    expect(readFileSync(join(r.home, "launch.txt"), "utf8")).toContain(`assistant=opencode cwd=${r.start} `);
  });

  it("puts OpenCode's own plugin package into its config folder first (OpenCode then skips its own slow install), never over one there; a failure is one line", async () => {
    const r = await runDetached(["opencode"], { opencode: true, npm: true });
    const config = join(r.home, ".config/opencode");
    expect(r.code).toBe(0);
    expect(r.npm).toBe(`install --prefix ${config} --save-exact --ignore-scripts --no-fund --no-audit --loglevel=error @opencode-ai/plugin@1.18.35\n`);
    expect(r.out).toContain(`installing OpenCode's own plugin package (@opencode-ai/plugin@1.18.35) into ${config}, so that its first session does not wait for it`);
    expect(r.out).toContain("stub init");
    expect(r.out).toContain("done, but no terminal here, so OpenCode cannot start");
    // OpenCode's config folder is under XDG_CONFIG_HOME when it is set; a plugin package already there is left as it is
    const xdg = mkdtempSync(join(tmpdir(), "sealy-xdg-"));
    expect((await runDetached(["opencode"], { opencode: true, npm: true }, { XDG_CONFIG_HOME: xdg })).npm).toContain(`--prefix ${join(xdg, "opencode")} `);
    const again = await runDetached(["opencode"], { opencode: true, npm: true }, { XDG_CONFIG_HOME: xdg });
    expect(again.code).toBe(0);
    expect(again.npm).toBe("");
    expect(again.out).not.toContain("plugin package");
    // never fatal: npm failing, a version that cannot be read, no npm
    const itself = "OpenCode may install it itself at its first start, and that session may wait up to several minutes for it";
    const cases = [
      [{ npm: true }, { STUB_NPM_FAIL: "1" }, `OpenCode's plugin package could not be installed now (npm failed or took over 90 s): ${itself}`],
      [{ npm: true }, { STUB_OPENCODE_VERSION: "" }, `OpenCode's version could not be read: ${itself}`],
      [{ npm: true }, { STUB_OPENCODE_VERSION: "1.18.35 (beta)" }, `OpenCode's version could not be read: ${itself}`],
      [{}, {}, `npm is missing: ${itself}`],
    ] as const;
    for (const [stubs, extra, line] of cases) {
      const f = await runDetached(["opencode"], { opencode: true, ...stubs }, extra);
      expect(f.code, line).toBe(0);
      expect(f.out, line).toContain(line);
      expect(f.out, line).toContain("stub init");
    }
    // only OpenCode 1.x installs the package at start: 2.x (its version reads "opencode v2.4.4") and 0.x get nothing, silently
    for (const version of ["opencode v2.4.4", "0.15.31"]) {
      const other = await runDetached(["opencode"], { opencode: true, npm: true }, { STUB_OPENCODE_VERSION: version });
      expect(other.code, version).toBe(0);
      expect(other.npm, version).toBe("");
      expect(other.out, version).not.toMatch(/plugin package|could not be read/);
      expect(other.out, version).toContain("stub init");
    }
    // only when OpenCode is the assistant
    for (const client of ["claude", "none"]) expect((await runDetached([client], { opencode: true, claude: true, npm: true })).npm, client).toBe("");
  });

  describe.skipIf(SCRIPT_BIN === null || !["darwin", "linux"].includes(process.platform))("in a terminal (script(1))", () => {
    it("asks only when no assistant is named; '2' starts Claude Code in the start folder, on the terminal's own device", async () => {
      const asked = await runInTerminal("", "2\n", { opencode: true, claude: true });
      expect(asked.code, asked.out).toBe(0);
      expect(asked.out).toContain("sealy: which coding assistant gets the private AI?");
      expect(asked.out).toContain(`1) OpenCode     recommended for privacy: open source; ${OPENCODE_CLAIM}`);
      const [launch] = asked.report.trim().split("\n");
      expect(launch).toMatch(/^assistant=claude cwd=(.*) stdin=(\S+)$/);
      const [, cwd, device] = /^assistant=claude cwd=(.*) stdin=(\S+)$/.exec(launch as string) as RegExpExecArray;
      expect(cwd).toBe(asked.start);
      expect(device).toMatch(DEVICE);

      const named = await runInTerminal("-s -- opencode", "", { opencode: true });
      expect(named.code).toBe(0);
      expect(named.out).not.toContain("which coding assistant");
      expect(named.report).toMatch(/^assistant=opencode cwd=.* stdin=\/dev\/(?:ttys\d+|pts\/\d+)\n$/);
    });

    it("finds the device with stderr, or stderr and stdout, sent away", async () => {
      // with both sent away, the device comes from ps(1), when the system has it
      const tails = ["-s -- claude 2>/dev/null", ...(which("ps") ? ["-s -- claude >/dev/null 2>&1"] : [])];
      for (const tail of tails) {
        const r = await runInTerminal(tail, "", { claude: true });
        expect(r.code, `${tail}: ${r.out}`).toBe(0);
        const [, device] = /stdin=(\S+)/.exec(r.report) ?? [];
        expect(device, tail).toMatch(DEVICE);
      }
    });
  });
});
