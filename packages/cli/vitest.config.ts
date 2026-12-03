import { defineConfig } from "vitest/config";

// The machines that run these tests can be heavily loaded: give each test time.
export default defineConfig({
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
