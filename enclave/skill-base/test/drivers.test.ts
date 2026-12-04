import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "./helpers.ts";

/**
 * The gate image (enclave/deploy/docker/machine.Dockerfile with PACKAGE=@am/skill-base) does not
 * carry skills/: a gate must start without `@am/skill-video-cut` unless its own driver is video-cut.
 */
describe("the drivers are loaded on demand", () => {
  it("a gate without @am/skill-video-cut imports the package and its single driver, and only video-cut's driver fails", async () => {
    const dir = await tempDir("skill-base-hooks-");
    const hook = path.join(dir, "no-video-cut.mjs");
    await writeFile(hook, `
      import { registerHooks } from "node:module";
      registerHooks({
        resolve(specifier, context, next) {
          if (specifier === "@am/skill-video-cut" || specifier.startsWith("@am/skill-video-cut/")) throw new Error("not in this image");
          return next(specifier, context);
        },
      });
    `);
    const index = pathToFileURL(path.resolve(import.meta.dirname, "../src/index.ts")).href;
    const script = `
      const m = await import(${JSON.stringify(index)});
      const single = await m.loadDriver("single");
      const videoCut = await m.loadDriver("video-cut").then(() => "loaded", (e) => String(e.message));
      console.log(JSON.stringify({ single: typeof single.run, videoCut }));
    `;
    const result = spawnSync(process.execPath, ["--import", pathToFileURL(hook).href, "--input-type=module", "-e", script], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", timeout: 60_000 });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim().split("\n").at(-1)!)).toEqual({ single: "function", videoCut: "not in this image" });
  });
});
