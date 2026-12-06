// Red team goal 8, finding S8-2: the inference page offered "Copy the command" for `npx sealcell init`,
// `npx sealcell up` and `npx sealcell claude`, an OpenCode snippet whose MCP server was
// `["npx", "sealcell", "mcp"]`, and each skill page `npx sealcell skill add <id>`, whatever the build
// said about publication. The npm name is not ours yet: whoever publishes it first would run code on the
// machine of every visitor who pastes one of those lines. Now every command runs the CLI from a clone,
// and only an exact published version (`npx sealcell@x.y.z`) is ever offered.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { SITE, cliCommand, cliRelease, mcpCommandJson } from "../src/config.ts";
import { fakeClient } from "./fakeClient.ts";

/** `npx <name>` without an exact version, in any spelling the site could use. */
const UNPINNED = new RegExp(`npx\\s+(?:--yes\\s+)?${SITE.cli}(?!@\\d+\\.\\d+\\.\\d+)\\b|"npx",\\s*(?:"--yes",\\s*)?"${SITE.cli}"`);

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

async function shown(path: string, waitFor: RegExp): Promise<string> {
  window.history.replaceState(null, "", path);
  render(<App client={fakeClient()} />);
  await screen.findAllByText(waitFor);
  const labels = [...document.querySelectorAll("[aria-label]")].map((el) => el.getAttribute("aria-label") ?? "");
  return `${document.body.textContent ?? ""}\n${labels.join("\n")}`;
}

describe("S8-2: the site never offers an npm name we do not own", () => {
  it("the inference page's commands and OpenCode snippet run the CLI from a clone", async () => {
    const text = await shown("/inference", /No npm package: our own one-line installer/);
    expect(text).not.toMatch(UNPINNED);
    expect(text).toContain("node packages/cli/src/cli.ts init");
    expect(text).toContain("node packages/cli/src/cli.ts up");
    expect(text).toContain("node packages/cli/src/cli.ts claude");
    expect(text).toContain('"command": ["node", "<your clone>/packages/cli/src/cli.ts", "mcp"]');
  });

  it("a skill page's install line runs the CLI from a clone", async () => {
    const text = await shown("/skills/video-cut", /skill add video-cut/);
    expect(text).not.toMatch(UNPINNED);
    expect(text).toContain("node packages/cli/src/cli.ts skill add video-cut");
  });

  it("the home page shows the hosted installer's lines, never an npm name we do not own", async () => {
    const text = await shown("/", /install\.sh/);
    expect(text).not.toMatch(UNPINNED);
    expect(text).toContain("curl -fsSL https://sealy-ia-harness.xyz/install.sh | sh");
  });

  it("once published, commands carry the exact version; a range, a tag or a missing version keeps the clone form", () => {
    expect(cliRelease({ VITE_CLI_PUBLISHED: "1", VITE_CLI_VERSION: "0.1.0" })).toBe("0.1.0");
    expect(cliCommand("init", "0.1.0")).toBe(`npx ${SITE.cli}@0.1.0 init`);
    expect(mcpCommandJson("0.1.0")).toBe(`["npx", "--yes", "${SITE.cli}@0.1.0", "mcp"]`);
    for (const version of [undefined, "", "latest", "^0.1.0", "0.1", "0.1.0-rc.1", "0.1.0 && x"]) {
      expect(cliRelease({ VITE_CLI_PUBLISHED: "1", VITE_CLI_VERSION: version })).toBeNull();
    }
    expect(cliRelease({ VITE_CLI_VERSION: "0.1.0" })).toBeNull();
  });
});
