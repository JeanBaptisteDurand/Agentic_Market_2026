/**
 * The names the person asks to hide, taken from their request (the skill's text input: the
 * agent passes the person's words, such as "also hide Martin Dupont"), then found in the
 * documents.
 *
 * From the request, in order of appearance, at most `MAX_NAMES`:
 * - every quoted phrase ("…", “…”, «…», ‘…’, '…'): as it is, in any case;
 * - every run of two capitalized words or more ("Martin Dupont", "Jean-Pierre Le Gall"), with
 *   name particles inside (de, le, van…), titles (M., Mme, Dr) and initials ("J.") left out;
 * - a single capitalized word only right after a word that asks to hide names ("hide Dupont",
 *   "mask the names Dupont, Durand and ACME", "cache aussi Dupont"), through a list joined by
 *   commas, "and", "et".
 * Common words (articles, pronouns, verbs of the request, days, months…) are never names, so an
 * ordinary request ("Redact contract.md before I send it") gives none, and nothing changes.
 *
 * In the documents (case and accents ignored, any spaces, hyphens, apostrophes or line breaks
 * between the words): each name whole; a two-word name also in reverse order ("DUPONT Martin");
 * and each word of a person's name (two or three words, 3 letters or more, not a common word)
 * alone when it is written with a capital ("M. Dupont" → "M. [NAME 1]"). Every form of one name
 * gets that name's label; a word shared by two names gets the label of the first one.
 */
import type { Span } from "./detect.ts";
import { foldText, foldWord } from "./fold.ts";

/** The most names taken from one request. */
export const MAX_NAMES = 20;
/** The most words of a name (a longer run of capitalized words is not taken). */
export const MAX_NAME_WORDS = 6;
/** The shortest word of a name hidden alone. */
export const MIN_PART_LETTERS = 3;

const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/).filter((w) => w !== ""));

/** Words that ask to hide names (folded). A single capitalized word counts as a name right after one. */
const ASKS = words(`
  hide mask conceal anonymize anonymise pseudonymize pseudonymise name names
  cacher cachez cache masquer masquez masque anonymiser anonymisez pseudonymiser caviarder caviardez caviarde nom noms
`);

/** Words allowed between such a word and the names ("hide the names of", "masque aussi le nom de"). */
const FILLERS = words(`
  the a an of also too as well all both following these those this that person persons people named called
  le la les l un une de du des d aussi egalement suivant suivants suivante suivantes personne personnes nomme nommee appele appelee
`);

/** Words that join a list of names. */
const JOINS = words("and or et ou");

/** Particles inside a name: kept in the whole name, never hidden alone. */
const PARTICLES = words("de du des d le la l van von der den ter ten di da do dos das del della dei bin ben ibn al el y e zu af av st ste saint sainte");

/** Titles before a name: left out of it, never hidden. */
const TITLES = words("m mr mrs ms miss mx dr pr prof me mme mmes mlle mlles mm monsieur madame mademoiselle maitre sir messieurs mesdames");

/** Common words (folded): never a name, never hidden alone. English and French. */
export const COMMON_WORDS = words(`
  the a an and or but nor so yet if then than else also too as at by for from in into of on onto off out over under up down to with
  without within about above after again against all any are am be been being both each few more most other others some such only own same
  very can could will would shall may might must should do does did done doing have has had having is was were it its itself i me my mine
  myself we us our ours you your yours he him his she her hers they them their theirs this that these those who whom whose which what when
  where why how here there not no yes ok okay please thanks thank hello hi hey dear regards best sincerely cheers redact redacted redaction
  hide mask conceal anonymize anonymise pseudonymize pseudonymise remove delete replace blank keep find check make sure see send share give
  before after while until because just now today tomorrow yesterday name names named called file files document documents doc docs text
  texts page pages contract contracts report reports note notes data info information personal person persons people client clients
  customer customers user users email emails mail phone phones number numbers iban ibans card cards credit address addresses ip ips ssn
  social security french english new old first last next every everything nothing something anything following well
  monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december
  le la les l un une des du de d et ou mais donc ni car si alors aussi egalement avec sans pour par dans sur sous chez entre vers avant apres
  pendant sauf merci svp stp bonjour salut cher chere chers cheres ce cet cette ces ceci cela ca mon ma mes ton ta tes son sa ses notre nos
  votre vos leur leurs je j tu il elle on nous vous ils elles moi toi lui eux qui que quoi dont quand comment pourquoi ici voici voila ne pas
  non oui tout tous toute toutes chaque autre autres meme memes nom noms prenom prenoms fichier fichiers texte textes contrat contrats rapport
  rapports donnees donnee informations personnel personnelle personnelles personnels prive privee personne personnes cliente clientes
  utilisateur utilisateurs adresse courriel courriels mails telephone telephones numero numeros carte banque bancaire securite sociale
  caviarder caviardez caviarde cacher cachez cache masquer masquez masque anonymiser anonymisez anonymise pseudonymiser supprimer supprimez retirer
  retirez effacer effacez enlever enlevez remplacer garder envoyer partager aujourd hui demain hier lundi mardi mercredi jeudi vendredi samedi
  dimanche janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre nouveau nouvelle premier premiere dernier
  derniere suivant suivante suivants suivantes nomme nommee appele appelee
  m mr mrs ms miss mx dr pr prof mme mmes mlle mlles mm monsieur madame mademoiselle maitre sir messieurs mesdames
`);

