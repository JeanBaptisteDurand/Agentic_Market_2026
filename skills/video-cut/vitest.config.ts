import { defineConfig } from "vitest/config";

// ffmpeg renders take a few seconds each, much longer on a busy machine.
export default defineConfig({
  test: {
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
