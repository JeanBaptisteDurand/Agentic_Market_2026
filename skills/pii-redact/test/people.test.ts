/**
 * The names (src/people.ts): which ones a request gives (any text must be a valid request, and an
 * ordinary one gives none), and where they are found in a document.
 */
import { describe, expect, it } from "vitest";
import { foldText, foldWord } from "../src/fold.ts";
import { findNames, MAX_NAMES, nameForms, namesFromRequest, type Name } from "../src/people.ts";

const given = (request: string) => namesFromRequest(request).map((n) => n.words.join(" "));

/** Each name found: its text in the document and the person (index of the name given). */
function found(text: string, request: string): Array<[string, number]> {
  return findNames(text, namesFromRequest(request)).map((s) => [text.slice(s.start, s.end), Number(s.value)]);
}

describe("the names a request gives", () => {
  const cases: Array<[string, string[]]> = [
    ["also hide Martin Dupont", ["martin dupont"]],
    ["Also hide Dupont.", ["dupont"]],
    ["hide the names Dupont, Durand and Lefèvre", ["dupont", "durand", "lefevre"]],
    ["Masque aussi Jean-Pierre Le Gall et Sophie Durand", ["jean pierre le gall", "sophie durand"]],
    ["cache le nom Dupont", ["dupont"]],
    ["Hide M. Dupont and Dr. Julie Martin", ["dupont", "julie martin"]],
    ["Hide: Dupont; Durand", ["dupont", "durand"]],
    ["Martin Dupont, Julie Martin", ["martin dupont", "julie martin"]],
    ["ALSO HIDE MARTIN DUPONT", ["martin dupont"]],
    ["Hide Charles de Gaulle and John F. Kennedy", ["charles de gaulle", "john kennedy"]],
    ["Hide Patrick O’Brien and Charles d’Artagnan", ["patrick o brien", "charles d artagnan"]],
    ["hide Dupont before Monday", ["dupont"]],
    [`hide "ACME Corp" and 'Bob', also «Hélène Faure» and “x”`, ["acme corp", "bob", "helene faure", "x"]],
    ["also hide Martin Dupont and Martin Dupont, MARTIN DUPONT", ["martin dupont"]],
  ];
  for (const [request, names] of cases) {
    it(`${JSON.stringify(request)} gives ${JSON.stringify(names)}`, () => {
      expect(given(request)).toEqual(names);
    });
  }

  it("an ordinary request gives no name: nothing changes in the documents", () => {
    for (const request of [
      "",
      "Test input.",
      "Redact contract.md and notes.txt before I send them to the lawyer",
      "Redact Budget.md",
      "Please redact the personal data in contract.md",
      "Mask the personal data before I send it to Paul",
      "Redact this file. Then send it to Lyon.",
      "Caviarde les données personnelles de contrat.md avant envoi",
      "also hide martin dupont",
      "{}[]()<>!?.,;:@#$%^&*~`|\\/\"'0123456789",
    ]) {
      expect(given(request), request).toEqual([]);
    }
  });

  it("takes at most MAX_NAMES names, in their order", () => {
    const request = `hide ${Array.from({ length: 30 }, (_, i) => `"Name${i}"`).join(", ")}`;
    const names = given(request);
    expect(names).toHaveLength(MAX_NAMES);
    expect(names[0]).toBe("name0");
    expect(names.at(-1)).toBe(`name${MAX_NAMES - 1}`);
  });

  it("does not take a run of more than six capitalized words (a title, not a name)", () => {
    expect(given("Hide Quick Brown Foxes Jumping Lazy Dogs Daily")).toEqual([]);
  });
});

describe("folding", () => {
  it("lower case, no accents, the same for composed and decomposed text, mapped back to the original", () => {
    expect(foldWord("HÉLÈNE Lefèvre")).toBe("helene lefevre");
    const original = "Hélène et Héléne";
    const folded = foldText(original);
    expect(folded.text).toBe("helene et helene");
    const second = folded.text.lastIndexOf("helene");
    expect(original.slice(folded.starts[second], folded.starts[second + "helene".length])).toBe("Héléne");
  });
});

