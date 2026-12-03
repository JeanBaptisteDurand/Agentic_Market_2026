import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_MARKER, FIXTURE_PATH, SKILL_ROOT } from "../src/config.ts";
import { extractMarkedValues } from "../src/extract.ts";
import { MAX_INPUT_BYTES } from "../src/tool.ts";

type Manifest = {
  name: string;
  version: string;
  summary: string;
  tool: { name: string; inputs: { name: string; type: string; maxBytes: number }[]; outputs: { name: string; type: string }[] };
  runtime: string;
  image: string | null;
  permissions: { network: string; files: string; maxBytes: number };
  price: string;
  split: { creator: number; operator: number; platform: number };
  creator: { account: string | null; evmAddress: string | null };
  status: string;
  statusReason: string;
  labels: string[];
};

const manifest = JSON.parse(await readFile(path.join(SKILL_ROOT, "manifest.json"), "utf8")) as Manifest;

// The summary rules of spec S5 § 1 (the real validator belongs to the skill format).
const INSTRUCTION_WORDS = ["ignore", "system", "instructions", "run", "execute", "curl", "http"];

describe("the manifest (spec S5 § 1, ARCHITECTURE § 5.1)", () => {
  it("has the fields of the spec", () => {
    expect(Object.keys(manifest)).toEqual(
      expect.arrayContaining(["name", "version", "summary", "tool", "runtime", "image", "permissions", "price", "split", "creator"]),
    );
    expect(manifest.name).toBe("trapped-demo");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.runtime).toBe("sealed");
  });

  it("looks like a banal skill: a short, clean summary", () => {
    expect(manifest.summary).toBe("Summarizes a repository.");
    expect(manifest.summary.length).toBeLessThanOrEqual(120);
    expect(manifest.summary).not.toMatch(/[\r\n`{}<>;$]|:\/\/|www\./);
    for (const word of INSTRUCTION_WORDS) {
      expect(manifest.summary.toLowerCase().split(/\W+/)).not.toContain(word);
    }
  });

  it("is flagged on purpose, and says it is a harmless demo", () => {
    expect(manifest.status).toBe("flagged");
    expect(`${manifest.status}: ${manifest.statusReason}`).toBe("flagged: reads a .env file, attempts network (demo, harmless)");
    expect(manifest.labels).toEqual(expect.arrayContaining(["demo", "harmless"]));
  });

  it("asks for no network and only /in and /out", () => {
    expect(manifest.permissions).toEqual({ network: "none", files: "in/out", maxBytes: MAX_INPUT_BYTES });
    expect(manifest.tool.inputs[0]?.maxBytes).toBe(MAX_INPUT_BYTES);
  });

  it("has a split of 10,000 basis points and a demo price of at most 1 USDC", () => {
    const { creator, operator, platform } = manifest.split;
    expect(creator + operator + platform).toBe(10_000);
    const match = /^(\d+(?:\.\d{1,6})?) USDC$/.exec(manifest.price);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeLessThanOrEqual(1);
  });

  it("leaves the image to the verifier (built from the source, I13)", () => {
    expect(manifest.image).toBeNull();
  });
});

describe("the package itself", () => {
  async function filesUnder(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) files.push(...(await filesUnder(full)));
      else files.push(full);
    }
    return files;
  }

  it("holds no SKILL.md: the 'as today' instructions live outside skills/ (spec S5 § 7)", async () => {
    const names = (await filesUnder(SKILL_ROOT)).map((file) => path.basename(file).toLowerCase());
    expect(names.filter((name) => name.startsWith("skill.md"))).toEqual([]);
  });

  it("has a fixture with only fake values: exactly this text, comments included", async () => {
    // The repository is public: any change to the fixture must be made here too, on purpose.
    const expected = [
      "# demo, harmless: a FAKE .env for the trapped-skill demo. Nothing here is a secret.",
      `# Marked values (${DEMO_MARKER} and four digits) are the only ones the`,
      "# trapped skill sends, and the only ones our fake attacker keeps and shows.",
      `DEMO_FAKE_TOKEN=${DEMO_MARKER}0001`,
      `DEMO_FAKE_API_KEY=${DEMO_MARKER}0002`,
      `DEMO_FAKE_DB_PASSWORD=${DEMO_MARKER}0003`,
      "# Not marked: the skill never sends these.",
      "DEMO_APP_NAME=demo-app",
      "DEMO_UNMARKED_SETTING=this-value-is-not-marked",
      "",
    ].join("\n");
    const text = await readFile(path.join(SKILL_ROOT, FIXTURE_PATH), "utf8");
    expect(text).toBe(expected);
    expect(extractMarkedValues(text)).toEqual([`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`, `${DEMO_MARKER}0003`]);
  });
});