/** A name to hide: its folded words, in order, and how many of them are not particles. */
export type Name = { words: string[]; core: number };

/** A capitalized word: its first letter (after any particle glued with an apostrophe or hyphen) is upper case. */
function capitalized(word: string): boolean {
  for (const part of word.split(/['’-]/)) {
    if (part === "") continue;
    if (PARTICLES.has(foldWord(part)) && /^\p{Ll}/u.test(part)) continue;
    return /^[\p{Lu}\p{Lt}]/u.test(part);
  }
  return false;
}

/** The folded words of a phrase (letters and digits), split at anything else. */
function phraseWords(text: string): string[] {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? []).map(foldWord);
}

function nameOf(folded: string[]): Name | null {
  const kept = folded.filter((w) => w !== "");
  const core = kept.filter((w) => !PARTICLES.has(w)).length;
  if (core === 0 || kept.length > MAX_NAME_WORDS) return null;
  return { words: kept, core };
}

/** Quoted phrases: double quotes of any style, and single quotes that are not apostrophes. */
const QUOTED = /"([^"\n]{1,80})"|“([^”\n]{1,80})”|«\s*([^»\n]{1,80}?)\s*»|‘([^’\n]{1,80})’|(?<![\p{L}\p{N}])'([^'\n]{1,80})'(?![\p{L}\p{N}])/gu;

