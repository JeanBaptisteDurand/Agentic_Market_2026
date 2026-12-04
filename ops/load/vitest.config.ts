import { defineConfig } from "vitest/config";

// The quick checks of the harness itself (`pnpm test`); the load runs are `vitest.load.config.ts`.
// Not named *.test.ts: the `ops` package's own vitest run would collect them too.
export default defineConfig({
  test: { include: ["test/**/*.unit.ts"] },
});
