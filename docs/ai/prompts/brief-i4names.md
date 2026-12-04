# Brief of lane `i4names` (branch fix/i4-names)

## Folders you own
`packages/sdk/src/contracts/skillManifest.ts` and the sdk text filter it uses (with their tests and `docs/contracts/` lines), `packages/cli/src/` **skill tools only** (`skill_add`, the SKILL.md generator, `store_publish` if touched), `services/verifier/` (its manifest checks), `ops/scripts/publish-skill.ts` and `ops/src/` for its creator-only mode, `skills/_template/test/names.ts` (to import the sdk's check instead of its own), and your journal `docs/ai/journal/2026-12-04-i4names.md`. Another agent is editing `packages/cli/src/bridge/` and `enclave/gateway/` (long sessions): do not touch those.

## What to do
Invariant I4 (ARCHITECTURE § 4; spec S5 § 2): no free text of a skill's creator reaches the user's local agent, except the filtered summary. Today the skill id and every tool, input and output name in a manifest are only checked by regexes (`SkillIdSchema`, `IdentifierSchema` in `packages/sdk/src/contracts/skillManifest.ts`) and copied as they are into the generated `SKILL.md`, so a creator can smuggle words into the user's agent through names (for example an input named `ignore_previous_instructions`). The template lane wrote a first check for its own copies (`skills/_template/test/names.ts`; read it and `docs/ai/journal/2026-12-04-creator.md`, request 6).

1. **Names in the sdk**: one exported check used by the manifest schema itself, so every reader refuses such a manifest: split each id and name at hyphens, underscores and capitals; refuse the sdk's instruction words (the same list as the summary filter, `detectUnsafeText`), a short list of secret and order words (paste, seed, mnemonic, secret, password, passphrase, private, credential, obey, always, never, must, should: review it and say what you keep), and bound the length and the number of words. Keep backward compatibility for our two skills and the template (their names must still pass).
2. **Defense in depth in the generator and `skill_add`**: the generated `SKILL.md` never prints a name that fails the check (refuse the install with a clear error), and the verifier marks such a manifest `rejected`.
3. **`publish-skill.ts` creator-only mode** (creator journal request 1): `--no-register` stops cleanly after the creator's `SkillRegistry.publish` transaction and prints the exact command the team runs with `--publish-tx` to post the HCS-2 message; the creator's run never needs `PLATFORM_PRIVATE_KEY`.
4. **The template** imports the sdk's check instead of its own copy.

Tests: an input named `ignore_previous_instructions`, a tool named `pasteYourSeedPhrase` and a skill id `obey-me` are refused by the schema, by `skill_add` (nothing written) and by the verifier (`rejected`); our two skills and the template still pass; the creator-only publish mode on a dry run; root typecheck and tests green.

## Security focus (for the review)
The name check cannot be bypassed by case, separators, digits or Unicode look-alikes (normalize with NFKC and lowercase first); no generated text reaches the agent without passing the same filter as the summary; the creator-only mode never asks for or reads a platform key.
