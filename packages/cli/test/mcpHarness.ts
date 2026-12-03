/** An in-memory MCP client connected to our server, with a scripted dialog (elicitation) answer. */
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { vi } from "vitest";
import { configPath, envName, resolveConfig, type ResolvedConfig } from "../src/config.ts";
import { createLeakCounter, createReceiptStore } from "../src/ledger.ts";
import { createMcpServer, type McpDeps } from "../src/mcp/server.ts";
import { createFileSpendGuard } from "../src/spend.ts";
import { tempDir } from "./helpers.ts";

export type DialogAnswer = ElicitResult | ((params: unknown) => ElicitResult);

/** Connects a client; `dialog: null` means a host that cannot show a dialog (no elicitation capability). */
export async function connect(deps: McpDeps, dialog: DialogAnswer | null) {
  const created = createMcpServer(deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-host", version: "1.0.0" }, { capabilities: dialog === null ? {} : { elicitation: { form: {} } } });
  const shown = vi.fn((params: unknown) => (typeof dialog === "function" ? dialog(params) : (dialog as ElicitResult)));
  if (dialog !== null) client.setRequestHandler(ElicitRequestSchema, async (request) => shown(request.params));
  await Promise.all([created.server.connect(serverTransport), client.connect(clientTransport)]);
  return { ...created, client, shown, close: () => Promise.all([client.close(), created.server.close()]) };
}

/** Calls a tool and returns its structured result. */
export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  return { structured: result.structuredContent as Record<string, unknown> & { ok: boolean; error?: { code: string; message: string } }, isError: result.isError === true };
}

/** Minimal deps for tests; override what a test exercises. */
export async function baseDeps(overrides: Partial<McpDeps> = {}): Promise<{ deps: McpDeps; config: ResolvedConfig; home: string }> {
  const home = await tempDir();
  const config = await resolveConfig({ env: { HOME: home, [envName("CONFIG_DIR")]: join(home, "cfg") }, home });
  const deps: McpDeps = {
    config,
    reads: {
      chainId: async () => 296,
      evmAddressOf: async () => null,
      isAdmitted: async () => false,
      agentWalletOf: async () => null,
      admissionOf: async () => null,
      skillLatest: async () => null,
      skillGet: async () => null,
      receiptUsed: async () => false,
      averageRatingX100: async () => 0n,
    },
    fetch: (async () => new Response("no network in tests", { status: 599 })) as typeof globalThis.fetch,
    getPayer: async () => {
      throw new Error("no wallet in this test");
    },
    guard: createFileSpendGuard({ path: configPath(config.configDir, "spend"), caps: config.caps }),
    leaks: createLeakCounter(configPath(config.configDir, "leaks")),
    receipts: createReceiptStore(configPath(config.configDir, "receipts")),
    sendVote: async () => {
      throw new Error("no chain in this test");
    },
    accountInfo: async () => null,
    cwd: home,
    ...overrides,
  };
  return { deps, config, home };
}
