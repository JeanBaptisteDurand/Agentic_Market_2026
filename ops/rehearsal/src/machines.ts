/**
 * A sealed machine on the local network, with the kit's REAL edges (Hedera SDK, mirror node,
 * relay, ERC-8004, the operator's registry calls) and one stand-in: the TEE (the kit's mock
 * attester, serving a compose built by our compose builders), whose quote the route C verifier
 * "verifies" by parsing it (the only non-real check: Intel's signature).
 *
 * Then the operator's admission with `enclave/deploy` (planAdmission, runAdmission: funding of the
 * hollow account, the proof on `machines`, the verifier's EIP-712 signature, `admitAttested`, the
 * verdict), after the platform allowed the image with OUR forge script `AllowImage.s.sol`.
 */
import { execFileSync } from "node:child_process";
import { hexToBytes, type Hex } from "viem";
import { createJsonRpcClient, createMirrorNodeClient } from "@am/sdk";
import type { LocalAccount, Role } from "./accounts.ts";
import { REHEARSAL_ENV, REPO_ROOT } from "./env.ts";
import { step } from "./results.ts";
import { broadcastGas } from "./setup.ts";

type Kit = typeof import("../../../enclave/kit/src/index.ts");
type Deploy = typeof import("../../../enclave/deploy/src/index.ts");
type MachineT = import("../../../enclave/kit/src/index.ts").Machine;

export type LocalMachine = {
  role: string;
  port: number;
  url: string;
  machine: MachineT;
  logs: string[];
  started: Promise<void>;
  close(): void;
};

export async function kit(): Promise<Kit> {
  return import("../../../enclave/kit/src/index.ts");
}
export async function deployPkg(): Promise<Deploy> {
  return import("../../../enclave/deploy/src/index.ts");
}

export const localRelays = [{ url: REHEARSAL_ENV.HEDERA_JSON_RPC_URL, label: "local relay" }];

/**
 * The workstation's chain reads (`chainReadsFrom` of `packages/cli`) on the local relay. Our clients
 * refuse any chain but the sdk's `HEDERA_TESTNET.chainId` (296 on testnet; the profile points it at 298):
 * `chainId()` asks the relay and refuses anything but the local 298. Every other read is the real one.
 * Docs: rehearsal.md B11 (the primitive compared until § 7, when this answered 296).
 */
export async function localChainReads(contracts: { enclaveRegistry: string; skillRegistry: string | null; receiptVotes: string | null }): Promise<import("../../../packages/cli/src/chain.ts").ChainReads> {
  const cli = await import("../../../packages/cli/src/chain.ts");
  const sdk = await import("@am/sdk");
  const reads = cli.chainReadsFrom({ rpc: localRpc(), mirror: localMirror(), contracts, identityRegistry: sdk.HEDERA_TESTNET_EXTERNAL.erc8004.identity });
  return {
    ...reads,
    // B11, removed in § 7: the CLI's check now compares with the sdk's network object, which the profile points at
    // 298, so the relay's real answer goes through (refused here if it is not the local network's)
    async chainId() {
      const id = await reads.chainId();
      if (id !== 298) throw new Error(`the local relay answers chain ${id}, not 298: refused`);
      return id;
    },
  };
}

/** Serves a fetch handler on 127.0.0.1 (`@hono/node-server`, the gateway's own copy). */
export async function serveFetch(fetchFn: (request: Request) => Response | Promise<Response>, port: number): Promise<{ close(): void }> {
  const { serve } = await import("../../../enclave/gateway/node_modules/@hono/node-server/dist/index.mjs");
  const server = serve({ fetch: fetchFn, port, hostname: "127.0.0.1" });
  return { close: () => void server.close() };
}
export const localRpc = () => createJsonRpcClient({ relays: localRelays, timeoutMs: 60_000 });
export const localMirror = () => createMirrorNodeClient({ baseUrl: REHEARSAL_ENV.MIRROR_NODE_URL });

/** Boots a machine (kit `Machine` with its real edges and the mock TEE) and serves it on `port`. */
/**
 * The machines' look-up of a payer's transaction after a lost facilitator answer (on, as in the image). Off,
 * a machine answers as the code before the fix did ("absent": 402, nothing charged), for the chaos run's
 * before/after (docs/chaos.md § 4, C1).
 */
export const settlementLookupSwitch = { on: true };

