// For the unit type check only (unit/tsconfig.json, run in CI without Claude
// Code): the two names of the `claude-code` module that the state contract,
// types/index.d.ts, augments. The mod itself is checked against the real
// declarations by `pnpm typecheck:mod`.
declare module 'claude-code' {
  export interface PluginState {}
  export type Shaped<T> = { shape: string; value: T }
}
