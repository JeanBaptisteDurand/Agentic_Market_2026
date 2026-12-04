# `@am/web`: the site (spec S4 § 1)

What is true on Hedera, page by page, each number with its HashScan link. English UI, readable at
phone width, light and dark. It holds no key and asks for no wallet.

```sh
pnpm --filter @am/api start        # the indexer, http://127.0.0.1:8788 (proxied at /api in dev)
pnpm --filter @am/attacker start   # the fake attacker, http://127.0.0.1:8787 (proxied at /attacker/)
pnpm --filter @am/demo-runner start # the demo runner, http://127.0.0.1:8789 (proxied at /demo-runner/)
pnpm --filter @am/web dev          # the site
pnpm --filter @am/web build        # static files in web/dist
pnpm --filter @am/web preview      # serves web/dist on http://localhost:4173 (same proxies as dev)
pnpm --filter @am/web test         # offline (happy-dom)
```

Without the three services, the pages still load: with `?demo=1` they show the example data under
a banner, without it they say "not deployed yet". The dev server and the preview listen on
`localhost` only (on macOS that can be `::1`, so use `localhost`, not `127.0.0.1`). Ports 8787 to
8789 must be free for the services; each takes another one from `ATTACKER_PORT`, `API_PORT` or
`DEMO_RUNNER_PORT`, but the site's proxies always point at 8787 to 8789.

## Pages

| Path | Page | Reads |
|---|---|---|
| `/` | the rule in one sentence, the init command (from a clone until the CLI is published at an exact version), three live proofs (machines, a paid skill, an online agent) | `/api/machines`, `/api/skills`, `/api/health` (demo owner), `/api/fleet` |
| `/proofs` | "Machines verified on Hedera: N", each admission on HashScan, expiry, compose hash, system image, and "Verify it yourself" (reads `EnclaveRegistry` from the browser through Hashio, then thirdweb) | `/api/machines`, Hashio |
| `/skills`, `/skills/<id>` | the store and one skill: status (`flagged` included), price, split, receipts, votes, the creator (and the id given to another creator, `CreatorSet`) | `/api/skills`, `/api/skills/<id>` |
| `/agents`, `/agents/<name>?owner=0.0.x` | the agents' books (revenue in three classes, I12; a `service-change` line says what changed and moves no money) and the agent page: the panel for a judge without the coding assistant, read-only. A swap waiting for the owner is shown as one swap on its exact route and minimum output; a Sentinel has no vault and lists the agents it watches; a paused agent says who paused it | `/api/ledger`, `/api/revenue`, `/api/owners`, `/api/fleet`, `/api/agents/<name>` |
| `/templates` | the agent templates that really ran (the data seller once it has sold: its price is what it sells a call for) | `/api/templates` |
| `/data-seller` | the data seller ("Hedera DeFi snapshot"): its machine, the price it asks now (or that it stopped), its books (sales by payer class, its AI, fees and declared machine cost, net), its price history (each `service-change` line: event, previous price, reason code shown as text) | `/api/machines`, `/api/ledger?agent=data-seller` |
| `/inference` | "Use our private inference from your agent": setup for OpenCode and the coding assistant | `/api/machines` |
| `/trapped` | same trapped skill, two fates: the attacker's feed (left), "Try it" through the demo runner (right) | `<attacker>/feed`, `<runner>/run` |
| `/measurement` | the measurement, once published | `VITE_MEASUREMENT_URL` |

Before anything is deployed, every page says so ("not deployed yet", "not published yet"): no
invented number. Example data only with `?demo=1` (kept for the tab, `?demo=0` leaves it) or a
build with `VITE_DEMO_DATA=1`, always under a banner that says so.

## How to check the site

In a real browser, every page at 1440 px and 390 px, light and dark, in demo mode and in its
"not deployed yet" state (run on 4 Dec 2026: 112 of 112 views clean, see
`docs/ai/journal/2026-12-04-siteqa.md`).

```sh
pnpm --filter @am/web build && pnpm --filter @am/web preview   # http://localhost:4173, same proxies as dev
pnpm --filter @am/api start            # without deployments/hedera-testnet.json: every route says "not deployed"
pnpm --filter @am/attacker start       # the trapped page's left side
pnpm --filter @am/demo-runner start    # "Try it": without its key it says it cannot run now
# the browser and the accessibility rules, in a folder of their own (not dependencies of the site)
npm install --prefix /tmp/site-check playwright-core@1.63.0 axe-core@4.11.0
npx --prefix /tmp/site-check playwright-core install chromium-headless-shell   # into Playwright's cache only
SITE_CHECK_TOOLS=/tmp/site-check node web/scripts/check-site.ts /tmp/site-shots
# strict mode: every page must carry the CSP header (vite preview sends it), and the Proofs page's
# "Ask EnclaveRegistry" is pressed so its call to a public relay runs under the policy
SITE_CHECK_TOOLS=/tmp/site-check STRICT=1 node web/scripts/check-site.ts /tmp/site-shots
```

On testnet, `SITE_CHECK_OWNER=<an owner account with a dca-1 agent>` makes the non-demo agent page show that owner's agent (the demo pages keep the example owner).

When another program holds 8788, 8787 or 8789, start the services and `vite preview` with the same
`API_PORT`, `ATTACKER_PORT` and `DEMO_RUNNER_PORT` (the proxies of `vite.config.ts` read them).

### The Content-Security-Policy

