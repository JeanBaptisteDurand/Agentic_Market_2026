# The sealed skill `pii-redact`

Masks the personal data of text documents before they are shared or given to an AI, without
showing them to anyone: the files go from the person's computer to a sealed machine with no
network, and only the masked copies come back. Made from the sealed skill template
(`skills/_template`), with the generic driver (`single`). Price: 0.02 USDC per call.

This page is for the people who review the package, never for the user's agent (it reads only the
manifest's summary, filtered, in the `SKILL.md` we generate). The path, the rules and what the
creator earns: [`docs/creators.md`](../../docs/creators.md).

## What it masks

| Kind | Label | Found when | Checked by |
|---|---|---|---|
| e-mail address | `[EMAIL n]` | `name@domain.tld`, international letters too | — |
| phone number | `[PHONE n]` | French (`06 12 34 56 78`, `06.12.34.56.78`, `0612345678`, `+33 6…`, `+33 (0)6…`, `0033 6…`), North American (`(415) 555-2671`, `415-555-2671`), any number written with `+` and a country code (8 to 15 digits) | the format |
| IBAN | `[IBAN n]` | compact or in groups, any case | the country's length and the mod-97 check |
| payment card | `[CARD n]` | 13 to 19 digits, compact or with spaces or hyphens | the Luhn sum and a card scheme's first digits and length (Visa, Mastercard, Amex, Discover, Diners, JCB, UnionPay, Maestro) |
| IPv4 address | `[IP n]` | four octets of 0 to 255 (a port or a prefix length stays) | the octets |
| French social security number (NIR) | `[SSN n]` | 15 characters with or without separators, Corsica (2A, 2B) included | the key (97 less the number mod 97) |
| a name the person gives | `[NAME n]` | see below | — |

**The same value always gets the same label**, across all the files of one call, numbered in order
of first appearance (file 1 first): `06 12 34 56 78` and `+33 6 12 34 56 78` are both `[PHONE 1]`,
`Martin.Dupont@Example.fr` and `martin.dupont@example.fr` both `[EMAIL 1]`. Where two patterns
overlap, one label is kept (an e-mail holding a name stays one e-mail; the digits of an IBAN are
never a phone number).

**Names** come from the text input (the person's request, which `skill_run` passes as
`instruction`), in order, 20 at most:
- every quoted phrase (`"ACME Corp"`, `“…”`, `«…»`, `'…'`), as it is;
- every run of two capitalized words or more (`Martin Dupont`, `Jean-Pierre Le Gall`), with name
  particles inside (de, le, van…), titles (M., Mme, Dr) and initials (`J.`) left out;
- a single capitalized word only right after a word that asks to hide names: `hide Dupont`,
  `mask the names Dupont, Durand and Lefèvre`, `cache aussi Dupont`.

Common words (articles, pronouns, the verbs of a request, days, months; English and French) are
never names, so an ordinary request (`Redact contract.md before I send it to the lawyer`) gives
none and changes nothing. In the documents, each name is found whole (case and accents ignored,
any spaces, hyphens or line breaks between its words), a two-word name also in reverse order
(`DUPONT Martin`), and each word of a person's name (two or three words, 3 letters or more, not a
common word) alone **when it is written with a capital** (`M. Dupont` → `M. [NAME 1]`,
`Bonjour Martin` → `Bonjour [NAME 1]`). Every form of a name gets its label; a word shared by two
names gets the first one's.

## Inputs and outputs

| In the manifest | The agent sees | What it is |
|---|---|---|
| `documents` (files, `text/*`) | `file_1` | 1 to 20 text files of any `text/*` type the gate and `skill_run` know (`.txt`, `.md` and `.vtt` on 6/12; CSV, YAML, HTML, XML, logs, code… as their table grows), UTF-8, 4 MiB in all |
| `instruction` (text) | `text_1` (`instruction` of `skill_run`) | the person's request, 500 characters at most; may be empty |
| `redacted` → `redacted.json` | `output_1` → `pii-redact-output_1.json` | the masked documents, in the order given, each under its input's gate name |
| `report` → `report.json` | `output_2` → `pii-redact-output_2.json` | the counts; never a value or a name |

