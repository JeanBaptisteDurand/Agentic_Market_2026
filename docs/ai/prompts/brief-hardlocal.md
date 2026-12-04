# Brief of lane `hardlocal` (branch fix/harden-local)

## Folders you own
`packages/cli/src/bridge/`, `packages/cli/src/init/` (and their tests), `ops/rehearsal/` (the clients flow only), `ops/vps/Caddyfile.sealcell` and `web/` (the CSP and the token id), `docs/security-review.md` (move the closed items of goals 1 and 2 to "Found and fixed"), `docs/rehearsal.md` (a short section for the re-run), and your journal `docs/ai/journal/2026-12-04-hardlocal.md`. Other agents are running (fleet host hardening in `packages/cli/src/mcp/fleet` and `enclave/fleet-host`, a load test lane, small fixes): merge main often, keep changes small.

## What to do
Close the open items of the red team's goals 1 and 2 (read `docs/security-review.md`, "Goal 1" and "Goal 2", "What remains"):
1. **The bridge requires its local token** on `/v1/*` and `/local/*` (`authorization: Bearer <token>` or `x-api-key`, constant-time compare with the token read at start); the coding assistant's launcher already sends it; `init` writes it for OpenCode 1.x and 2.x, as a reference to the 0600 token file if the version supports it (check each version's config docs or code), otherwise the value in a 0600 config; then **re-run the real clients** on the local network (`node ops/rehearsal/src/run.ts flows clients`, see `docs/rehearsal.md` § 6 and `ops/rehearsal/README.md`: never start the Docker engine yourself, never touch containers you did not create, stop the network at the end) and show all three clients still work and that a call without the token gets 401. The measurement relay and any other caller of the bridge must keep working.
2. **A Content-Security-Policy** for the site (the report's exact header is a start: check it against what the built site really loads, including the Proofs page's browser calls to the public relays, the media of video-cut's results, fonts and the HOL or data seller pages), in `ops/vps/Caddyfile.sealcell` on the site's block (not the attacker page's), and a `<meta http-equiv>` fallback only if it does not conflict; then run the site check in a real browser with the header applied (`web/scripts/check-site.ts`, the strict mode): no CSP violation on any page.
3. **Unknown tokens show their id** next to their symbol everywhere the site shows a budget, a cap or an approval (the API already carries `tokenId`).
4. **ASCII typosquatting of skill ids**: when a person adds a skill whose id is close to an existing verified one (edit distance 1 or 2, or the same after removing separators), `skill_add` says so in its confirmation and the skill page shows a warning; tests.

Tests for each behavior (fail before the fix), root typecheck and tests green, few grouped commits, worktree clean, the local network stopped.

## Security focus (for the review)
No call reaches the provider without the token; the token never leaves the user's machine or appears in a log, a URL or an error; the CSP has no `unsafe-eval` and no wildcard source; nothing in the clients' real config folders is written by the rehearsal.
