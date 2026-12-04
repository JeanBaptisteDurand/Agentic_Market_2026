// The working product name, as `BRAND` in packages/sdk/src/brand.ts.
// A mod cannot import workspace packages, so the name is repeated here once;
// unit/brand.spec.ts fails if the two drift apart, or if a state reference,
// the manifest or the marketplace still spells an older name.

export const BRAND = {
  /** CLI name, config folder name, slash command name. */
  name: 'sealcell',
  /** Name shown on screen. */
  displayName: 'Sealcell',
} as const

/** The pane (spec S7 § 3.2): id `online-agents`, title "Online agents". */
export const PANE_ID = 'online-agents'
export const PANE_TITLE = 'Online agents'

/** The MCP server's key in `.claude-plugin/plugin.json` (`mcp/start.mjs`, which runs the CLI `init` configured). */
export const MCP_KEY = BRAND.name

/** The name /mcp lists it under, per the docs (spec S7 § 3.2; checked at test S8). */
export const MCP_SERVER_DEFAULT = `plugin:${BRAND.name}:${BRAND.name}`
