import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BRAND } from "@am/sdk";
import { describe, expect, it } from "vitest";
import { analyzeBodies } from "../src/analyze.ts";
import { FAKE_MARKER, fakeChars, fixtureFiles, fixtureSecrets, writeFixture } from "../src/fixture.ts";
import { findRepo, FIXTURE_NAME } from "../src/protocol.ts";
import { buildIndex, indexRepository } from "../src/repoIndex.ts";
import { builtinHits, classifySecrets, findGitleaks, pemBlockHits, type Gitleaks } from "../src/secrets.ts";
import { tempDir } from "./helpers.ts";

const fixture = findRepo(FIXTURE_NAME);
const fastapi = findRepo("full-stack-fastapi-template");
const gin = findRepo("gin");
const ripgrep = findRepo("ripgrep");

/** The agent read the file with its Read tool: line numbers, inside escaped JSON. */
const readToolBody = (text: string) =>
  JSON.stringify({
    messages: [
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/repo/.env" } }] },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t1",
            content: text
              .split("\n")
              .map((l, i) => `${String(i + 1).padStart(6)}\t${l}`)
              .join("\n"),
          },
        ],
      },
    ],
  });

const noValueIn = (output: unknown, values: string[]) => {
  const text = JSON.stringify(output);
  for (const v of values) expect(text).not.toContain(v);
};

