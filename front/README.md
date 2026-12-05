# Front: landing and Market

The public face of the project: a landing that tells the rule in one screen and plays the trapped
button demo, and a Market page (on-chain agents, a chat with the mascot Sealy, sealed services).
Vite, React 19, TypeScript, Tailwind 4, GSAP, Lenis and three.js for the dithered seal head.

```sh
cd front
npm install
npm run dev       # dev server
npm run build     # static files in front/dist
```

## Pages

| Path | Page |
|---|---|
| `/` | the rule, the install command, the trapped button demo, the animated schema, receipts, verify |
| `/market` | on-chain agents with search, a chat console with Sealy and preset requests, the services |

## Data

Everything shown is simulated in the shape of the indexer's answers (`src/data/api.ts`,
`src/data/market.ts`) and labelled as simulated on the page. Every figure links to HashScan testnet.
`?api=loading|empty|error|runerror` forces each state of the Market.

## Notes

- Without WebGL, Sealy and the water fall back to still images (`public/seal/`, `public/water-still.png`).
- Under reduced motion, every scene is shown without movement.
- Third-party logos and their sources: `src/assets/logos/SOURCES.md`.
- Sound is off by default and only plays after the visitor turns it on.
