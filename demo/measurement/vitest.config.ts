import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // the end-to-end runner test uses local git and servers; slow machines need room
    testTimeout: 60_000,
  },
});
