/** Demo mode never says its example figures were read from Hedera or link to HashScan (the judges' read-through). */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { createDemoClient, demoMachines } from "../src/api/demo.ts";
import { ApiContext } from "../src/hooks.ts";
import { ProofsView } from "../src/pages/Proofs.tsx";

describe("demo mode's own words", () => {
  it("the footer says the figures are examples, not read from the mirror node nor linked to HashScan", () => {
    render(<App client={createDemoClient()} />);
    expect(screen.getByText(/These figures are examples, not read from Hedera testnet/)).toBeTruthy();
    expect(screen.queryByText(/nothing has run on Hedera testnet/)).toBeNull();
    expect(screen.queryByText(/Every figure here is read from the Hedera mirror node/)).toBeNull();
  });

  it("the Proofs page says its admission links are example text", () => {
    render(
      <ApiContext.Provider value={createDemoClient()}>
        <ProofsView data={demoMachines} />
      </ApiContext.Provider>,
    );
    expect(screen.getByText(/In this example data the links are shown as text marked \(example\)/)).toBeTruthy();
  });

  it("outside demo mode the Proofs page keeps its plain sentence", () => {
    render(<ProofsView data={demoMachines} />);
    expect(screen.queryByText(/In this example data/)).toBeNull();
    expect(screen.getByText(/Each machine above links to the transaction that admitted it/)).toBeTruthy();
  });
});
