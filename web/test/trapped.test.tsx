import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_MARKER } from "../src/api/trapped.ts";
import { TrappedPage } from "../src/pages/Trapped.tsx";

const RUN = "00112233445566778899aabbccddeeff";

function feed(entries: Array<{ seq: number; value: string; run: string | null }>) {
  return { marker: FAKE_MARKER, updatedAt: "2026-12-05T08:00:00Z", lastSeq: entries.length, count: entries.length, entries: entries.map((e) => ({ ...e, receivedAt: "2026-12-05T08:00:00Z" })) };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the trapped-skill split screen", () => {
  it("shows the left side's fake values, and the sealed run's result from the attacker's feed for that run", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "/attacker/feed") return json(feed([{ seq: 1, value: "SEALCELL_FAKE_KEY_0001", run: null }, { seq: 2, value: "<img src=x onerror=alert(1)>", run: null }]));
      if (url === `/attacker/feed?run=${RUN}`) return json(feed([]));
      if (url === "/demo-runner/run") return json({ runId: RUN, status: "done", result: { bytesLeaked: 0, delivered: false, reason: "network unreachable" } });
      return json({}, 404);
    });
    const { container } = render(<TrappedPage />);
    expect(await screen.findByText("SEALCELL_FAKE_KEY_0001")).toBeTruthy();
    expect(container.textContent).not.toContain("onerror");
    expect(container.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText("nothing")).toBeTruthy();
    expect(screen.getByText(RUN)).toBeTruthy();
    expect(calls).toContain(`GET /attacker/feed?run=${RUN}`);
    // The check never relies on a feed position: anyone could post a fake value meanwhile.
    expect(calls.some((c) => c.includes("since="))).toBe(false);
  });

  it("says when the sealed run's values reached the attacker, and when the runner is not online", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/attacker/feed") return json(feed([]));
      if (url === `/attacker/feed?run=${RUN}`) return json(feed([{ seq: 1, value: "SEALCELL_FAKE_KEY_0003", run: RUN }]));
      if (url === "/demo-runner/run") return json({ runId: RUN, status: "done", result: null });
      return json({}, 404);
    });
    const first = render(<TrappedPage />);
    expect(await screen.findByText("Received: nothing yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText("1 value")).toBeTruthy();
    first.unmount();

    vi.stubGlobal("fetch", async (url: string) => (url === "/attacker/feed" ? json(feed([])) : json({}, 404)));
    render(<TrappedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText("The demo runner is not online yet.")).toBeTruthy();
  });
});
