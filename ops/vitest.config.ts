import { configDefaults, defineConfig } from "vitest/config";

// `ops/load` is its own package (`@am/load`, its own `vitest.config.ts` and opt-in load runs):
// the `ops` package's run never collects a test file under it, so none is run twice.
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, "load/**"] },
});
