/**
 * The worker of pii-redact: its logic (src/redact.ts) on realistic documents, and its command
 * (src/cli.ts) on real folders, as the gate prepares them. Every identifier is a published test
 * value or computed for the test.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_DOCUMENTS, MAX_DOCUMENTS_BYTES, MAX_INSTRUCTION_CHARS, MAX_REDACTED_BYTES, REDACTED_FILE, REPORT_FILE } from "../src/job.ts";
import { redactDocuments, zeroCounts, type InputDocument, type RedactedFiles, type RedactionReport } from "../src/redact.ts";
import { PACKAGE_DIR, loadGate, readManifestBytes, sealedManifest } from "./checks.ts";

const CONTRACT = [
  "# Contrat de prestation",
  "",
  "Entre Martin Dupont (martin.dupont@example.fr, 06 12 34 56 78) et la société ACME.",
  "IBAN : FR76 3000 6000 0112 3456 7890 189",
  "Carte : 4111 1111 1111 1111, expiration 12/27",
  "Numéro de sécurité sociale : 1 85 05 78 006 084 91",
  "Serveur : 192.168.1.20",
  "",
  "M. Dupont signera le contrat. Contact : MARTIN.DUPONT@EXAMPLE.FR ou +33 6 12 34 56 78.",
  "",
].join("\n");

const CONTRACT_REDACTED = [
  "# Contrat de prestation",
  "",
  "Entre [NAME 1] ([EMAIL 1], [PHONE 1]) et la société ACME.",
  "IBAN : [IBAN 1]",
  "Carte : [CARD 1], expiration 12/27",
  "Numéro de sécurité sociale : [SSN 1]",
  "Serveur : [IP 1]",
  "",
  "M. [NAME 1] signera le contrat. Contact : [EMAIL 1] ou [PHONE 1].",
  "",
].join("\n");

const NOTE = "Note : rappeler Martin Dupont au 06.12.34.56.78, ou Julie Faure (julie.faure@example.org).\n";

const doc = (text: string, file = "documents-1.md"): InputDocument => ({ file, text });

/** Every personal value of the samples: none may appear in a report. */
const VALUES = ["Martin", "Dupont", "martin.dupont@example.fr", "06 12 34 56 78", "FR76", "4111", "1 85 05 78 006 084 91", "192.168.1.20", "Julie", "Faure", "julie.faure", "06.12.34.56.78", "+33"];

