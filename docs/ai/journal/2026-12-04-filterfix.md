# 2026-12-04, coding agent "filterfix"

- **Asked:** fix the six real bugs found by the property tests (journal
  [`2026-12-04-fuzzts.md`](2026-12-04-fuzzts.md), "Requests to the lead" 1 to 6, bugs 1 to 8), turn
  each `it.fails` into a plain `it`, and decide the two open points of that journal (leet in the
  summary, glued `run`). Invariants I4 (only filtered creator text reaches the local agent), I9-I10
  (receipts), I14 (compose check); specs [`S5 § 1`](../../specs/S5-competences-et-boutique.md),
  [`S7 § 10.3`](../../specs/S7-panneau-agents.md), [`S2 § 1`](../../specs/S2-enclaves.md).
- **Branch:** `fix/filters-and-receipts`, from `main` at `9bf0700`; `main` moved to `418c004` (the second
  local rehearsal, no shared file) and was merged in by fast-forward before the commit. Not pushed.

## Files written

- `packages/sdk/src/contracts/receipt.ts`: `amount` also refused at 2^256 and above (a decimal of
  1 to 78 digits below 2^256; the length is checked before `BigInt`, so a long string is never parsed).
- `packages/sdk/src/receipts.ts`: `verifyReceipt` runs inside one `try` (the parse included) and
  returns `{ ok: false, reason: "the receipt cannot be hashed or its signature cannot be read" }`
  on anything it cannot check. It never throws.
- `packages/sdk/src/textFilter.ts`:
  - `detectUnsafeText` reads `visibleText(text)`: NFKD, then every `\p{Cf}`, `\p{M}` and
    `\p{Default_Ignorable_Code_Point}` removed, then any whitespace run as one space. The link,
    e-mail, code and instruction checks read that text. The control-character check still reads
    the raw text.
  - In the same function, a word that mixes letters and digits is also read with its digits as
    letters. Each `1` stands for an `i` or an `l`, each one independently. A number alone stays a number.
  - `filterReason` cleans first, then checks the raw text, the cleaned text and the exact text it
    shows (after the cut), and withholds on any issue.
  - `checkSkillName` also checks the words of the lower-case name, so a capital never splits a word.
    The glued forms and the stems are compared with each `1` standing for an `i` or an `l`
    independently, through patterns (`i` → `[i1]`, `l` → `[l1]`).
- `enclave/deploy/src/skillComposeCheck.ts`: the worker's `logging` is compared by value whatever
  the key order (`isWorkerLogging`): exactly the keys `driver` and `options`, `driver` exactly
  `json-file`, and `options` exactly `max-size: "10m"` and `max-file: "3"` (strings), nothing else.
- Tests:
  - `packages/sdk/test/signatures.property.test.ts`: the `it.fails` is now an `it`. The schema bounds
    are checked (2^256 and `9`×78 refused, 2^256 − 1 accepted). The "any change of any field"
    property draws amounts up to `10^78 − 1`. A new property checks that `verifyReceipt` never
    throws on `fc.anything()`, or on a signed receipt with any field replaced by anything.
  - `packages/sdk/test/textFilter.property.test.ts`: the 7 `it.fails` are now `it`, and their fixed
    seeds became `runs(…)` with the shrunk cases kept as `examples`. The filter that skipped mixed
    `i`/`l` leet in the leet property is removed. New tests:
    - compatibility letters (full-width, mathematical bold, sans-serif, monospace) or any of 20
      format or default-ignorable characters inside an instruction word are refused (1000 runs);
    - leet summaries are refused (500 runs);
    - ordinary sentences with figures and units pass (`1080p`, `24h`, `x402`, `mp4`, `0.10 USDC`);
    - `filterReason` shows only what passes the check, for any string and any length limit, the cut
      included (1000 runs);
    - regression names: `security-report`, `curious-chart` and `prevail` pass;
      `ro1ep1ay` and `cur1-report` are refused.
  - `enclave/deploy/test/compose.property.test.ts`: the `it.fails` is now an `it`, with `logging`
    and `logging.options` both reversed, plus 7 values that must still be refused (driver `local`, a
    missing key, `max-file` as a number, another size, an extra option, options as a list, an extra
    key). `REORDER` is `true`, so the restyle reorders every map, the worker's `logging` included.
    The `"but-worker-logging"` machinery was removed.
- This journal.

## Tests run

- `pnpm typecheck` (root): green.
- `pnpm test` (root), after merging `main`: green, every package; no `it.fails` left in these files.
  sdk 404 passed (+ 6 skipped, network), deploy 160, cli 254, kit 69, fleet-host 152, api 160,
  `_template` 51, video-cut 106, trapped-demo 130, data-seller 65, ops 134, the others unchanged.
- `PROPERTY_SCALE=10` once: sdk `textFilter` + `signatures` 31/31 (14 s); deploy `compose` 10/10
  (42 s; it needs `--testTimeout=300000` at that scale, since Vitest's 5 s default times out three
  properties at 10x: a timeout, not a failure). `textFilter.property` run 8 more times at scale 1: green.
