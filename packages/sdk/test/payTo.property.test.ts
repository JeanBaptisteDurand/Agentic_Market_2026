/**
 * Property tests of the `payTo` check (I16, spec S3 § 2): before paying a machine, the bridge and
 * the MCP accept a 402 only if its `payTo` resolves to a key admitted now for the role, and that key
 * is the `agentWallet` of the machine's ERC-8004 identity. On random worlds of accounts (with or
 * without an ECDSA alias), admissions and identities, and with `payTo` written in any of its forms
 * (`0.0.n`, the long-zero address, the EVM alias, any letter case), the decision is the model's,
 * does not depend on the form, and is the same through the on-chain adapter (`payToReadsFromChain`).
 */
import fc from "fast-check";
import { decodeFunctionData, encodeFunctionResult, toHex, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { toLongZeroAddress } from "../src/ids.ts";
import { JsonRpcError, type JsonRpcClient } from "../src/jsonRpc.ts";
import { ENCLAVE_REGISTRY_READ_ABI, ERC8004_IDENTITY_READ_ABI, checkPayTo, payToReadsFromChain, type PayToDecision, type PayToReads } from "../src/payTo.ts";

const runs = (n: number) => Math.max(1, Math.round(n * Number(process.env.PROPERTY_SCALE ?? 1)));

const ZERO = "0x0000000000000000000000000000000000000000";
const REGISTRY = "0x00000000000000000000000000000000006b1a01";
const IDENTITY = "0x8004a818bfb912233c491871b3d84c89a494bd9e";

type Account = { num: number; alias: string | null };
type Wallet = { kind: "account"; index: number } | { kind: "random"; address: string } | { kind: "none" } | { kind: "zero" };
/** How the identity registry answers: `getAgentWallet`, or a revert and then `getMetadata` (20 bytes, or other bytes). */
type Registry = { revert: boolean; metadataLength: number | null };
type World = { accounts: Account[]; admitted: boolean[]; roleOfAdmission: string; wallets: Map<number, Wallet>; registry: Map<number, Registry> };

/** A random 20-byte address that is not long-zero (an ECDSA alias). */
const alias = fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => toHex(b)).filter((a) => !/^0x0{24}/.test(a));
const role = fc.oneof(fc.constantFrom("inference", "data-seller", "skill:video-cut"), fc.stringMatching(/^skill:[a-z][a-z0-9]{0,6}$/));

const world: fc.Arbitrary<World> = fc
  .uniqueArray(fc.record({ num: fc.oneof(fc.integer({ min: 1, max: 10_000_000 }), fc.integer({ min: 1, max: 2 ** 48 })), alias: fc.option(alias, { nil: null }) }), { minLength: 1, maxLength: 6, selector: (a) => a.num })
  .chain((accounts) =>
    fc.record({
      accounts: fc.constant(accounts),
      admitted: fc.array(fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, fc.constant(false)), { minLength: accounts.length, maxLength: accounts.length }),
      roleOfAdmission: fc.constantFrom("inference", "skill:video-cut"),
      wallets: fc
        .array(
          fc.tuple(
            fc.nat(9),
            fc.oneof(
              { weight: 4, arbitrary: fc.nat(accounts.length - 1).map((index) => ({ kind: "account" as const, index })) },
              alias.map((address) => ({ kind: "random" as const, address })),
              fc.constant({ kind: "none" as const }),
              fc.constant({ kind: "zero" as const }),
            ),
          ),
          { maxLength: 6 },
        )
        .map((entries) => new Map<number, Wallet>(entries)),
      registry: fc.array(fc.tuple(fc.nat(9), fc.record({ revert: fc.boolean(), metadataLength: fc.option(fc.constantFrom(0, 19, 20, 20, 21, 32), { nil: null }) })), { maxLength: 6 }).map((entries) => new Map(entries)),
    }),
  );

const resolved = (a: Account): string => a.alias ?? toLongZeroAddress(`0.0.${a.num}`);

