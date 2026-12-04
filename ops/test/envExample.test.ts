import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isSecretName, parseDotEnv } from "../src/env.ts";
import { SETTING_GROUPS } from "../src/preflight.ts";
import { COMPOSE_ENV_NAMES, SERVICE_ENV } from "../src/vpsEnv.ts";
import { REPO_ROOT } from "./helpers.ts";

const { values, badLines } = parseDotEnv(readFileSync(join(REPO_ROOT, ".env.example"), "utf8"));

describe(".env.example", () => {
  it("parses, and lists every name preflight, vps-env and compose read", () => {
    expect(badLines).toEqual([]);
    const names = [...SETTING_GROUPS.flatMap((g) => [...g.required, ...g.optional]), ...Object.values(SERVICE_ENV).flatMap((s) => s.names), ...COMPOSE_ENV_NAMES];
    expect(names.filter((n) => !values.has(n))).toEqual([]);
  });

  it("holds no secret: every key, token and keyed URL is empty, and no 64-hex value anywhere", () => {
    for (const [name, value] of values) {
      if (isSecretName(name)) expect(`${name}=${value}`).toBe(`${name}=`);
      expect(value).not.toMatch(/[0-9a-fA-F]{64}/);
    }
  });

  it("keeps the gateway's provider key out: it lives only in the gateway's Phala secrets file", () => {
    expect(values.has("REDPILL_API_KEY")).toBe(false);
    expect(SETTING_GROUPS.flatMap((g) => [...g.required, ...g.optional])).not.toContain("REDPILL_API_KEY");
  });

  it("no longer carries names that no code reads", () => {
    for (const name of ["HEDERA_OPERATOR_ID", "HEDERA_OPERATOR_KEY", "USDC_TOKEN_ID", "SAUCER_USDC_TOKEN_ID", "X402_FACILITATOR_URL"]) expect(values.has(name)).toBe(false); // gitleaks:allow (setting names, no value)
  });
});
