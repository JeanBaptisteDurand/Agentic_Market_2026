/**
 * Red team goal 1: the bridge answers 401 without its local token, so the Private inference page's
 * hand-written setups must give it, by reference to the 0600 file, never as a value to paste.
 */
import { describe, expect, it } from "vitest";
import { CLAUDE_ENV, OPENCODE, TOKEN_FILE } from "../src/pages/Inference.tsx";

describe("the manual setups on the Private inference page carry the bridge's local token", () => {
  it("OpenCode's settings give apiKey as a {file:} reference to bridge-token, next to the bridge's base URL", () => {
    const config = JSON.parse(OPENCODE.replace(/"command": \[[^\]]*\]/, '"command": []')) as {
      providers: Record<string, { settings: { baseURL: string; apiKey: string } }>;
    };
    const settings = Object.values(config.providers)[0]!.settings;
    expect(settings.baseURL).toMatch(/^http:\/\/127\.0\.0\.1:<port>\/v1$/);
    expect(settings.apiKey).toMatch(/^\{file:[^}]+\}$/);
    expect(settings.apiKey).toContain("bridge-token");
  });

  it("Claude Code's token is the contents of the bridge-token file, not a value init printed", () => {
    expect(CLAUDE_ENV).toMatch(/^ANTHROPIC_AUTH_TOKEN=<the contents of your bridge-token file>$/m);
    expect(CLAUDE_ENV).not.toContain("printed");
    expect(TOKEN_FILE).toMatch(/\/bridge-token$/);
  });
});