describe("the names in a document", () => {
  it("finds a name whole in any case, accents, spacing or line break, and in reverse order", () => {
    const text = "Martin Dupont, MARTIN DUPONT, martin  dupont, Martin\nDupont, Martin-Dupont, DUPONT Martin.";
    expect(found(text, "hide Martin Dupont")).toEqual([
      ["Martin Dupont", 0],
      ["MARTIN DUPONT", 0],
      ["martin  dupont", 0],
      ["Martin\nDupont", 0],
      ["Martin-Dupont", 0],
      ["DUPONT Martin", 0],
    ]);
    expect(found("Hélène Faure et HELENE FAURE", "hide Helene Faure")).toEqual([["Hélène Faure", 0], ["HELENE FAURE", 0]]);
    expect(found("Hélène Faure a signé", "hide Hélène Faure")).toEqual([["Hélène Faure", 0]]);
  });

  it("finds a word of a person's name alone only when it is written with a capital", () => {
    const text = "M. Dupont a signé. Bonjour Martin, le martin-pêcheur et le dupont-levis. Saint-Martin.";
    expect(found(text, "hide Martin Dupont")).toEqual([["Dupont", 0], ["Martin", 0], ["Martin", 0]]);
  });

  it("keeps particles inside the name and never hides them alone", () => {
    const text = "Charles de Gaulle, le général de Gaulle, M. d'Artagnan, la Fontaine de Jean Le Gall et M. Le Gall.";
    expect(found(text, "hide Charles de Gaulle, Charles d'Artagnan and Jean Le Gall")).toEqual([
      ["Charles de Gaulle", 0],
      ["Gaulle", 0],
      ["Artagnan", 1],
      ["Jean Le Gall", 2],
      ["Gall", 2],
    ]);
  });

  it("does not cut a word: a name is found only between word boundaries", () => {
    expect(found("Dupontel, Martinez, ADupont, Dupont2", "hide Martin Dupont")).toEqual([]);
  });

  it("a word shared by two names gets the label of the first one; a name given whole is never a part", () => {
    expect(found("Julie Martin et Martin Dupont, puis Martin seul.", "hide Martin Dupont and Julie Martin")).toEqual([
      ["Julie Martin", 1],
      ["Martin Dupont", 0],
      ["Martin", 0],
    ]);
    const names: Name[] = namesFromRequest(`hide "Martin" and Julie Martin`);
    expect(nameForms(names).get("martin")).toEqual({ person: 0, alone: false });
    expect(found("martin, MARTIN et Julie Martin", `hide "Martin" and Julie Martin`)).toEqual([["martin", 0], ["MARTIN", 0], ["Julie Martin", 1]]);
  });

  it("hides words alone only for a person's name of two or three words, of 3 letters or more, and not a common word", () => {
    const forms = nameForms(namesFromRequest(`hide Wei Li, "ACME Global Trade Services Europe" and "The Smith"`));
    expect(forms.get("wei li")).toEqual({ person: 0, alone: false });
    expect(forms.get("wei")).toEqual({ person: 0, alone: true });
    expect(forms.has("li")).toBe(false);
    expect(forms.has("acme")).toBe(false);
    expect(forms.get("smith")).toEqual({ person: 2, alone: true });
    expect(forms.has("the")).toBe(false);
  });

  it("finds nothing without names, and scans a long text in linear time", () => {
    expect(findNames("Martin Dupont", [])).toEqual([]);
    const long = "Bonjour Martin Dupont, ".repeat(100_000) + "x".repeat(1_000_000) + " ".repeat(100_000);
    const started = performance.now();
    expect(findNames(long, namesFromRequest("hide Martin Dupont and Hélène Faure"))).toHaveLength(100_000);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