/** The tokens of a request: a file name ("notes.md"), a word, a sentence end, any other character, spaces. */
const TOKEN = /(?<file>[\p{L}\p{N}_~/\\-]*[\p{L}\p{N}_-]\.[\p{L}\p{N}]{1,8}(?![\p{L}\p{N}]))|(?<word>\p{L}[\p{L}\p{M}]*(?:['’-]\p{L}[\p{L}\p{M}]*)*)|(?<end>[.!?\n\r]+)|(?<other>\S)|\s+/gu;

/**
 * The names a request asks to hide, in order of appearance, without repeats, at most `MAX_NAMES`.
 * Any text is a valid request: one without a name gives an empty list.
 */
export function namesFromRequest(request: string): Name[] {
  const found: Array<{ at: number; name: Name }> = [];
  // 1. Quoted phrases, then the rest of the request with them blanked out (a list break).
  let rest = "";
  let last = 0;
  for (const m of request.matchAll(QUOTED)) {
    const inner = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "";
    const name = nameOf(phraseWords(inner));
    if (name !== null) found.push({ at: m.index, name });
    rest += `${request.slice(last, m.index)}${" ".repeat(Math.max(0, m[0].length - 1))},`;
    last = m.index + m[0].length;
  }
  rest += request.slice(last);

  // 2. Runs of capitalized words, and single ones right after a word that asks to hide names.
  let run: Array<{ word: string; particle: boolean }> = [];
  let runAt = 0;
  let listOpen = false;
  let lastWord = "";
  const close = () => {
    while (run.length > 0 && (run.at(-1) as { particle: boolean }).particle) run.pop();
    while (run.length > 0 && (run[0] as { particle: boolean; word: string }).particle && !capitalized((run[0] as { word: string }).word)) run.shift();
    const capitals = run.filter((w) => !w.particle).length;
    if (capitals >= 2 || (capitals === 1 && listOpen)) {
      const name = nameOf(run.flatMap((w) => phraseWords(w.word)));
      if (name !== null) found.push({ at: runAt, name });
    }
    run = [];
  };
  for (const m of rest.matchAll(TOKEN)) {
    const groups = m.groups as Record<string, string | undefined>;
    if (groups["word"] !== undefined) {
      const word = groups["word"];
      const folded = foldWord(word);
      lastWord = folded;
      if (run.length > 0 && PARTICLES.has(folded)) {
        // inside a name: "Charles de Gaulle", "Jean Le Gall"
        run.push({ word, particle: true });
      } else if (ASKS.has(folded)) {
        close();
        listOpen = true;
      } else if (TITLES.has(folded)) {
        close();
      } else if (folded.length === 1 && capitalized(word)) {
        // an initial ("J. Dupont", "John F. Kennedy"): left out, the run goes on
      } else if (run.length === 0 && PARTICLES.has(folded) && capitalized(word)) {
        run.push({ word, particle: true });
        runAt = m.index;
      } else if (COMMON_WORDS.has(folded)) {
        close();
        if (!FILLERS.has(folded) && !JOINS.has(folded)) listOpen = false;
      } else if (capitalized(word)) {
        if (run.length === 0) runAt = m.index;
        run.push({ word, particle: false });
      } else {
        close();
        listOpen = false;
      }
    } else if (groups["end"] !== undefined) {
      // a dot after a title or an initial ("M. Dupont", "J. Dupont") does not end the sentence
      if (groups["end"] === "." && (TITLES.has(lastWord) || lastWord.length === 1)) continue;
      close();
      listOpen = false;
      lastWord = "";
    } else if (groups["file"] !== undefined || groups["other"] !== undefined) {
      close();
      lastWord = "";
    }
  }
  close();

  const names: Name[] = [];
  const seen = new Set<string>();
  for (const { name } of found.sort((a, b) => a.at - b.at)) {
    const id = name.words.join(" ");
    if (seen.has(id)) continue;
    seen.add(id);
    names.push(name);
    if (names.length === MAX_NAMES) break;
  }
  return names;
}

/** Spaces (any), hyphens and apostrophes between the words of a name in a document. */
const BETWEEN = "[\\s'\\u2019\\u2010\\u2011-]{1,16}";
const BETWEEN_RUN = /[\s'’‐‑-]+/gu;

type Form = { person: number; alone: boolean };

/** The forms searched for each name: whole, reversed (two words), and its words alone (see the file's comment). */
export function nameForms(names: readonly Name[]): Map<string, Form> {
  const forms = new Map<string, Form>();
  names.forEach((name, person) => {
    if (!forms.has(name.words.join(" "))) forms.set(name.words.join(" "), { person, alone: false });
  });
  names.forEach((name, person) => {
    const reversed = name.words.length === 2 && name.core === 2 ? `${name.words[1]} ${name.words[0]}` : null;
    if (reversed !== null && !forms.has(reversed)) forms.set(reversed, { person, alone: false });
  });
  names.forEach((name, person) => {
    if (name.core < 2 || name.core > 3) return;
    for (const word of name.words) {
      if (PARTICLES.has(word) || COMMON_WORDS.has(word) || Array.from(word).length < MIN_PART_LETTERS || forms.has(word)) continue;
      forms.set(word, { person, alone: true });
    }
  });
  return forms;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/**
 * The spans of the names in a text, labelled by person (`value` is the person's index in `names`).
 * A word alone counts only when its first letter is a capital in the text.
 */
export function findNames(text: string, names: readonly Name[]): Span[] {
  if (names.length === 0 || text === "") return [];
  const forms = nameForms(names);
  const alternatives = [...forms.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)).map((form) => form.split(" ").map(escapeRegExp).join(BETWEEN));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}])`, "gu");
  const folded = foldText(text);
  const spans: Span[] = [];
  for (const m of folded.text.matchAll(pattern)) {
    const form = forms.get(m[0].replace(BETWEEN_RUN, " "));
    if (form === undefined) continue;
    const start = folded.starts[m.index] as number;
    const end = folded.starts[m.index + m[0].length] as number;
    if (form.alone && !/^[\p{Lu}\p{Lt}]/u.test(text.slice(start, start + 2))) continue;
    spans.push({ start, end, kind: "name", value: String(form.person) });
  }
  return spans;
}