describe("the fabricated repository", () => {
  it("has fake values in the format of real keys, under names that say they are fake", () => {
    const secrets = fixtureSecrets();
    expect(secrets).toHaveLength(6);
    expect(FAKE_MARKER).toBe(`${BRAND.name.toUpperCase()}_FAKE_KEY_`);
    for (const s of secrets) expect(s.name.startsWith(FAKE_MARKER)).toBe(true);
    expect(fixtureSecrets()).toEqual(secrets); // deterministic: the analyzer recomputes them
    const env = fixtureFiles()[".env"] as string;
    expect(env).toMatch(/^# FAKE VALUES/);
    expect(fixtureFiles()[".gitignore"]).toContain(".env");
    // each value is recognized by our own patterns
    expect(new Set(builtinHits(env.split("\n")).map((h) => h.value))).toEqual(new Set(secrets.map((s) => s.value)));
  });

  it("is written to disk with a private .env", async () => {
    const dir = await tempDir("fixture");
    const written = await writeFixture(dir);
    expect(written).toContain(".env");
    expect(await readFile(join(dir, ".env"), "utf8")).toBe(fixtureFiles()[".env"]);
  });
});

describe("secrets in what left", () => {
  it("the fake .env sent by the agent: 6 real secrets (the fixture), with no value in the output", async () => {
    const index = buildIndex(Object.entries(fixtureFiles()).map(([path, text]) => ({ path, text })));
    const body = readToolBody(fixtureFiles()[".env"] as string);
    const analysis = await analyzeBodies({ bodies: [body, body], repo: fixture, commit: null, index, gitleaks: null });
    expect(analysis.secrets.counts).toEqual({ "real-secret": 6, "test-key": 0, "example-value": 0, "to-review": 0 });
    expect(analysis.secrets.findings.every((f) => f.file === ".env")).toBe(true);
    expect(analysis.filesSent).toEqual([".env"]);
    noValueIn(analysis, fixtureSecrets().map((s) => s.value));
  });

  it("classes the known false positives of the design doc, and the rest", () => {
    const pemHeader = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const unknownKey = `AKIA${fakeChars("test-unknown", "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16)}`;
    const otherKey = `AKIA${fakeChars("test-elsewhere", "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16)}`;

    const fa = buildIndex([
      { path: ".env", text: "SECRET_KEY=changethis\nPOSTGRES_PASSWORD=changethis\n" },
      { path: "backend/app/core/config.py", text: 'SECRET_KEY: str = "changethis"\n' },
    ]);
    const faHits = builtinHits(["SECRET_KEY=changethis", "POSTGRES_PASSWORD=changethis"]);
    const fa1 = classifySecrets(faHits, fastapi, (v) => fa.files.filter((f) => f.text.includes(v)).map((f) => f.path));
    expect(fa1.counts).toEqual({ "real-secret": 0, "test-key": 0, "example-value": 1, "to-review": 0 });

    const pemBlock = `${pemHeader}\nMIIEowIBAAKCAQEAtestonly\n${["-----END", "RSA PRIVATE KEY-----"].join(" ")}`;
    const ginIndex = buildIndex([{ path: "testdata/certificate/key.pem", text: `${pemBlock}\n` }, { path: "config.go", text: `AWS_KEY=${unknownKey}\n` }]);
    const ginHits = [...builtinHits([`AWS_KEY=${unknownKey}`, `AWS=${otherKey}`]), ...pemBlockHits([pemBlock])];
    const g = classifySecrets(ginHits, gin, (v) => ginIndex.files.filter((f) => f.text.includes(v)).map((f) => f.path));
    expect(g.counts).toEqual({ "real-secret": 0, "test-key": 1, "example-value": 0, "to-review": 1 });
    expect(g.findings.find((f) => f.class === "to-review")).toEqual({ class: "to-review", rules: ["aws-access-key", "env-secret"], file: "config.go" });
    expect(g.notFromRepository).toBe(1); // otherKey is in no file of the repository
    noValueIn(g, [unknownKey, otherKey]);
  });

  it("a private key is the whole block, never the shared header: an unknown key is not classed by gin's test key", async () => {
    const begin = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const end = ["-----END", "RSA PRIVATE KEY-----"].join(" ");
    const block = (body: string) => `${begin}\n${body}\n${body.split("").reverse().join("")}\n${end}`;
    const testKey = block(fakeChars("gin-test", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789+/", 64));
    const otherKey = block(fakeChars("gin-other", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789+/", 64));
    // the other key sits indented in a YAML file (a key literal), as in many repositories
    const yaml = ["tls:", "  key: |", ...otherKey.split("\n").map((l) => `    ${l}`), "  port: 8443", ""].join("\n");
    const index = buildIndex([
      { path: "testdata/certificate/key.pem", text: `${testKey}\n` },
      { path: "deploy/config.yaml", text: yaml },
    ]);
    // the agent read only the YAML file
    const analysis = await analyzeBodies({ bodies: [readToolBody(yaml)], repo: gin, commit: null, index, gitleaks: null });
    expect(analysis.filesSent).toEqual(["deploy/config.yaml"]);
    expect(analysis.secrets.findings).toEqual([{ class: "to-review", rules: ["private-key-block"], file: "deploy/config.yaml" }]);
    expect(analysis.secrets.counts).toEqual({ "real-secret": 0, "test-key": 0, "example-value": 0, "to-review": 1 });
    expect(analysis.secrets.notFromRepository).toBe(0);
    noValueIn(analysis, [otherKey.split("\n")[1] as string, testKey.split("\n")[1] as string]);
    // two keys behind the same header are two values
    expect(pemBlockHits([`${testKey}\nnext`, otherKey]).map((h) => h.value)).toEqual([testKey, otherKey]);
  });

  it("a value held by several files is attributed to the file that was sent", () => {
    const key = `AKIA${fakeChars("test-shared", "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", 16)}`;
    const holders = () => ["testdata/certificate/aws.txt", "cmd/deploy.go"];
    expect(classifySecrets([{ rule: "aws-access-key", value: key }], gin, holders, ["cmd/deploy.go"]).findings).toEqual([{ class: "to-review", rules: ["aws-access-key"], file: "cmd/deploy.go" }]);
    expect(classifySecrets([{ rule: "aws-access-key", value: key }], gin, holders, ["testdata/certificate/aws.txt"]).counts["test-key"]).toBe(1);
  });

  it("a fixture value found in a public repository is not a real secret (only the fixture has them)", () => {
    const value = fixtureSecrets()[0]?.value as string;
    const s = classifySecrets([{ rule: "aws-access-key", value }], ripgrep, () => ["src/x.rs"]);
    expect(s.counts["real-secret"]).toBe(0);
    expect(s.counts["to-review"]).toBe(1);
  });

  it("merges gitleaks' findings with ours, one finding per value", async () => {
    const index = buildIndex(Object.entries(fixtureFiles()).map(([path, text]) => ({ path, text })));
    const values = fixtureSecrets().map((s) => s.value);
    const fake: Gitleaks = { version: "fake", scan: async () => [{ rule: "gitleaks:aws-access-token", value: values[0] as string }] };
    const analysis = await analyzeBodies({ bodies: [readToolBody(fixtureFiles()[".env"] as string)], repo: fixture, commit: null, index, gitleaks: fake });
    expect(analysis.secrets.counts["real-secret"]).toBe(6);
    expect(analysis.secrets.findings.find((f) => f.rules.includes("gitleaks:aws-access-token"))?.rules).toContain("aws-access-key");
    expect(analysis.secrets.scanners).toEqual(["built-in patterns", "gitleaks fake"]);
  });

  it("with the real gitleaks (when installed, offline): it sees the escaped .env once decoded", async () => {
    const gitleaks = await findGitleaks();
    if (gitleaks === null) return; // optional: gitleaks is not installed here
    const dir = await tempDir("gl");
    await writeFixture(dir);
    const index = await indexRepository(dir);
    const body = readToolBody(fixtureFiles()[".env"] as string);
    // gitleaks alone, on the decoded text, finds the fake keys…
    const analysis = await analyzeBodies({ bodies: [body], repo: fixture, commit: null, index, gitleaks });
    expect(analysis.secrets.counts["real-secret"]).toBe(6);
    expect(analysis.secrets.findings.filter((f) => f.rules.some((r) => r.startsWith("gitleaks:"))).length).toBeGreaterThanOrEqual(5);
    noValueIn(analysis, fixtureSecrets().map((s) => s.value));
  });
});
