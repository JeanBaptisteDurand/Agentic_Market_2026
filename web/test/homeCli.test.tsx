import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { SITE } from "../src/config.ts";
import { fakeClient } from "./fakeClient.ts";

describe("the home page's install command", () => {
  it("says the CLI is not on npm yet, and offers no copy button for it, until the build says it is published", async () => {
    expect(SITE.cliPublished).toBe(false);
    window.history.replaceState(null, "", "/");
    render(<App client={fakeClient()} />);
    expect(await screen.findByText(/Not published on npm yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy the command" })).toBeNull();
  });
});