A skill returns a fixed list of output files, and the gate never gives the worker the caller's file
names: it writes each file in `/in` under its own name (`<input>-<n><ext>` on 6/12, so
`documents-1.md`; `files-<n><ext>` once the gate names them so), `n` its position in `files` and
the extension from its media type. The worker takes the names `job.json` gives and returns every
masked file in `redacted.json` under **the same gate name** (`file`) with its position: the CLI
(or the person's agent) maps each name back to the real path it sent (`notes.md` →
`notes.redacted.md`).

## Example

`skill_run { id: "pii-redact", files: ["contrat.md"], instruction: "also hide Martin Dupont" }`
with `contrat.md`:

```
Entre Martin Dupont (martin.dupont@example.fr, 06 12 34 56 78) et la société ACME.
IBAN : FR76 3000 6000 0112 3456 7890 189
Carte : 4111 1111 1111 1111, expiration 12/27
Numéro de sécurité sociale : 1 85 05 78 006 084 91
Serveur : 192.168.1.20
M. Dupont signera le contrat. Contact : MARTIN.DUPONT@EXAMPLE.FR ou +33 6 12 34 56 78.
```

`pii-redact-output_1.json` (`redacted.json`):

```json
{ "v": 1, "files": [{ "position": 1, "file": "documents-1.md",
  "text": "Entre [NAME 1] ([EMAIL 1], [PHONE 1]) et la société ACME.\nIBAN : [IBAN 1]\nCarte : [CARD 1], expiration 12/27\nNuméro de sécurité sociale : [SSN 1]\nServeur : [IP 1]\nM. [NAME 1] signera le contrat. Contact : [EMAIL 1] ou [PHONE 1].\n" }] }
```

`pii-redact-output_2.json` (`report.json`): the labels written per file and in all, the distinct
values, and for each name given its label and how often it was found (never the name):

```json
{ "v": 1,
  "files": [{ "position": 1, "file": "documents-1.md",
              "masked": { "email": 2, "phone": 2, "iban": 1, "card": 1, "ip": 1, "ssn": 1, "name": 2 }, "total": 10 }],
  "masked": { "email": 2, "phone": 2, "iban": 1, "card": 1, "ip": 1, "ssn": 1, "name": 2 },
  "distinct": { "email": 1, "phone": 1, "iban": 1, "card": 1, "ip": 1, "ssn": 1, "name": 1 },
  "names": [{ "given": 1, "label": "[NAME 1]", "found": 2 }] }
```

## Limits (said plainly)

- **It finds what it is built to find, nothing more**: no postal address, date of birth, IPv6
  address, licence plate or account login; no name the person did not give; phone numbers in
  national formats other than French and North American only when written with `+`; IBANs of the
  countries of the IBAN registry; a social security number only with its key.
- **Names need capitals or quotes in the request** (`hide martin dupont` gives none; write
  `hide Martin Dupont` or `hide "martin dupont"`). A capitalized place in a request with two
  words or more (`send it to New York`) is taken as a name, and hidden.
- **It can mask too much**, never on purpose: a word of a given name wherever it is capitalized
  (`Saint-Martin` → `Saint-[NAME 1]`, and another person named Martin); a version number that
  is also a valid IPv4 address (`1.2.3.4`); a 10-digit number starting with 0 (read as a French
  phone number). The report's counts show what was masked.
- **Text only, UTF-8 only**: another encoding (a CSV saved as Windows-1252, a UTF-16 file) is
  refused (exit 2, the call is not charged), as is a result over 16 MiB (only possible with control
  characters, which JSON writes six bytes each). In CSV exports and logs, a long number that
  passes Luhn with a card's first digits is masked as a card.
- Masking is not anonymisation: the rest of the text can still say who someone is.

## Commands

```sh
pnpm --filter @am/skill-pii-redact test          # offline: the logic and the checks of the verifier, skill_add and the machine
node services/verifier/src/cli.ts skills/pii-redact --dry-run --out /tmp/verify-reports   # with Docker
```

Try the worker on your machine:

```sh
mkdir -p /tmp/in /tmp/out && printf 'Martin Dupont, martin.dupont@example.fr, 06 12 34 56 78\n' > /tmp/in/documents-1.txt
echo '{"documents": ["documents-1.txt"], "instruction": "also hide Martin Dupont"}' > /tmp/in/job.json
node skills/pii-redact/src/cli.ts --in /tmp/in --out /tmp/out && cat /tmp/out/redacted.json /tmp/out/report.json
```

Only `package.json` and `src/` reach the worker image (`.dockerignore`, and the `COPY` lines of
the `Dockerfile`, always under `/app`): add a line to both for any other file the worker reads.