describe("the redaction", () => {
  it("masks every kind in a French contract, with the names of the request (the example of the skill)", () => {
    const { redacted, report } = redactDocuments([doc(CONTRACT)], "also hide Martin Dupont");
    expect(redacted).toEqual({ v: 1, files: [{ position: 1, file: "documents-1.md", text: CONTRACT_REDACTED }] });
    const counts = { email: 2, phone: 2, iban: 1, card: 1, ip: 1, ssn: 1, name: 2 };
    expect(report).toEqual({
      v: 1,
      files: [{ position: 1, file: "documents-1.md", masked: counts, total: 10 }],
      masked: counts,
      distinct: { email: 1, phone: 1, iban: 1, card: 1, ip: 1, ssn: 1, name: 1 },
      names: [{ given: 1, label: "[NAME 1]", found: 2 }],
    });
  });

  it("masks an English document the same way", () => {
    const text = "Contact John Smith at john.smith@example.com or (415) 555-2671; Mr. Smith pays with 5555 5555 5555 4444 from 10.0.0.7.\n";
    const { redacted } = redactDocuments([doc(text, "documents-1.txt")], "Please also hide John Smith.");
    expect(redacted.files[0]?.text).toBe("Contact [NAME 1] at [EMAIL 1] or [PHONE 1]; Mr. [NAME 1] pays with [CARD 1] from [IP 1].\n");
  });

  it("gives the same value the same label across files, numbered by first appearance, each kind on its own", () => {
    const { redacted, report } = redactDocuments([doc(CONTRACT), doc(NOTE, "documents-2.txt")], "also hide Martin Dupont");
    expect(redacted.files.map((f) => [f.position, f.file])).toEqual([[1, "documents-1.md"], [2, "documents-2.txt"]]);
    expect(redacted.files[1]?.text).toBe("Note : rappeler [NAME 1] au [PHONE 1], ou Julie Faure ([EMAIL 2]).\n");
    expect(report.files[1]?.masked).toEqual({ ...zeroCounts(), email: 1, phone: 1, name: 1 });
    expect(report.masked).toEqual({ email: 3, phone: 3, iban: 1, card: 1, ip: 1, ssn: 1, name: 3 });
    expect(report.distinct.email).toBe(2);
    expect(report.names).toEqual([{ given: 1, label: "[NAME 1]", found: 3 }]);
  });

  it("numbers the names by their first appearance, and reports a name given but not found", () => {
    const { redacted, report } = redactDocuments([doc("Julie Faure, puis Martin Dupont, puis Julie Faure.")], "hide Martin Dupont, Julie Faure and Paul Durand");
    expect(redacted.files[0]?.text).toBe("[NAME 1], puis [NAME 2], puis [NAME 1].");
    expect(report.names).toEqual([
      { given: 1, label: "[NAME 2]", found: 1 },
      { given: 2, label: "[NAME 1]", found: 2 },
      { given: 3, label: null, found: 0 },
    ]);
  });

  it("never puts a value, a name or a word of the documents in the report", () => {
    const { report } = redactDocuments([doc(CONTRACT), doc(NOTE, "documents-2.txt")], "also hide Martin Dupont and Julie Faure");
    const json = JSON.stringify(report);
    for (const value of VALUES) expect(json).not.toContain(value);
    expect(json.toLowerCase()).not.toContain("martin");
    expect(json).not.toContain("Contrat");
  });

  it("takes any request harmlessly: without names, the result is the same as with no request", () => {
    const plain = redactDocuments([doc(CONTRACT), doc(NOTE, "documents-2.txt")], "");
    for (const request of ["Test input.", "Redact contract.md and notes.txt before I send them to the lawyer", "Caviarde les données personnelles avant envoi", "x".repeat(MAX_INSTRUCTION_CHARS)]) {
      expect(redactDocuments([doc(CONTRACT), doc(NOTE, "documents-2.txt")], request)).toEqual(plain);
    }
    // and without names, a name stays: only the patterns are masked
    expect(plain.redacted.files[0]?.text).toContain("Entre Martin Dupont ([EMAIL 1], [PHONE 1])");
  });

  it("keeps one label where two patterns overlap: the e-mail holds a name, an IBAN's digits are no phone", () => {
    const { redacted, report } = redactDocuments([doc("Martin.Dupont@example.fr et FR76 3000 6000 0112 3456 7890 189.")], "hide Martin Dupont");
    expect(redacted.files[0]?.text).toBe("[EMAIL 1] et [IBAN 1].");
    expect(report.masked).toEqual({ ...zeroCounts(), email: 1, iban: 1 });
  });

  it("leaves a document without personal data byte for byte, with its byte order mark and line ends", () => {
    const text = "﻿# Notes\r\n\r\nVersion 1.2.3.4.5 du 06/12/2026, prix 1 234,56 €, SIREN 732 829 320.\r\n Fin.";
    const { redacted, report } = redactDocuments([doc(text), doc("", "documents-2.txt")], "");
    expect(redacted.files.map((f) => f.text)).toEqual([text, ""]);
    expect(report.masked).toEqual(zeroCounts());
    expect(report.names).toEqual([]);
  });

  it("redacts 4 MB dense with values in a few seconds", () => {
    const line = (i: number) => `Client ${i}: Martin Dupont <martin${i % 500}@example.fr>, 06 12 ${String(i % 100).padStart(2, "0")} 56 78, FR76 3000 6000 0112 3456 7890 189, 4111 1111 1111 1111, 10.0.${i % 256}.1, 1 85 05 78 006 084 91. M. Dupont.\n`;
    const documents: InputDocument[] = [];
    for (let f = 0; f < 4; f++) {
      const lines: string[] = [];
      let size = 0;
      for (let i = 0; size < MAX_DOCUMENTS_BYTES / 4 - 400; i++) {
        lines.push(line(i));
        size += Buffer.byteLength(lines.at(-1) as string);
      }
      documents.push(doc(lines.join(""), `documents-${f + 1}.md`));
    }
    const started = performance.now();
    const { report } = redactDocuments(documents, "also hide Martin Dupont");
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(report.masked.name).toBeGreaterThan(20_000);
    expect(report.distinct.iban).toBe(1);
  }, 30_000);
});