/** Random case of the hex digits of an address. */
const recase = (address: string, flips: boolean[]) => `0x${[...address.slice(2)].map((c, i) => (flips[i % flips.length] ? c.toUpperCase() : c)).join("")}`;

type Form = "id" | "long-zero" | "alias" | "unknown-id" | "foreign-alias" | "garbage";
/** Ids whose wallet is the account `target` (so that admitted, matching cases come often). */
const aimedAt = (w: World, target: number) => [...w.wallets].filter(([, x]) => x.kind === "account" && x.index === target).map(([id]) => id);
const payToInput = (w: World) =>
  fc.nat(w.accounts.length - 1).chain((target) =>
    fc.record({
      target: fc.constant(target),
      form: fc.constantFrom<Form>("id", "long-zero", "alias", "alias", "unknown-id", "foreign-alias", "garbage"),
      flips: fc.array(fc.boolean(), { minLength: 1, maxLength: 40 }),
      foreign: alias,
      garbage: fc.oneof(fc.constantFrom("", "0.0", "0.0.01", "0x", "0X0000000000000000000000000000000000001549", "0.0.-1", " 0.0.5", "0x00000000000000000000000000000000000015490"), fc.string({ maxLength: 20 })),
      role: fc.oneof({ weight: 4, arbitrary: fc.constant(w.roleOfAdmission) }, role),
      agentId: fc.oneof(
        { weight: aimedAt(w, target).length > 0 ? 6 : 0, arbitrary: fc.constantFrom(...aimedAt(w, target), 0) },
        { weight: 3, arbitrary: fc.nat(9) },
        { weight: 1, arbitrary: fc.constantFrom<number | string | bigint | null>(null, -1, 1.5, "01", "-1", "", "x", -1n) },
      ),
      agentIdAs: fc.constantFrom("number", "bigint", "string"),
    }),
  );

function payToOf(w: World, p: { target: number; form: Form; flips: boolean[]; foreign: string; garbage: string }): string {
  const a = w.accounts[p.target]!;
  switch (p.form) {
    case "id":
      return `0.0.${a.num}`;
    case "long-zero":
      return recase(toLongZeroAddress(`0.0.${a.num}`), p.flips);
    case "alias":
      return recase(resolved(a), p.flips);
    case "unknown-id":
      return `0.0.${2 ** 49 + p.target}`;
    case "foreign-alias":
      return recase(p.foreign, p.flips);
    case "garbage":
      return p.garbage;
  }
}

function agentIdOf(p: { agentId: number | string | bigint | null; agentIdAs: string }): bigint | number | string | null {
  if (typeof p.agentId !== "number" || !Number.isInteger(p.agentId) || p.agentId < 0) return p.agentId;
  return p.agentIdAs === "bigint" ? BigInt(p.agentId) : p.agentIdAs === "string" ? String(p.agentId) : p.agentId;
}

/** The wallet of an identity as the registry holds it (null: none). */
function walletOf(w: World, agentId: bigint): string | null {
  const wallet = agentId < 10n ? w.wallets.get(Number(agentId)) : undefined;
  if (wallet === undefined || wallet.kind === "none") return null;
  if (wallet.kind === "zero") return ZERO;
  return wallet.kind === "account" ? resolved(w.accounts[wallet.index]!) : wallet.address;
}

/** The reads as the PayToReads contract describes them (the model). */
function modelReads(w: World): PayToReads {
  return {
    evmAddressOf: async (id) => {
      const a = w.accounts.find((x) => `0.0.${x.num}` === id);
      return a ? resolved(a) : null;
    },
    isAdmitted: async (address, r) => r === w.roleOfAdmission && w.accounts.some((a, i) => w.admitted[i] && resolved(a) === address),
    agentWalletOf: async (agentId) => {
      const wallet = walletOf(w, agentId);
      if (wallet === null) return null;
      const reg = w.registry.get(Number(agentId));
      // the adapter falls back to getMetadata, which only gives an address when it holds 20 bytes
      if (reg?.revert && reg.metadataLength !== 20) return null;
      return wallet === ZERO ? null : wallet;
    },
  };
}