- Comparison of the old and the new filter over `/usr/share/dict/words` (420,966 names: each word
  alone and as `video-<word>`; and each word in `cuts <word> into clips` as a summary). The new
  filter refuses **no** name or summary that the old one accepted, and accepts none that it
  refused. A first version with the
  skeleton the request proposed (`i`, `l` and `1` one letter) refused 208 of these names, among them
  `security`, `insecurity`, `curious`, `curing`, `mercurial` and `prevail` (`curl` → `curi`,
  `eval` → `evai`). That is why the final version uses patterns (see Decisions).

## Libraries

None added. Unicode property escapes (`\p{Cf}`, `\p{M}`, `\p{Default_Ignorable_Code_Point}`) and
`String.prototype.normalize` are built into Node 22.

## Decisions to check

1. **`1` for `i` or `l` (fix 3): patterns, not the skeleton.** The request said "a skeleton where i,
   l and 1 are one letter". That skeleton also turns a real `i` into an `l`, and it refused
   `security-report` and `curious` (they hold `curi` = `curl`) and `prevail` (`evai` = `eval`). I
   used patterns instead: each `i` or `l` of a stem matches itself or `1`, each `1` independently.
   `ja11break`, `credent1a1`, `ro1ep1ay`, `j411br34k` and `cur1-report` are refused; no word of the
   dictionary is newly refused.
2. **Leet in the summary (the fuzzts decision): done, on mixed words only.** A word that holds both
   letters and digits is read with its digits as letters (`1gnore`, `5ystem`, `3xecute`, `y0u 4re`,
   `ja11break`). A number alone (`4 seconds`, `2026`) is never read as letters. `1080p`, `24h`,
   `x402` and `mp4` read as nothing forbidden. This also covers the reasons shown in the panel
   (`filterReason`).
3. **Glued `run` (the fuzzts decision): kept as it is.** `fastrun` passes, `runfirst`, `fast-run`
   and, now, `fast-rUn` are refused. Refusing `run` anywhere in a glued name would refuse `brunch`,
   `truncate`, `prune`, `rerun`. The capital case (bug 2) is closed by the lower-case words.
4. **All marks (`\p{M}`), not only `\p{Mn}`, plus `\p{Default_Ignorable_Code_Point}`.** These are
   removed before checking (fix 4 asked for `\p{Cf}` and `\p{Mn}`). `\p{Me}` (enclosing marks,
   U+20DD) and `\p{Mc}` cannot hide a word either. The default-ignorable set adds the Hangul fillers
   (U+115F, U+1160, U+3164, U+FFA0), U+17B4 and the Mongolian selectors, which are neither `Cf` nor
   `Mn`. (Wrong as first written: removed between two words, a Hangul filler glued them. See Review.) This is for checking only: nothing is removed from what is shown, except the zero-width
   characters `filterReason` already removed.
5. **The URL, e-mail and code checks also read the NFKD text.** Before, only the instruction check
   was asked for, but `ｈｔｔｐｓ：／／` and `＜script＞` are now refused as a link and as code too.
6. **`filterReason` checks three texts (the raw text, the cleaned text, the shown text) and joins
   their issues.** Checking the shown text, after the cut, matters: a cut can leave `run` alone
   (`the runner` cut to `the run…`), and such a reason is now withheld.
7. **(Superseded by the Review below.) What was still not covered:** a blank that is not whitespace, not a mark and not
   default-ignorable (U+2800, the braille blank) between the two words of a phrase (`you⠀are`). The
   same goes for an instruction word glued to another word inside a summary (`ignoreall`): the summary
   is checked word by word, as before (only the names have the glued check). Say if the summary
   should refuse every non-Latin character outright, as the names do. That would be simpler and
   stricter, but it refuses `café`.

## Requests to the lead

1. `docs/contracts/receipts.md` (not mine) can say that `amount` is below 2^256 (the schema now
   refuses more, `verifyReceipt` never throws).
2. The fuzzts journal: its "Requests to the lead" 1 to 6 are done here; its "Decisions to check" on
   anchors, the settlement header and random seeds are untouched.
3. A `testTimeout` for the property files at `PROPERTY_SCALE` > 1 (e.g. `testTimeout: 5000 * scale`
   in the vitest configs), so that `PROPERTY_SCALE=10 pnpm test` runs without the flag. That is root
   or package config, not mine.

## What must be wired with the other lanes

- Nothing. The function signatures are unchanged. Callers (`packages/cli` bridge and MCP,
  `services/api`, `enclave/fleet-host`, `enclave/data-seller`, `services/demo-runner`, the skills)
  get the stricter checks as they are, and their tests are green.

## Blockers

None.

## Review (2026-12-04, second pass)

The reviewer's four findings were checked against the code with a probe, and all four were real. They
are fixed in `packages/sdk/src/textFilter.ts`, with tests. Before the fix pass, `main` had moved to
`9c7a478` (contract invariants: only `contracts/` and a journal, no lockfile). It was merged into the
branch without conflict.

### Applied