export async function bootMachine(input: {
  role: string;
  appCompose: string;
  port: number;
  enclaveRegistry: string;
  operator: LocalAccount;
  facilitators: ConstructorParameters<Kit["PaymentGate"]>[0]["facilitators"];
  skillVersion?: string;
  /** Serve the machine's app on `port` (false: the role serves it, e.g. the fleet host). */
  serve?: boolean;
  /** Start the boot right away (default true). */
  start?: boolean;
  /** More of the kit's `MachineConfig` (the gateway's 12 MB limit, a skill's limits, per-payer bounds). */
  config?: { maxSealedBytes?: number; maxInFlightPerPayer?: number; requestTimeoutMs?: number; maxConcurrentSealed?: number; billedErrorCoolDownMs?: number; services?: Array<{ name: string; endpoint: string }>; name?: string };
}): Promise<LocalMachine & { log: ReturnType<Kit["createLogger"]> }> {
  const k = await kit();
  const keys = await k.createMachineKeys();
  const logs: string[] = [];
  const log = k.createLogger({ sink: (line) => logs.push(line), base: { role: input.role } });
  const rpcUrls = [REHEARSAL_ENV.HEDERA_JSON_RPC_URL];
  let machine: MachineT | null = null;
  // as the image's runtime: a lost facilitator answer is checked on the mirror node (docs/chaos.md § 4, C1);
  // the chaos run turns it off for one call (`settlementLookupSwitch`) to show the code before the fix
  const realLookup = k.mirrorSettlementLookup({ mirror: createMirrorNodeClient({ baseUrl: REHEARSAL_ENV.MIRROR_NODE_URL, timeoutMs: 4_000 }) });
  const settlementLookup: typeof realLookup = (lookupInput) => (settlementLookupSwitch.on ? realLookup(lookupInput) : Promise.resolve({ verdict: "absent" as const, consensusAt: null }));
  const payments = new k.PaymentGate({ facilitators: input.facilitators, payTo: () => machine?.payTo ?? null, log, settlementLookup });
  const url = `http://127.0.0.1:${input.port}`;
  machine = await k.Machine.create(
    {
      role: input.role,
      ...(input.skillVersion ? { skillVersion: input.skillVersion } : {}),
      imageVersion: "0.1.0-rehearsal",
      publicUrl: url,
      enclaveRegistry: input.enclaveRegistry,
      identity: { name: input.config?.name ?? `rehearsal ${input.role}`, description: "A machine of the local rehearsal (mock TEE).", services: input.config?.services ?? [{ name: "x402", endpoint: `${url}/sealed/v1` }] },
      pollMs: { funding: 1500, admission: 2000, retry: 2000 },
      operator: input.operator.evmAddress,
      ...(input.config?.maxSealedBytes !== undefined ? { maxSealedBytes: input.config.maxSealedBytes } : {}),
      ...(input.config?.maxInFlightPerPayer !== undefined ? { maxInFlightPerPayer: input.config.maxInFlightPerPayer } : {}),
      ...(input.config?.requestTimeoutMs !== undefined ? { requestTimeoutMs: input.config.requestTimeoutMs } : {}),
      ...(input.config?.maxConcurrentSealed !== undefined ? { maxConcurrentSealed: input.config.maxConcurrentSealed } : {}),
      ...(input.config?.billedErrorCoolDownMs !== undefined ? { billedErrorCoolDownMs: input.config.billedErrorCoolDownMs } : {}),
    },
    {
      keys,
      attester: k.createMockAttester({ appCompose: input.appCompose }),
      hedera: k.createHederaOps({ keys, mirrorBaseUrl: REHEARSAL_ENV.MIRROR_NODE_URL }),
      admission: k.createAdmissionReader({ rpc: localRpc(), enclaveRegistry: input.enclaveRegistry }),
      erc8004: k.createErc8004Ops({ keys, rpcUrls }),
      registry: k.createRegistryOperatorOps({ keys, rpcUrls, enclaveRegistry: input.enclaveRegistry }),
      payments,
      payers: k.createPayerDirectory({ mirror: localMirror() }),
      log,
    },
  );
  const server = input.serve === false ? null : k.serveMachine(machine, input.port, log);
  const m = machine;
  let started: Promise<void> | null = input.start === false ? null : m.start();
  return {
    role: input.role,
    port: input.port,
    url,
    machine: m,
    logs,
    log,
    get started() {
      return (started ??= m.start());
    },
    close: () => (m.stop(), server?.close()),
  };
}

