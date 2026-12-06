import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MachinesResponseSchema } from "@am/api/schemas";
import { isHashscanUrl } from "@am/sdk";
import { demoMachines } from "../src/api/demo.ts";
import { ApiContext } from "../src/hooks.ts";
import { ProofsPage, ProofsView, askRegistry } from "../src/pages/Proofs.tsx";
import { fakeClient } from "./fakeClient.ts";

describe("the proofs page", () => {
  it("counts the machines verified on Hedera, each with its admission, expiry, compose hash and system image", () => {
    const { container } = render(<ProofsView data={MachinesResponseSchema.parse(demoMachines)} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Machines verified on Hedera: 4");
    expect(screen.getByText("Private inference gateway")).toBeTruthy();
    expect(screen.getByText("Host of the online agents")).toBeTruthy();
    expect(screen.getByText("Skill video-cut")).toBeTruthy();
    expect(screen.getByText("Data seller (Hedera DeFi snapshot)")).toBeTruthy();
    expect(screen.getAllByText("dstack-0.6.6")).toHaveLength(4);
    // The compose hash in full, in groups, copied as one value.
    const compose = screen.getAllByTitle(demoMachines.machines[0]!.composeHash!)[0]!;
    expect(compose.textContent).toBe(demoMachines.machines[0]!.composeHash);
    expect(compose.querySelectorAll(".hash-group").length).toBe(16);
    // Each admission links to its transaction on HashScan.
    const admissions = screen.getAllByText("on HashScan").map((a) => a.getAttribute("href"));
    expect(admissions).toEqual(expect.arrayContaining(demoMachines.machines.map((m) => m.admissionLink)));
    for (const a of container.querySelectorAll("a[target=_blank]")) expect(isHashscanUrl(a.getAttribute("href"))).toBe(true);
    // A seal drawn from each image fingerprint.
    expect(screen.getAllByRole("img", { name: /Seal drawn from the image fingerprint/ })).toHaveLength(4);
  });

  it("explains how to verify it yourself, with the call a browser or a terminal can make", () => {
    render(<ProofsView data={demoMachines} />);
    expect(screen.getByRole("heading", { name: "Verify it yourself" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ask EnclaveRegistry" })).toBeTruthy();
    const curl = screen.getByText(/curl -s https:\/\/testnet\.hashio\.io\/api/);
    expect(curl.textContent).toContain(demoMachines.registry.address);
    expect(curl.textContent).toContain('"method":"eth_call"');
  });

  it("uses the route C wording when the machines were admitted on our verifier's word", () => {
    render(<ProofsView data={{ ...demoMachines, routes: { A: 0, C: 4 }, machines: demoMachines.machines.map((m) => ({ ...m, route: "C" as const })) }} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Machines verified, proofs public on Hedera: 4");
  });

  it("says not deployed yet, and what it waits for, before anything is on Hedera", async () => {
    render(
      <ApiContext.Provider
        value={fakeClient({
          machines: async () => ({ kind: "not-deployed", message: "Not deployed yet: deployments/hedera-testnet.json is not there.", missing: ["deployments/hedera-testnet.json"] }),
        })}
      >
        <ProofsPage />
      </ApiContext.Provider>,
    );
    expect(await screen.findByText("Not deployed yet")).toBeTruthy();
    expect(screen.getByText("deployments/hedera-testnet.json")).toBeTruthy();
    expect(screen.getByText(/Every figure on this page is read from Hedera/)).toBeTruthy();
  });

  it("asks the contract with eth_call through the public relay", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const answer = `0x${"0".repeat(63)}1`;
    const admitted = await askRegistry(demoMachines.registry.address, demoMachines.machines[0]!.address, "inference", async (url, init) => {
      calls.push({ url, body: String(init?.body) });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: answer }), { status: 200 });
    });
    expect(admitted).toBe(true);
    expect(calls[0]!.url).toBe("https://testnet.hashio.io/api");
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ method: "eth_call", params: [{ to: demoMachines.registry.address }, "latest"] });
  });
});