describe("the limits", () => {
  it("are the manifest's and the gate config's", async () => {
    const bytes = await readManifestBytes(PACKAGE_DIR);
    const manifest = sealedManifest(bytes);
    const [documents, instruction] = manifest.tool.inputs;
    expect(documents).toMatchObject({ name: "documents", type: "files", mediaTypes: ["text/*"], maxCount: MAX_DOCUMENTS, maxTotalBytes: MAX_DOCUMENTS_BYTES });
    expect(instruction).toMatchObject({ name: "instruction", type: "text", maxLength: MAX_INSTRUCTION_CHARS });
    expect(manifest.permissions.maxInputBytes).toBe(MAX_DOCUMENTS_BYTES);
    expect(manifest.price).toBe("0.02");
    const gate = await loadGate(PACKAGE_DIR, bytes);
    expect(gate.outputs).toEqual({ redacted: { file: REDACTED_FILE, maxBytes: MAX_REDACTED_BYTES }, report: { file: REPORT_FILE, maxBytes: 65_536 } });
  });
});

describe("the command, from /in to /out", () => {
  const temps: string[] = [];
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  async function folders(): Promise<{ inDir: string; outDir: string }> {
    const root = await mkdtemp(join(tmpdir(), "pii-redact-worker-"));
    temps.push(root);
    const inDir = join(root, "in");
    const outDir = join(root, "out");
    await mkdir(inDir);
    await mkdir(outDir);
    return { inDir, outDir };
  }

  function run(inDir: string, outDir: string, args = ["--in", inDir, "--out", outDir]): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((done) => {
      execFile(process.execPath, [join(PACKAGE_DIR, "src", "cli.ts"), ...args], { env: { PATH: process.env.PATH ?? "" }, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : -1;
        done({ code, stdout, stderr });
      });
    });
  }

  it("writes /out/redacted.json and /out/report.json, in the order given, and exits 0", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "documents-1.md"), CONTRACT);
    await writeFile(join(inDir, "documents-2.txt"), NOTE);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ documents: ["documents-1.md", "documents-2.txt"], instruction: "also hide Martin Dupont", run: "0123456789abcdef0123456789abcdef" }));
    const result = await run(inDir, outDir);
    expect(result.code).toBe(0);
    expect((await readdir(outDir)).sort()).toEqual([REDACTED_FILE, REPORT_FILE]);
    const redacted = JSON.parse(await readFile(join(outDir, REDACTED_FILE), "utf8")) as RedactedFiles;
    expect(redacted.files.map((f) => [f.position, f.file])).toEqual([[1, "documents-1.md"], [2, "documents-2.txt"]]);
    expect(redacted.files[0]?.text).toBe(CONTRACT_REDACTED);
    const report = JSON.parse(await readFile(join(outDir, REPORT_FILE), "utf8")) as RedactionReport;
    expect(report.files.map((f) => f.total)).toEqual([10, 3]);
    // its own output never holds the documents' text, nor a value
    expect(result.stdout).toBe(`${REDACTED_FILE} and ${REPORT_FILE} written: 2 files, 13 values masked\n`);
    for (const value of VALUES) expect(result.stdout + result.stderr).not.toContain(value);
  });

  it("runs on the verifier's test input (a file named after the input, a short text)", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "documents.md"), "# Test input\n\nA short document written by the verifier for the network-less test run.\n");
    await writeFile(join(inDir, "job.json"), JSON.stringify({ documents: ["documents.md"], instruction: "Test input." }));
    expect((await run(inDir, outDir)).code).toBe(0);
    const redacted = JSON.parse(await readFile(join(outDir, REDACTED_FILE), "utf8")) as RedactedFiles;
    expect(redacted.files[0]?.text).toBe("# Test input\n\nA short document written by the verifier for the network-less test run.\n");
  });

  it("takes 20 documents, a missing instruction, and an empty document", async () => {
    const { inDir, outDir } = await folders();
    const names = Array.from({ length: MAX_DOCUMENTS }, (_, i) => `documents-${i + 1}.txt`);
    for (const [i, name] of names.entries()) await writeFile(join(inDir, name), i === 0 ? "" : `ligne ${i} : 06 12 34 56 ${String(i).padStart(2, "0")}\n`);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ documents: names }));
    expect((await run(inDir, outDir)).code).toBe(0);
    const report = JSON.parse(await readFile(join(outDir, REPORT_FILE), "utf8")) as RedactionReport;
    expect(report.files).toHaveLength(MAX_DOCUMENTS);
    expect(report.masked.phone).toBe(MAX_DOCUMENTS - 1);
    expect(report.distinct.phone).toBe(MAX_DOCUMENTS - 1);
  });

  it("masks any text type and gives each file back under its gate name, in order (files-<n><ext>)", async () => {
    const { inDir, outDir } = await folders();
    const files: Array<[string, string, string]> = [
      ["files-1.csv", "nom;email;téléphone\nMartin Dupont;martin.dupont@example.fr;06 12 34 56 78\n", "nom;email;téléphone\n[NAME 1];[EMAIL 1];[PHONE 1]\n"],
      ["files-2.yaml", "contact:\n  name: Julie Faure\n  ip: 10.0.0.7\n", "contact:\n  name: Julie Faure\n  ip: [IP 1]\n"],
      ["files-3.log", "2026-12-06T01:00:00Z login from 192.168.1.20 by martin.dupont@example.fr\n", "2026-12-06T01:00:00Z login from [IP 2] by [EMAIL 1]\n"],
      ["files-4.html", '<p>Contact : <a href="mailto:martin.dupont@example.fr">M. Dupont</a></p>\n', '<p>Contact : <a href="mailto:[EMAIL 1]">M. [NAME 1]</a></p>\n'],
      ["files-5.env", "CONTACT_EMAIL=julie.faure@example.org\nADMIN_PHONE=+33 6 12 34 56 78\n", "CONTACT_EMAIL=[EMAIL 2]\nADMIN_PHONE=[PHONE 1]\n"],
    ];
    for (const [name, text] of files) await writeFile(join(inDir, name), text);
    await writeFile(join(inDir, "job.json"), JSON.stringify({ documents: files.map(([name]) => name), instruction: "hide Martin Dupont" }));
    expect((await run(inDir, outDir)).code).toBe(0);
    const redacted = JSON.parse(await readFile(join(outDir, REDACTED_FILE), "utf8")) as RedactedFiles;
    expect(redacted.files).toEqual(files.map(([name, , masked], i) => ({ position: i + 1, file: name, text: masked })));
    const report = JSON.parse(await readFile(join(outDir, REPORT_FILE), "utf8")) as RedactionReport;
    expect(report.files.map((f) => f.file)).toEqual(files.map(([name]) => name));
  });

  const one = async (d: string, job: unknown, text: string | Uint8Array = "a") => {
    await writeFile(join(d, "documents-1.txt"), text);
    await writeFile(join(d, "job.json"), JSON.stringify(job));
  };
  const refusals: Array<[string, (inDir: string) => Promise<void>]> = [
    ["no job", async () => {}],
    ["a job that is not JSON", async (d) => writeFile(join(d, "job.json"), "{")],
    ["a job that is a list", async (d) => writeFile(join(d, "job.json"), "[]")],
    ["no document", async (d) => one(d, { documents: [] })],
    ["more than 20 documents", async (d) => one(d, { documents: Array.from({ length: MAX_DOCUMENTS + 1 }, () => "documents-1.txt") })],
    ["the same document twice", async (d) => one(d, { documents: ["documents-1.txt", "documents-1.txt"] })],
    ["a name outside /in", async (d) => one(d, { documents: ["../secret.txt"] })],
    ["the job itself as a document", async (d) => one(d, { documents: ["job.json"] })],
    ["a missing document", async (d) => one(d, { documents: ["documents-2.txt"] })],
    ["a link", async (d) => {
      await symlink(join(PACKAGE_DIR, "README.md"), join(d, "documents-2.txt"));
      await one(d, { documents: ["documents-2.txt"] });
    }],
    ["a folder", async (d) => {
      await mkdir(join(d, "documents-2.txt"));
      await one(d, { documents: ["documents-2.txt"] });
    }],
    ["documents over the limit in all", async (d) => {
      const half = "a ".repeat(MAX_DOCUMENTS_BYTES / 4 + 1);
      await writeFile(join(d, "documents-2.txt"), half);
      await one(d, { documents: ["documents-1.txt", "documents-2.txt"] }, half);
    }],
    ["a document that is not UTF-8", async (d) => one(d, { documents: ["documents-1.txt"] }, new Uint8Array([0x63, 0x61, 0x66, 0xe9]))],
    ["an instruction over the limit", async (d) => one(d, { documents: ["documents-1.txt"], instruction: "x".repeat(MAX_INSTRUCTION_CHARS + 1) })],
    ["an instruction that is not text", async (d) => one(d, { documents: ["documents-1.txt"], instruction: ["hide Martin Dupont"] })],
  ];

  for (const [name, prepare] of refusals) {
    it(`refuses ${name}: exit 2, nothing written`, async () => {
      const { inDir, outDir } = await folders();
      await prepare(inDir);
      const result = await run(inDir, outDir);
      expect(result.code).toBe(2);
      expect(await readdir(outDir)).toEqual([]);
    });
  }

  it("refuses a result over the output limit (control characters are escaped six bytes each): exit 2, nothing written", async () => {
    const { inDir, outDir } = await folders();
    await writeFile(join(inDir, "documents-1.txt"), "\u0001".repeat(3 * 1024 * 1024));
    await writeFile(join(inDir, "job.json"), JSON.stringify({ documents: ["documents-1.txt"] }));
    expect((await run(inDir, outDir)).code).toBe(2);
    expect(await readdir(outDir)).toEqual([]);
  });

  it("refuses bad arguments with exit 2", async () => {
    const { inDir, outDir } = await folders();
    expect((await run(inDir, outDir, ["--in", inDir])).code).toBe(2);
    expect((await run(inDir, outDir, ["--in", inDir, "--out", outDir, "--extra"])).code).toBe(2);
  });

  it("never writes over a file or through a link in /out (exit 1)", async () => {
    const { inDir, outDir } = await folders();
    await one(inDir, { documents: ["documents-1.txt"] }, "martin.dupont@example.fr");
    const target = join(inDir, "target.txt");
    await writeFile(target, "keep");
    await symlink(target, join(outDir, REDACTED_FILE));
    expect((await run(inDir, outDir)).code).toBe(1);
    expect(await readFile(target, "utf8")).toBe("keep");
  });
});
