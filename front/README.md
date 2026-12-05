# Front: landing and Market

The public face of Sealcell: a landing that tells the rule in one screen and plays the trapped button demo, and a
Market page (the sealed machines and online agents on Hedera, a chat with the mascot Sealy, the sealed services).
Vite 7, React 19, TypeScript, Tailwind 4, GSAP, Lenis, Motion and three.js for the dithered seal head. Design,
layout, motion and copy style: Florent's.

It is the `@am/front` package of the workspace:

```sh
pnpm install                         # at the root of the repository
pnpm --filter @am/front dev          # dev server, http://localhost:5321, with the proxies below
pnpm --filter @am/front build        # static files in front/dist
pnpm --filter @am/front preview      # the built site, served with the site's Content-Security-Policy header
pnpm --filter @am/front typecheck    # the front's own TypeScript (5.9), sources and tests
pnpm --filter @am/front test         # Vitest, offline
```

## Pages

| Path | Page |
|---|---|
| `/` | the rule, the install command, the trapped button demo, the animated schema, the live receipts, the live count of verified machines |
| `/market` | the sealed machines and online agents with search, a chat console with Sealy and preset requests, the services |

The same domain serves the explorer pages (`web/`, the "site" lane), linked from the navigation, the footer and each
Market card: `/proofs`, `/skills`, `/skills/<id>`, `/agents`, `/agents/<name>?owner=<0.0.x>`, `/templates`,
`/data-seller`, `/inference`, `/trapped`, `/measurement`.

## Data

Everything shown is read from our indexer (`services/api`) on the same origin, never from a hard-coded host
(`src/data/api.ts`), checked against the indexer's shapes (`src/data/indexer.ts`: an answer that does not fit is an
error, never shown half-read) and converted to the page's shapes (`src/data/live.ts`):

| What | Read from |
|---|---|
| Market agents | `GET /api/machines` (each sealed machine, admitted now or not), `GET /api/ledger` (its last call), `GET /api/health` then `GET /api/fleet?owner=<demoOwner>` (the online agents) |
| Market services | `GET /api/skills` (the published skills; `trapped-demo` is sealed and flagged), the private AI (from 0.015 USDC a call, `AI_UNIT_PRICES` of `@am/sdk`) and the data seller's snapshot (its current price from its books) when their machines are admitted |
| Receipts (landing) | `GET /api/ledger?kind=revenue`: the newest paid calls whose settlement the indexer verified, every 12 s |
| Verify (landing) | `GET /api/machines`: the machines verified now, `EnclaveRegistry` on HashScan, and `/proofs` |
| Run (Market) | `trapped-demo` only, for real, paid by our demo account: `POST /demo-runner/run`, `GET /demo-runner/run/<id>`, then `GET /attacker/feed?run=<id>` for what the attacker received. The other services show the real way to run them (the command line, x402), never a fake success |

Sealy's replies are scripted (no AI in the browser) over the real catalogue; Sealy never recommends a trade or an
asset. Every account, call and price links to HashScan testnet.

Switches (in the address):

- `?demo=1`: example data in the indexer's shapes (`src/data/example.ts`), labelled "Example data" on the page; kept
  for the tab, like the explorer (same `sessionStorage` key); `?demo=0` leaves it.
- `?api=loading|empty|error|runerror`: forces each state of the Market, the receipts and the Verify panel (screenshots).
- `?s=<chapter>@<fraction>`, `?px=<0..1>`, `?think=1`, `?gl=0`: still positions for screenshots (Florent's).

## The install command

The CLI is not published on npm yet: the page shows `node packages/cli/src/cli.ts init` (run from a clone of the
repository, the README says how), with no Copy button and a note that says so. When it is published, set
`CLI_PUBLISHED = true` and `CLI_VERSION` to the exact version in `src/lib/brand.ts`: every command becomes
`npx sealcell@x.y.z …` and the Copy button comes back. Never a bare `npx sealcell` (the npm name is not ours yet).

## Locally, next to the services

`vite dev` and `vite preview` send `/api` to `127.0.0.1:8788` (the indexer), `/demo-runner/` to `:8789` and
`/attacker/` to `:8787`, like `web/` (`API_PORT`, `DEMO_RUNNER_PORT`, `ATTACKER_PORT` move them):

```sh
pnpm --filter @am/api start            # the indexer (reads deployments/hedera-testnet.json)
pnpm --filter @am/attacker start       # the fake attacker
pnpm --filter @am/demo-runner start    # without its key it says it cannot run now
pnpm --filter @am/front dev
```

## Content-Security-Policy

The site's policy (`web/csp.ts`, one list for the whole domain: `default-src 'self'`, no inline script or style
element, `img-src 'self' data:` (data: images only, for the pixel titles in browsers without a paint worklet), `connect-src 'self'` and the two public relays, `worker-src 'none'`…) is sent by
`vite preview` and carried by the built page as a meta tag. What that changed in the front:

- the market's dithered textures are fixed files (`src/assets/tx/`, built under `/assets/`, written and checked by `test/textures.test.ts` from
  `src/lib/dither.ts` and `tokens.css`), not `data:` images made at run time;
- the pixel titles' mask is painted by a CSS paint worklet (`src/components/px-worklet.js`, built under `/assets/`, loaded as a script of the site);
  a browser without paint worklets (Firefox, Safari) paints the same mask on a canvas, used as a `data:` image, which
  the site's policy allows since PR #95;
- no font or image is inlined as `data:` (`assetsInlineLimit: 0`); the seal model has no embedded image (no `blob:`).

The check in a real browser (both pages, 1440 and 390 px, live, example and forced states, the trapped run):

```sh
npm install --prefix /tmp/front-check playwright-core@1.63.0 axe-core@4.11.0
npx --prefix /tmp/front-check playwright-core install chromium-headless-shell
pnpm --filter @am/front build
CHECK_TOOLS=/tmp/front-check node front/check/check-front.ts /tmp/front-shots
```

It starts a fake indexer, demo runner and attacker in the API's real shapes (`test/fixtures.ts`) and fails on any
console error or warning, policy violation, request to another origin, horizontal overflow or axe finding.

## Notes

- Without WebGL, Sealy and the water fall back to still images (`public/seal/`, `public/water-still.png`).
- Under reduced motion, every scene is shown without movement.
- Third-party logos and their sources: `src/assets/logos/SOURCES.md`.
- Sound is off by default and only plays after the visitor turns it on (`localStorage` key `sealcell-sound`).
