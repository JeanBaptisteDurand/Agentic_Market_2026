# `@am/web`: the site (spec S4 § 1)

What is true on Hedera, page by page, each number with its HashScan link. English UI, readable at
phone width, light and dark. It holds no key and asks for no wallet.

```sh
pnpm --filter @am/api start        # the indexer, http://127.0.0.1:8788 (proxied at /api in dev)
pnpm --filter @am/attacker start   # the fake attacker, http://127.0.0.1:8787 (proxied at /attacker/)
pnpm --filter @am/web dev          # the site
pnpm --filter @am/web build        # static files in web/dist
pnpm --filter @am/web test         # offline (happy-dom)
```

## Pages

| Path | Page | Reads |
|---|---|---|
| `/` | the rule in one sentence, `npx <name> init`, three live proofs (machines, a paid skill, an online agent) | `/api/machines`, `/api/skills`, `/api/health` (demo owner), `/api/fleet` |
| `/proofs` | "Machines verified on Hedera: N", each admission on HashScan, expiry, compose hash, system image, and "Verify it yourself" (reads `EnclaveRegistry` from the browser through Hashio, then thirdweb) | `/api/machines`, Hashio |
| `/skills`, `/skills/<id>` | the store and one skill: status (`flagged` included), price, split, receipts, votes, the creator | `/api/skills`, `/api/skills/<id>` |
| `/agents`, `/agents/<name>?owner=0.0.x` | the agents' books (revenue in three classes, I12) and the agent page: the panel for a judge without the coding assistant, read-only | `/api/ledger`, `/api/revenue`, `/api/owners`, `/api/fleet`, `/api/agents/<name>` |
| `/templates` | the agent templates that really ran | `/api/templates` |
| `/inference` | "Use our private inference from your agent": setup for OpenCode and the coding assistant | `/api/machines` |
| `/trapped` | same trapped skill, two fates: the attacker's feed (left), "Try it" through the demo runner (right) | `<attacker>/feed`, `<runner>/run` |
| `/measurement` | the measurement, once published | `VITE_MEASUREMENT_URL` |

Before anything is deployed, every page says so ("not deployed yet", "not published yet"): no
invented number. Example data only with `?demo=1` (kept for the tab, `?demo=0` leaves it) or a
build with `VITE_DEMO_DATA=1`, always under a banner that says so.

## Settings (build time, none is a secret)

`VITE_API_BASE_URL` (same origin by default), `VITE_ATTACKER_URL` (`/attacker/`),
`VITE_DEMO_RUNNER_URL` (`/demo-runner/`), `VITE_MEASUREMENT_URL` (`/measurement/results.json`),
`VITE_REPO_URL`, `VITE_TRAPPED_VIDEO_URL` (optional: the dated recording of the "as today"
install, a path on this site or an https address), `VITE_DEMO_DATA=1` (a demo build). Never put a
keyed relay URL in a `VITE_*` setting: it would ship in the public bundle.

## Hosting

Static files. The paths are real paths: the host answers every unknown path with `index.html`
(Caddy: `try_files {path} /index.html`), and proxies `/api/*` to the indexer, `/attacker/*` to the
fake attacker (prefix stripped; set `ATTACKER_SITE_ORIGINS` there) and `/demo-runner/*` to the demo
runner.

## Safety

- On-chain, HCS and attacker strings are rendered as React text, never as HTML (a test scans the
  sources for any HTML injection API). A journal reason is filtered again with the sdk filter.
- Links: HashScan testnet only, without `@` (`isHashscanUrl`), or an https link shown with its
  address; anything else is drawn as plain text.
- Every API answer is parsed with the shared schemas (`@am/sdk`, `@am/api/schemas`); an answer that
  does not fit is an error, never shown half-read.
- The trapped page shows only values that are exactly the marker and four digits, and decides
  "received: nothing" from the attacker's feed for the run's id, never from the skill's report.
