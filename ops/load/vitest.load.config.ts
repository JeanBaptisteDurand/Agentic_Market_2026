import { defineConfig } from "vitest/config";

// `pnpm --filter @am/load load`: one file at a time (each burst measures one service alone, and
// the run never takes more than a couple of the machine's cores), long timeouts.
export default defineConfig({
  test: {
    include: ["load/**/*.load.ts"],
    fileParallelism: false,
    testTimeout: 60 * 60_000,
    hookTimeout: 120_000,
  },
});
