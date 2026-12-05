/**
 * The site's Content-Security-Policy (red team goal 2, "What remains" 1): one list, used three ways.
 * - `ops/vps/Caddyfile.sealcell` sends it as a header on every answer of the site's two apps,
 *   Florent's front (`/`, `/market`) and the explorer (a test checks that the Caddyfile holds
 *   exactly `SITE_CSP`, once);
 * - the local server of the whole site (`scripts/serve-site.ts`) and `vite preview` send the same
 *   header, so the browser check (`scripts/check-site.ts`) runs against the policy the VPS serves;
 * - the built `index.html` carries it as a `<meta http-equiv>` fallback for a host that sends no
 *   header, without `frame-ancestors` (a browser ignores it in a meta tag and says so).
 *
 * What the built site loads, measured (docs/ai/journal/2026-12-04-hardlocal.md): its own script,
 * style sheet, fonts (bundled by fontsource) and icon; `fetch` to its own `/api`, `/attacker/`,
 * `/demo-runner/` and `/measurement/`; and, when a person presses "Ask Hedera" on the Proofs
 * page, the two public JSON-RPC relays (`PUBLIC_RELAYS` of the sdk). React sets its few inline
 * styles through the DOM (allowed without `unsafe-inline`); zod's compiled parsers are turned off
 * (`src/zodConfig.ts`), so nothing needs `unsafe-eval`. No wildcard and no bare scheme: a
 * recording of the trapped page hosted elsewhere than this site needs its origin added to
 * `media-src` here (and in the Caddyfile), or it is refused.
 */
import { HEDERA_TESTNET, PUBLIC_RELAYS } from "@am/sdk";

const origin = (url: string): string => new URL(url).origin;

/** The directives, in the order they are written. */
export const SITE_CSP_DIRECTIVES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["default-src", ["'self'"]],
  ["script-src", ["'self'"]],
  ["style-src", ["'self'"]],
  // data: images only: the front's pixel titles and textures are drawn in the browser (Firefox and Safari have no paint worklet); an image cannot run code
  ["img-src", ["'self'", "data:"]],
  ["font-src", ["'self'"]],
  ["media-src", ["'self'"]],
  // the public relays (the Proofs page's "Ask Hedera", the chat's admission check) and the mirror node (the Publish page reads a connected wallet's account)
  ["connect-src", ["'self'", ...PUBLIC_RELAYS.map((r) => origin(typeof r === "string" ? r : r.url)), origin(HEDERA_TESTNET.mirrorNodeUrl)]],
  ["object-src", ["'none'"]],
  ["frame-src", ["'none'"]],
  ["worker-src", ["'none'"]],
  ["base-uri", ["'none'"]],
  ["form-action", ["'self'"]],
  ["frame-ancestors", ["'none'"]],
];

const render = (directives: ReadonlyArray<readonly [string, readonly string[]]>): string => directives.map(([name, sources]) => `${name} ${sources.join(" ")}`).join("; ");

/** The header's value. */
export const SITE_CSP = render(SITE_CSP_DIRECTIVES);

/** The meta tag's value: the same, without the directives a meta tag cannot carry. */
export const SITE_CSP_META = render(SITE_CSP_DIRECTIVES.filter(([name]) => name !== "frame-ancestors"));