/** The decision written from the spec (the oracle). */
function expected(w: World, input: { payTo: string; role: string; agentId: bigint | number | string | null }, form: Form): PayToDecision["ok"] | string {
  if (!/^(inference|data-seller|skill:[a-z][a-z0-9]*(-[a-z0-9]+)*)$/.test(input.role)) return "invalid-role";
  let address: string;
  if (form === "garbage") {
    if (/^0x[0-9a-fA-F]{40}$/.test(input.payTo) || /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(input.payTo)) return "skip";
    return "invalid-pay-to";
  }
  if (form === "unknown-id") return "unknown-account";
  if (form === "foreign-alias") address = input.payTo.toLowerCase();
  else address = resolved(w.accounts.find((a) => input.payTo === `0.0.${a.num}` || input.payTo.toLowerCase() === toLongZeroAddress(`0.0.${a.num}`) || input.payTo.toLowerCase() === resolved(a))!);
  if (!(input.role === w.roleOfAdmission && w.accounts.some((a, i) => w.admitted[i] && resolved(a) === address))) return "not-admitted";
  const id = input.agentId;
  const agentId = typeof id === "bigint" ? (id >= 0n ? id : null) : typeof id === "number" ? (Number.isSafeInteger(id) && id >= 0 ? BigInt(id) : null) : typeof id === "string" && /^(0|[1-9]\d*)$/.test(id) ? BigInt(id) : null;
  if (agentId === null) return "no-agent-id";
  const wallet = walletOf(w, agentId);
  const reg = w.registry.get(Number(agentId));
  if (wallet === null || wallet === ZERO || (reg?.revert && reg.metadataLength !== 20)) return "no-agent-wallet";
  return wallet === address ? true : "wallet-mismatch";
}

const verdict = (d: PayToDecision) => (d.ok ? true : d.reason);

/** A fake relay and mirror node: `eth_call` decoded with the real ABIs, answered from the world. */
function chain(w: World): { reads: PayToReads; admittedAsked: string[] } {
  const admittedAsked: string[] = [];
  const rpc: JsonRpcClient = {
    request: async () => {
      throw new Error("not used");
    },
    async ethCall({ to, data }: { to: string; data: Hex }): Promise<Hex> {
      if (to === REGISTRY) {
        const call = decodeFunctionData({ abi: ENCLAVE_REGISTRY_READ_ABI, data });
        const [key, r] = call.args as [Hex, string];
        admittedAsked.push(key);
        const admitted = r === w.roleOfAdmission && w.accounts.some((a, i) => w.admitted[i] && resolved(a) === key.toLowerCase());
        return encodeFunctionResult({ abi: ENCLAVE_REGISTRY_READ_ABI, functionName: "isAdmitted", result: admitted });
      }
      if (to === IDENTITY) {
        const call = decodeFunctionData({ abi: ERC8004_IDENTITY_READ_ABI, data });
        const agentId = call.args[0] as bigint;
        const wallet = walletOf(w, agentId) ?? ZERO;
        const reg = w.registry.get(Number(agentId));
        if (call.functionName === "getAgentWallet") {
          if (reg?.revert) throw new JsonRpcError("execution reverted", 3, "0x");
          return encodeFunctionResult({ abi: ERC8004_IDENTITY_READ_ABI, functionName: "getAgentWallet", result: wallet as Hex });
        }
        const length = reg?.metadataLength ?? 0;
        const bytes = length === 20 ? (wallet as Hex) : toHex(new Uint8Array(length).fill(0xab));
        return encodeFunctionResult({ abi: ERC8004_IDENTITY_READ_ABI, functionName: "getMetadata", result: bytes });
      }
      throw new Error(`unexpected eth_call to ${to}`);
    },
  } as unknown as JsonRpcClient;
  const model = modelReads(w);
  return { reads: payToReadsFromChain({ rpc, mirror: { getEvmAddress: async (id: string) => (await model.evmAddressOf(id)) as `0x${string}` | null }, enclaveRegistry: REGISTRY, identityRegistry: IDENTITY }), admittedAsked };
}