One list, [`csp.ts`](csp.ts) (red team goal 2, S3, [`docs/security-review.md`](../docs/security-review.md)):
`default-src 'self'`, `script-src 'self'`, `style-src 'self'`, … `connect-src 'self'` and the two public
JSON-RPC relays the Proofs page asks from the browser, `object-src 'none'`, `base-uri 'none'`,
`frame-ancestors 'none'`; no `unsafe-eval`, no `unsafe-inline`, no wildcard. The VPS's Caddyfile sends it
on the site's block (a test checks that it is exactly this list), `vite preview` sends it too, and the
built `index.html` carries it as a meta tag. zod's compiled parsers are turned off first
(`src/zodConfig.ts`): they probe `new Function`, which the policy refuses. Anything new the site loads
from another origin (a recording of the trapped page hosted elsewhere, a font, an image) must be added
to `csp.ts` and the Caddyfile, or the browser refuses it and the strict check reports it.

For each view it keeps a full-page screenshot (outside the repository) and reports the console
(our code logs nothing), every answer of 400 or more with its URL (only two are expected: a `503`
from `/api/...` before deployment and the `404` of `/measurement/results.json` before publication;
a missing script or font is reported), any failed request or request to another origin,
horizontal overflow, axe (WCAG 2.1 A and AA, best practices: contrast, names, landmarks, headings),
a layout shift over 0.1, and, at 1440 px, every tab stop (each element marked as it is reached,
until focus leaves the page or comes back) without a focus ring or a name. Exit code 1 if
anything is found.

The pages it opens: `/`, `/proofs`, `/skills`, `/skills/video-cut` (verified),
`/skills/trapped-demo` (flagged), an unknown skill, `/agents`, `/agents/dca-1` (Smart DCA+),
`/agents/order-1` (a threshold order with a swap waiting for the owner), `/agents/sentinel-1`
(the Sentinel), an agent without `?owner=`, `/templates`, `/data-seller`, `/inference`,
`/trapped`, `/measurement`, an unknown path; each with `?demo=1` (owner `0.0.7019100`), then the
same pages live, before anything is deployed. By hand, also: the theme button (system, light,
dark), a copy button, the owner form with a wrong id, "Try it", and the skip link.

In demo mode the example times are moved to the moment the page opens, so they read "2 min ago".

## Settings (build time, none is a secret)

`VITE_API_BASE_URL` (same origin by default), `VITE_ATTACKER_URL` (`/attacker/`),
`VITE_DEMO_RUNNER_URL` (`/demo-runner/`), `VITE_MEASUREMENT_URL` (`/measurement/results.json`),
`VITE_REPO_URL`, `VITE_TRAPPED_VIDEO_URL` (optional: the dated recording of the "as today"
install, a path on this site or an https address), `VITE_DEMO_DATA=1` (a demo build),
`VITE_CLI_PUBLISHED=1` with `VITE_CLI_VERSION=x.y.z` (the CLI is on npm at that exact version: the
commands become `npx <name>@x.y.z …`; without both, every command shown is `node packages/cli/src/cli.ts …`,
never `npx <name>`, an npm name that is not ours yet). Never put a
keyed relay URL in a `VITE_*` setting: it would ship in the public bundle.

## Hosting

Static files. The paths are real paths: the host answers every unknown path with `index.html`
(Caddy: `try_files {path} /index.html`), and proxies `/api/*` to the indexer, `/attacker/*` to the
fake attacker (prefix stripped; set `ATTACKER_SITE_ORIGINS` there) and `/demo-runner/*` to the demo
runner (prefix stripped; `DEMO_RUNNER_TRUST_PROXY=1` there).

### Deploy step: the discovery files (`/.well-known/`)

The site writes none of them. At deploy time, after the build, lane E's generator writes them from
the chain and the indexer (`services/well-known/README.md`; with any input missing it writes
nothing), and this step copies its output into the built site:

```sh
pnpm --filter @am/web build
node services/well-known/src/cli.ts --out /tmp/well-known --domain <host> --agent-id <id> \
  --mcp-url https://<host>/docs/mcp --machine video-cut=https://<machine> --machine trapped-demo=https://<machine>
node web/scripts/well-known.ts /tmp/well-known          # → web/dist/.well-known/
```

`scripts/well-known.ts` copies only `agent-skills/index.json`, `agent-skills/<skill id>/SKILL.md`,
`ucp` and `agent-registration.json`, byte for byte, and replaces any older copy; it refuses (and
copies nothing) on a missing file, any other file, a link, a file over 1 MB or a JSON file that
does not parse. `/.well-known/ucp` has no extension: serve it as JSON.

```caddyfile
@ucp path /.well-known/ucp
header @ucp Content-Type application/json
@skillmd path /.well-known/agent-skills/*/SKILL.md
header @skillmd Content-Type "text/markdown; charset=utf-8"
```

(`vite preview` sets the same type for `/.well-known/ucp`.)

## Safety

- On-chain, HCS and attacker strings are rendered as React text, never as HTML (a test scans the
  sources for any HTML injection API). A journal reason is filtered again with the sdk filter.
- Links: HashScan testnet only, without `@` (`isHashscanUrl`), or an https link shown with its
  address; anything else is drawn as plain text.
- Every API answer is parsed with the shared schemas (`@am/sdk`, `@am/api/schemas`); an answer that
  does not fit is an error, never shown half-read.
- The trapped page shows only values that are exactly the marker and four digits, and decides
  "received: nothing" from the attacker's feed for the run's id, never from the skill's report.