/** `forge script script/AllowImage.s.sol` (OUR script, platform key) in the guarded local mode. */
export function allowImage(input: { role: string; doc: { quote: string; composeHash: string }; platform: LocalAccount; enclaveRegistry: string }, k: Kit): { out: string; gas: string; txs: string[] } {
  const r = k.parseTdxQuote(hexToBytes(input.doc.quote as Hex));
  const out = execFileSync(`${process.env["HOME"]}/.foundry/bin/forge`, ["script", "script/AllowImage.s.sol:AllowImage", "--rpc-url", REHEARSAL_ENV.HEDERA_JSON_RPC_URL, "--broadcast", "--slow"], {
    cwd: `${REPO_ROOT}contracts`,
    encoding: "utf8",
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      // the setting AND both URLs on this machine: HederaTestnet.isLocalRehearsal checks them (the --rpc-url above is the same relay URL)
      ...REHEARSAL_ENV,
      ROLE: input.role,
      MRTD: r.mrTd,
      RTMR0: r.rtMr0,
      RTMR1: r.rtMr1,
      RTMR2: r.rtMr2,
      COMPOSE_HASH: input.doc.composeHash,
      PLATFORM_PRIVATE_KEY: input.platform.keyHex,
      ENCLAVE_REGISTRY_ADDRESS: input.enclaveRegistry,
    },
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  const gas = broadcastGas("AllowImage.s.sol");
  return { out, gas: gas.map((g) => `${g.fn ?? ""}=${g.gasUsed}`).join(" "), txs: gas.map((g) => g.hash) };
}

/** The route C verifier of the rehearsal: the quote "verified" by parsing it (the mock TEE has no Intel signature). */
export function parsingVerifier(k: Kit, doc: { reportData: string }) {
  return {
    async verify(quote: Uint8Array) {
      const r = k.parseTdxQuote(quote);
      return { status: "UpToDate", reportData: `${doc.reportData}${"00".repeat(32)}` as Hex, measurements: { mrTd: r.mrTd, rtMr0: r.rtMr0, rtMr1: r.rtMr1, rtMr2: r.rtMr2, rtMr3: r.rtMr3 } };
    },
  };
}

/**
 * `/attestation`, read again once after a reset: undici reuses an idle keep-alive socket that Node's
 * server (5 s keep-alive) may be closing at that very moment (ECONNRESET), between two reads seconds apart.
 */
export async function fetchAttestationRetrying(d: Deploy, url: string): ReturnType<Deploy["fetchAttestation"]> {
  try {
    return await d.fetchAttestation(url);
  } catch {
    await new Promise((r) => setTimeout(r, 500));
    return d.fetchAttestation(url);
  }
}

/** Allows the image, then admits the machine by route C with the deploy package, as the operator. */
export async function admitMachine(
  flow: string,
  m: LocalMachine,
  ctx: { accounts: Record<Role, LocalAccount>; enclaveRegistry: `0x${string}`; machinesTopic: string; expectedComposeHash?: Hex },
): Promise<boolean> {
  const k = await kit();
  const d = await deployPkg();
  const doc = await fetchAttestationRetrying(d, m.url);
  const allowed = await step(flow, `AllowImage.s.sol for ${m.role} (allowOs + allowImage, platform key)`, async () => {
    const r = allowImage({ role: m.role, doc, platform: ctx.accounts.platform, enclaveRegistry: ctx.enclaveRegistry }, k);
    return { value: true, txs: r.txs, gas: r.gas, readback: r.out.split("\n").filter((l) => /role /.test(l)).join(" ").trim() };
  });
  if (!allowed) return false;
  const reads = d.createAdmissionReads({ rpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL], enclaveRegistry: ctx.enclaveRegistry, mirrorBaseUrl: REHEARSAL_ENV.MIRROR_NODE_URL });
  const plan = await step(flow, `planAdmission ${m.role} (route C, every check offline and on chain)`, async () => {
    const p = await d.planAdmission(doc, { machineUrl: m.url, role: m.role, route: "C", vmSize: "tdx.small", reads, ...(ctx.expectedComposeHash ? { expectedComposeHash: ctx.expectedComposeHash } : {}) });
    const failed = p.checks.filter((c) => !c.ok);
    if (failed.length) throw new Error(`checks failed: ${failed.map((c) => `${c.name} (${c.detail})`).join("; ")}`);
    return { value: p, readback: `${p.checks.length} checks ok, imageId ${p.imageId}` };
  });
  if (!plan) return false;
  const result = await step(flow, `runAdmission ${m.role}: 25 HBAR to the machine's EVM address (hollow account), proof on machines, admitAttested, verdict`, async () => {
    const writes = d.createAdmissionWrites({
      rpcUrls: [REHEARSAL_ENV.HEDERA_JSON_RPC_URL],
      enclaveRegistry: ctx.enclaveRegistry,
      operatorId: ctx.accounts.operator.accountId,
      operatorKey: ctx.accounts.operator.keyHex,
      machinesTopicKey: ctx.accounts.platform.keyHex,
    });
    const r = await d.runAdmission(doc, plan, {
      dryRun: false,
      reads,
      writes,
      verifier: parsingVerifier(k, doc),
      signer: d.createAdmissionSigner(ctx.accounts.machineVerifier.keyHex),
      machinesTopic: ctx.machinesTopic,
      enclaveRegistry: ctx.enclaveRegistry,
    });
    return {
      value: r,
      txs: [r.funded?.txId, r.admission?.txHash].filter((x): x is string => typeof x === "string"),
      readback: `admitted until ${r.admission?.expiresAt}, proof seq ${r.proofSequence}, verdict seq ${r.verdictSequence}`,
    };
  });
  return result !== null;
}

/** Waits until the machine's boot is done (or the time is up), then reads what it did on chain. */
export async function machineState(m: LocalMachine, timeoutMs = 180_000): Promise<{ done: boolean }> {
  const done = await Promise.race([m.started.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs).unref())]);
  return { done };
}