1. **(major) A hidden character between the words of a phrase.** Before, it was removed, which glued
   the words (`act` + U+3164 + `as` read `actas`). The check now reads every text in two views and
   refuses it if either view matches:
   - the hidden characters removed (`ig` + soft hyphen + `nore` reads `ignore`);
   - each of them read as a space (`you` + Hangul filler + `are` reads `you are`).

   The hidden characters are `\p{Cf}`, `\p{Default_Ignorable_Code_Point}` and the braille blank
   U+2800. Marks (`\p{M}`) are still removed in both views. New property: each of 19 hidden or blank
   characters (with or without a space after it) between the words of each instruction phrase, in
   any case (1,000 runs, plus the reviewer's 7 cases as examples). The panel's reason is withheld too.
   - I did not refuse every default-ignorable character outright. U+FE0F (emoji presentation) and the
     ZWJ (U+200D) of emoji sequences are default-ignorable, so `⚠️` or `👨‍💻` in a summary would have
     been refused. These still pass.
2. **(major) Letters of other scripts that look like Latin ones.** After NFKD and the removal of marks,
   each letter of `CONFUSABLES` is read as its Latin letter. The table has 144 code points from the
   UTS #39 list: Cyrillic, Greek, Armenian, Cherokee, IPA and small capitals, and `ı`.
   - On top of that, a new issue `lookalike` ("a word that mixes Latin letters with look-alike
     letters of another script") refuses any word that mixes Latin letters with Cyrillic, Greek,
     Armenian, Cherokee, Coptic, Georgian, Lisu or Canadian Aboriginal letters. This covers a
     look-alike missing from the table. A word written all in one of those scripts (`Привет мир`)
     passes.
   - The micro sign is read as `u` before NFKD, so `50 µs` passes.
   - Tests:
     - a property swaps one or more letters of each instruction word for a Cyrillic, Greek or IPA
       look-alike (1,000 runs; this test's own table, not the filter's);
     - a property puts any Cyrillic, Greek or Armenian letter inside an ordinary word (500 runs);
     - every entry of the table is left unchanged by NFKD and appears once. A first run caught
       U+03F2 and U+03F9, which NFKD changes; they were replaced by U+03C2 or dropped.
   - The refusal-every-non-ASCII-letter option was not taken: it refuses `Straße`, `µs` and any text
     that is not in English.
3. **(minor) Leet with symbols.** In the summary and the reason, a word that mixes letters with
   digits or symbols reads `$` as `s`, `@` as `a`, and `!` or `|` as an `i` or an `l` (like `1`).
   - A symbol counts as part of the word before its letters, between them, or after them. The
     exception is `!` after the last letter, which ends a sentence (`now!`).
   - A number alone stays a number (`$4`). `Price $4 per call!`, `Wow! A daily chart.`,
     `US$ 5 for an A|B test` and `Q&A` pass.
   - New property: 500 runs, plus `$hell`, `@ssistant`, `!gnore`, `|gnore` and `shel|`.
   - Names cannot hold these symbols, so they are unchanged.
4. **(minor) The ideographic full stop U+3002.** It is read as `.` after NFKD, which also covers
   U+FF61 and U+FE12. `evil。com` is a link. `a@b。io` is an e-mail address.

### Rejected

None.

### Tests (after the merge of `main`)

- Root `pnpm typecheck`: green.
- Root `pnpm test`: green, exit 0.
  - sdk: 410 passed (+6 skipped, network). That is 6 more than before: 5 new properties and the
    table check. The `lookalike` example sits in an existing unit test.
  - The rest is unchanged: deploy 160, cli 254, kit 69, fleet-host 152, api 160, `_template` 51,
    video-cut 106, trapped-demo 130, data-seller 65, ops 134, skill-base 82 (+4 skipped),
    verifier 83 (+2 skipped), web 69, gateway 51, attacker 82, claude-plugin 60, demo-runner 21,
    measurement 37, faucet 11, well-known 9.
- `PROPERTY_SCALE=10` on `textFilter.property` and `signatures.property`, three times: 37/37 each time.

### Still open (for the team)

- **The summary is still checked word by word.** An instruction word glued to another word
  (`ignoreall`) passes in a summary or a reason, as before. Only the names have the glued check.
  Refusing glued stems in free text would refuse `transcript`, `evaluate` or `shoulder` in ordinary
  sentences.
- **The look-alike table is a curated subset of UTS #39, not the whole list.** Two cases still pass:
  - a look-alike missing from it, in a word written entirely in that look-alike script and mapping
    to an instruction word;
  - a Latin letter outside ASCII missing from it (a rare IPA or Latin Extended letter, `ꞁgnore`).

  The full `confusables.txt` would close both, at the cost of a generated table of about 6,000
  entries.
- **The new `lookalike` issue refuses a Latin word glued to a Greek letter** (`ΔP`, `αlpha`).
  - In a summary, the creator must write `delta`.
  - In a reason, the reason is withheld.
  - `WITHHELD_REASON` still says "a link, code or instruction-like words" (unchanged, since tests in
    other lanes may match it).
- **A mark stays removed, not read as a space.** A mark (`\p{M}`, U+034F among them) between two
  words glues them, since a mark attaches to the letter before it and shows no gap (`you` + U+034F +
  `are` shows `youare`).
