import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { SITE } from "../src/config.ts";
import { fakeClient } from "./fakeClient.ts";

describe("the home page's install command", () => {
  it("ships through our own one-line installer, with no npm name, and offers no copy button until the build says it is published", async () => {
    expect(SITE.cliPublished).toBe(false);
    window.history.replaceState(null, "", "/");
    render(<App client={fakeClient()} />);
    expect(await screen.findByText(/No npm package: our own one-line installer/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy the command" })).toBeNull();
  });
});