describe("checkPayTo (properties)", () => {
  it("decides as the spec says, for every form of payTo, agent id and world", async () => {
    await fc.assert(
      fc.asyncProperty(world.chain((w) => fc.tuple(fc.constant(w), payToInput(w))), async ([w, p]) => {
        const input = { payTo: payToOf(w, p), role: p.role, agentId: agentIdOf(p) };
        const want = expected(w, input, p.form);
        fc.pre(want !== "skip");
        const decision = await checkPayTo(input, modelReads(w));
        expect(verdict(decision)).toBe(want);
        if (decision.ok) {
          expect(decision.address).toBe(decision.address.toLowerCase());
          expect(decision.address).toBe(resolved(w.accounts[p.target]!));
        } else {
          expect(decision.message.startsWith("payment refused, nothing signed: ")).toBe(true);
        }
      }),
      { numRuns: runs(1000) },
    );
  });

  it("gives the same decision for 0.0.n, its long-zero address and its EVM alias, in any letter case", async () => {
    await fc.assert(
      fc.asyncProperty(world.chain((w) => fc.tuple(fc.constant(w), payToInput(w), fc.array(fc.boolean(), { minLength: 40, maxLength: 40 }))), async ([w, p, flips]) => {
        const a = w.accounts[p.target]!;
        const input = { role: p.role, agentId: agentIdOf(p) };
        const forms = [`0.0.${a.num}`, recase(toLongZeroAddress(`0.0.${a.num}`), flips), toLongZeroAddress(`0.0.${a.num}`).toUpperCase().replace("0X", "0x"), recase(resolved(a), flips)];
        const decisions = await Promise.all(forms.map((payTo) => checkPayTo({ payTo, ...input }, modelReads(w))));
        // the same verdict and payee (the refusal message quotes payTo as given)
        const outcome = (d: PayToDecision) => (d.ok ? d.address : d.reason);
        for (const d of decisions) expect(outcome(d)).toBe(outcome(decisions[0]!));
      }),
      { numRuns: runs(500) },
    );
  });

  it("fails closed: a read that throws gives lookup-failed, never ok; a decision that did not need it is unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(world.chain((w) => fc.tuple(fc.constant(w), payToInput(w), fc.constantFrom("evmAddressOf", "isAdmitted", "agentWalletOf"))), async ([w, p, broken]) => {
        let called = false;
        const reads = { ...modelReads(w), [broken]: async () => ((called = true), Promise.reject(new Error("relay down"))) } as PayToReads;
        const input = { payTo: payToOf(w, p), role: p.role, agentId: agentIdOf(p) };
        const decision = await checkPayTo(input, reads);
        if (called) expect(verdict(decision)).toBe("lookup-failed");
        else expect(verdict(decision)).toBe(verdict(await checkPayTo(input, modelReads(w))));
      }),
      { numRuns: runs(300) },
    );
  });
});

describe("payToReadsFromChain (properties)", () => {
  it("decides through eth_call exactly as through the model, and asks the registry about the payee itself", async () => {
    await fc.assert(
      fc.asyncProperty(world.chain((w) => fc.tuple(fc.constant(w), payToInput(w))), async ([w, p]) => {
        const input = { payTo: payToOf(w, p), role: p.role, agentId: agentIdOf(p) };
        const onChain = chain(w);
        const viaChain = await checkPayTo(input, onChain.reads);
        expect(viaChain).toEqual(await checkPayTo(input, modelReads(w)));
        if (viaChain.ok) expect(onChain.admittedAsked.map((k) => k.toLowerCase())).toEqual([viaChain.address]);
      }),
      { numRuns: runs(500) },
    );
  });
});
