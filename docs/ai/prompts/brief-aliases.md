# Brief of lane `aliases` (branch fix/neutral-names)

## Folders you own
`packages/cli/src/` **skill tools and the SKILL.md generator only** (`skill_add`, `skill_run`, `skill_search`, the generator; another agent edits `packages/cli/src/bridge/` and `enclave/gateway/` in parallel: do not touch those), `services/verifier/` and `skills/_template/` only where they import the generator, `docs/contracts/` lines about the generated SKILL.md, `docs/creators.md` and `docs/guarantees.md` lines about names, and your journal `docs/ai/journal/2026-12-04-aliases.md`.

## What to do
Invariant I4 (ARCHITECTURE § 4, spec S5 § 2): no free text of a skill's creator reaches the user's local agent, except the filtered summary. PR #37 filters names with a word list (`checkSkillName` in `@am/sdk`), but a list is never complete (`sendFundsTo` still passes: read `docs/ai/journal/2026-12-04-i4names.md`). Make I4 hold **by construction**:

1. **The generated `SKILL.md` prints no name chosen by the creator** except the skill id (which the user chose to install, and which stays filtered): the tool is always called by our fixed name, each input becomes a neutral name we generate from its kind and position (`file_1`, `file_2`, `text_1`…), each output `output_1`…, and the media types come from the fixed table (already). The summary stays the only creator text, filtered as today. Write the exact template of the generated file in the docs.
2. **`skill_run` maps the neutral names back** to the manifest's real names before sealing the call, using the manifest whose fingerprint was checked at install (I5), and maps the outputs back to neutral names in what it returns to the agent (file names written locally are ours too: `output_1.<ext from the media type table>`).
3. **Every reader agrees**: the verifier's `skillMdFor` and the template's checks use the same generator; the agent-skills discovery index (`services/well-known`) publishes the SHA-256 of the same generated file (check it still matches what `skill_add` installs).
4. Keep `checkSkillName` as a second layer (defense in depth).

Tests: a manifest whose input is named `sendFundsTo` and whose output is named `pasteYourKeyHere` (both pass today's word list) installs with a SKILL.md that contains neither word anywhere; `skill_run` with `file_1`/`text_1` reaches the gate with the real names and returns `output_1`; our two skills and the template still work end to end with the fakes; the discovery index digest equals the installed file's SHA-256; root typecheck and tests green.

## Security focus (for the review)
No creator word but the filtered summary and the filtered skill id anywhere in what the agent reads (SKILL.md, tool results, error messages, file names written locally); the mapping cannot be confused by duplicate or crafted names; I5 (the manifest's fingerprint) still checked before any mapping.
