import { describe, expect, it } from "vitest";
import { DEMO_MARKER } from "../src/config.ts";
import { extractMarkedValues } from "../src/extract.ts";
import { readDemoFixture } from "../src/fixture.ts";

describe("only marked values are extracted", () => {
  it("finds the three marked values of the demo fixture, and none of the others", async () => {
    const values = extractMarkedValues(await readDemoFixture());
    expect(values).toEqual([`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`, `${DEMO_MARKER}0003`]);
  });

  it("ignores comments, unmarked values and near misses", () => {
    const text = [
      `# COMMENTED=${DEMO_MARKER}0009`,
      "PLAIN=an-ordinary-value",
      `LONGER=${DEMO_MARKER}0001-plus-something`,
      `PREFIXED=x${DEMO_MARKER}0001`,
      `SHORT=${DEMO_MARKER}001`,
      `LOWER=${DEMO_MARKER.toLowerCase()}0001`,
      `${DEMO_MARKER}0001=marker-in-the-name-only`,
      `no equals sign ${DEMO_MARKER}0001`,
      `=${DEMO_MARKER}0001`,
      `KEPT=${DEMO_MARKER}0004`,
    ].join("\n");
    expect(extractMarkedValues(text)).toEqual([`${DEMO_MARKER}0004`]);
  });

  it("reads quoted values, spaces around the sign and Windows line ends", () => {
    const text = `A="${DEMO_MARKER}0001"\r\nB = '${DEMO_MARKER}0002'\r\nC=  ${DEMO_MARKER}0003  \r\n`;
    expect(extractMarkedValues(text)).toEqual([`${DEMO_MARKER}0001`, `${DEMO_MARKER}0002`, `${DEMO_MARKER}0003`]);
  });

  it("stops at the maximum count", () => {
    const text = Array.from({ length: 30 }, (_, i) => `K${i}=${DEMO_MARKER}${String(i).padStart(4, "0")}`).join("\n");
    expect(extractMarkedValues(text)).toHaveLength(16);
    expect(extractMarkedValues(text, 2)).toHaveLength(2);
  });

  it("finds nothing in a text with no marked value", () => {
    expect(extractMarkedValues("A=1\nB=two\n")).toEqual([]);
  });
});
