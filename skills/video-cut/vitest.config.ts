import { defineConfig } from "vitest/config";

// ffmpeg renders take a few seconds each.
export default defineConfig({
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
