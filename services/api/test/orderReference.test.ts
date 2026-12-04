/**
 * The threshold order's typed reference (recipes2 journal; the sdk's optional `born.reference`):
 * the agent detail gives `reference: { price, triggerPrice, source, at, link }`, from `born` when
 * the host set it at activation, else from the first `watch` decision that set it; null while
 * none is set; absent for any other template.
 */
import { describe, expect, it } from "vitest";
import { AgentDetailSchema } from "@am/sdk";
import { hashscanLinksOk, start, type Started } from "./helpers.ts";
import { ID, NOW, ts } from "./world.ts";

const REFERENCE = { price: "0.05036552", triggerPrice: "0.04986186" };
/** As the host writes them in a watch decision's data. */
const WATCH_DATA = { refPrice: REFERENCE.price, triggerPrice: REFERENCE.triggerPrice };

const watch = (turn: number, data: Record<string, string>) => ({
  v: 1,
  type: "decision",
  turn,
  decision: "watch",
  amount: null,
  tokenId: null,
  venue: null,
  reason: "Both oracles fresh and within 0.4 %; the price is above the trigger.",
  aiModel: null,
  aiReceiptHash: null,
  data: { ...data, amountIn: "1.00" },
});

/** The world's agent, born as `template`, with `born` changed by `more`. */
async function born(template: string, more: Record<string, unknown> = {}): Promise<Started> {
  return start({ prepare: (w) => w.mirror.editMessage(ID.journal, 1, (b) => ({ ...b, template, aiModel: null, ...more })) });
}

async function detailOf(s: Started) {
  await s.indexer.refresh();
  const r = await s.get(`/api/agents/dca-1?owner=${ID.owner}`);
  expect(r.status).toBe(200);
  expect(hashscanLinksOk(r.json)).toEqual({ ok: true, bad: [] });
  return AgentDetailSchema.parse(r.json);
}

describe("a threshold order's reference in the agent detail", () => {
  it("comes from born when the host set it at activation, with born's link", async () => {
    const s = await born("threshold-order", { reference: REFERENCE });
    // A later watch line with other numbers does not replace it (the reference never changes).
    s.world.mirror.addMessage(ID.journal, watch(8, { refPrice: "0.06", triggerPrice: "0.0594" }), ts(NOW - 60), ID.agent);
    const detail = await detailOf(s);
    expect(detail.reference).toMatchObject({ ...REFERENCE, source: "born" });
    expect(detail.reference?.link).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/\d+\.\d{9}$/);
  });

  it("comes from the first watch line that set it when born has none", async () => {
    const s = await born("threshold-order");
    s.world.mirror.addMessage(ID.journal, watch(7, { reason: "x" }), ts(NOW - 300), ID.agent);
    s.world.mirror.addMessage(ID.journal, watch(8, WATCH_DATA), ts(NOW - 120), ID.agent);
    s.world.mirror.addMessage(ID.journal, watch(9, { refPrice: "0.06", triggerPrice: "0.0594" }), ts(NOW - 60), ID.agent);
    const detail = await detailOf(s);
    expect(detail.reference).toEqual({ ...REFERENCE, source: "watch", at: new Date((NOW - 120) * 1000).toISOString(), link: expect.stringContaining("hashscan.io/testnet/transaction/") });
  });

  it("is null while none is set, and absent for another template", async () => {
    const s = await born("threshold-order");
    expect((await detailOf(s)).reference).toBeNull();
    const dca = await born("smart-dca-plus", { reference: REFERENCE });
    expect(await detailOf(dca)).not.toHaveProperty("reference");
  });

  it("keeps only plain decimal prices from a watch line", async () => {
    const s = await born("threshold-order");
    s.world.mirror.addMessage(ID.journal, watch(8, { refPrice: "0x1f", triggerPrice: "0.04986186" }), ts(NOW - 60), ID.agent);
    expect((await detailOf(s)).reference).toBeNull();
  });
});
