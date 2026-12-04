/**
 * How the site names a token next to an amount (a budget, a cap, an approval): the rule is the
 * sdk's (`packages/sdk/src/tokens.ts`), shared with the MCP fleet tools and the panel, so a token
 * the product does not know is shown with its id everywhere.
 */
export { KNOWN_TOKEN_IDS, tokenUnit } from "@am/sdk";
