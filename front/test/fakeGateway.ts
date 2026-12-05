// Une fausse passerelle d'IA et un faux relais JSON-RPC, aux vrais formats, pour les tests et la vérification dans un
// vrai navigateur (front/check/check-front.ts) : une clé HPKE de test (dérivée), une clé de machine tirée au hasard à
// chaque lancement (aucune clé dans le code), le lanceur de démo (`/ai/health`, `/ai/credit`, `/ai/sealed`) qui relaie
// vers elle, et `EnclaveRegistry` (`isAdmitted`, `admissionOf`) tel que les relais publics le servent.
import { DEFAULT_HPKE_INFO, aiSizeUnits, buildReceipt, deriveHpkeKeyPair, hashBody, openRequest, signReceipt, type HpkeKeyPair } from "@am/sdk";
import { decodeFunctionData, encodeFunctionResult, parseAbi, recoverMessageAddress, toHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export const REGISTRY_ABI = parseAbi([
  "function isAdmitted(address key, string role) view returns (bool)",
  "struct Admission { bytes32 imageId; bytes32 hpkeKey; bytes32 quoteHash; uint64 admittedAt; uint64 expiresAt; uint64 hcsTopic; uint64 hcsSequence; uint8 route; }",
  "function admissionOf(address key, string role) view returns (Admission)",
]);
export const MODEL = "deepseek/deepseek-v4.1-flash-1017";
const AAD = new TextEncoder().encode("POST /sealed/v1");

export type FakeAnswer = (body: { messages: Array<{ role: string; content?: unknown }>; tools?: unknown; tool_choice?: unknown }, round: number) => unknown;

export type FakeGateway = Awaited<ReturnType<typeof createFakeGateway>>;

/**
 * La passerelle : ouvre la demande scellée avec sa clé, vérifie le jeton et la preuve v2 (le hachage du corps, l'`enc` du
 * message ouvert et ses unités de taille, comme enclave/gateway/src/credits.ts), ne sert qu'un message par `enc` (sa
 * garde contre le rejeu : les mêmes octets ont la réponse gardée), répond scellé avec un reçu signé par sa clé de machine.
 */
export async function createFakeGateway(options: { answer?: FakeAnswer; now?: () => number; signer?: Hex } = {}) {
  const hpke: HpkeKeyPair = await deriveHpkeKeyPair(new TextEncoder().encode("front-test-gateway-hpke-ikm-32-bytes!"));
  const machine = privateKeyToAccount(options.signer ?? generatePrivateKey());
  const payer = privateKeyToAccount(generatePrivateKey());
  const address = machine.address.toLowerCase() as `0x${string}`;
  const hpkeHex = toHex(hpke.publicKey);
  const issued = new Map<string, { bodySha256: string; enc: string | null; units: number }>();
  /** Chaque demande ouverte : le hachage du corps contrôlé, la preuve v2 contrôlée contre l'`enc` et la taille du message. */
  const seen: Array<{ inner: unknown; bodySha256Checked: boolean; proofChecked: boolean; enc: string }> = [];
  /** La garde contre le rejeu : un message servi par `enc` (ses propres octets ont la réponse gardée). */
  const served = new Map<string, { bytes: string; answer: { status: number; body: Uint8Array; headers?: Record<string, string> } }>();
  let rounds = 0;
  const answer: FakeAnswer = options.answer ?? (() => ({ object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Your folder is a small TypeScript project." }, finish_reason: "stop" }] }));

  return {
    address,
    hpkeHex,
    /** Sa paire de clés HPKE (les tests ouvrent eux-mêmes un message scellé). */
    hpke,
    payer: payer.address.toLowerCase() as `0x${string}`,
    seen,
    /** `POST /ai/credit` : un jeton d'un paquet v2 et la preuve v2 sur le hachage, l'`enc` et les unités, signée par notre compte de démo. */
    async credit(req: { bodySha256: string; sealedBytes: number; enc?: string }) {
      const packId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      const token = `${Buffer.from(JSON.stringify({ v: 1, id: packId, proof: "v2" })).toString("base64url")}.${"0x" + "1".repeat(130)}`;
      const units = aiSizeUnits(req.sealedBytes);
      issued.set(packId, { bodySha256: req.bodySha256, enc: req.enc ?? null, units });
      const proof = await payer.signMessage({ message: `sealcell credit v2\n${packId}\n${req.bodySha256}\n${req.enc ?? ""}\n${units}` });
      return { token, proof, packId, payer: payer.address.toLowerCase(), model: MODEL, units, gateway: { address } };
    },
    /** `POST /sealed/v1` : la réponse scellée (ou une erreur de l'enveloppe). */
    async sealed(bytes: Uint8Array): Promise<{ status: number; body: Uint8Array; headers?: Record<string, string> }> {
      let opened;
      try {
        opened = await openRequest(hpke, bytes, { info: DEFAULT_HPKE_INFO, aad: AAD });
      } catch {
        return { status: 400, body: new TextEncoder().encode(JSON.stringify({ error: "cannot open" })), headers: { "content-type": "application/json" } };
      }
      const inner = JSON.parse(new TextDecoder().decode(opened.plaintext)) as { headers: Record<string, string>; body: { model: string; messages: Array<{ role: string; content?: unknown }> } };
      // la garde contre le rejeu de la passerelle (le kit) : un message par `enc` ; ses propres octets ont la réponse gardée
      const enc = toHex(bytes.subarray(0, 32));
      const hex = toHex(bytes);
      const kept = served.get(enc);
      if (kept) return kept.bytes === hex ? kept.answer : { status: 400, body: new TextEncoder().encode(JSON.stringify({ error: "this sealed request was already served" })), headers: { "content-type": "application/json" } };
      // la passerelle hache JSON.stringify du corps qu'elle a lu, et vérifie la preuve v2 contre l'`enc` et la taille du message ouvert (creditProofMessageV2)
      const token = inner.headers["x-credit-token"] ?? "";
      const id = (JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as { id: string }).id;
      const want = issued.get(id)?.bodySha256;
      const got = hashBody(JSON.stringify(inner.body));
      const units = aiSizeUnits(bytes.length);
      const proof = inner.headers["x-credit-proof"] ?? "";
      let proofChecked = false;
      try {
        proofChecked = (await recoverMessageAddress({ message: `sealcell credit v2\n${id}\n${got}\n${enc}\n${units}`, signature: proof as Hex })).toLowerCase() === payer.address.toLowerCase();
      } catch {
        proofChecked = false;
      }
      seen.push({ inner, bodySha256Checked: want === got, proofChecked, enc });
      if (want !== got || !proofChecked) return { status: 402, body: new TextEncoder().encode(JSON.stringify({ error: "credit refused" })), headers: { "content-type": "application/json", "x-credit-refused": "credit proof v2 does not match this sealed call" } };
      // une réponse peut attendre (la vérification du navigateur : une question que la passerelle ne rend jamais, puis Échap)
      const out = await answer(inner.body, rounds++);
      const receipt = await signReceipt(
        buildReceipt({ role: "inference", payer: payer.address, amount: 15_000n * BigInt(units), payment: `credit:${id}-${units}u`, requestHash: hashBody(opened.plaintext), responseHash: hashBody(JSON.stringify(out)), gpuCheckHash: `0x${"cd".repeat(32)}`, ...(options.now ? { timestamp: Math.floor(options.now() / 1000) } : {}) }),
        machine,
      );
      const sealedOut = await opened.sealResponse(new TextEncoder().encode(JSON.stringify({ v: 1, status: 200, headers: { "content-type": "application/json" }, body: out, receipt })));
      const reply = { status: 200, body: sealedOut, headers: { "content-type": "application/octet-stream" } };
      served.set(enc, { bytes: hex, answer: reply });
      return reply;
    },
    /** Signe un reçu avec une autre clé (le test du mauvais signataire). */
    rounds: () => rounds,
  };
}

/** Le relais JSON-RPC public, tel qu'il répond à `eth_call` sur `EnclaveRegistry`. */
export function fakeRelayAnswer(json: unknown, state: { registry: string; address: string; hpkeHex: string; admitted: boolean; expiresAt: number }): unknown {
  const req = json as { id: number; method: string; params: [{ to: string; data: Hex }] };
  if (req.method !== "eth_call") return { jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "method not found" } };
  const call = req.params[0];
  if (call.to.toLowerCase() !== state.registry.toLowerCase()) return { jsonrpc: "2.0", id: req.id, result: "0x" };
  const d = decodeFunctionData({ abi: REGISTRY_ABI, data: call.data });
  const mine = (d.args[0] as string).toLowerCase() === state.address.toLowerCase() && d.args[1] === "inference";
  if (d.functionName === "isAdmitted") return { jsonrpc: "2.0", id: req.id, result: encodeFunctionResult({ abi: REGISTRY_ABI, functionName: "isAdmitted", result: mine && state.admitted }) };
  const z = `0x${"00".repeat(32)}` as Hex;
  const admission = mine
    ? { imageId: `0x${"22".repeat(32)}` as Hex, hpkeKey: state.hpkeHex as Hex, quoteHash: `0x${"33".repeat(32)}` as Hex, admittedAt: 1_796_000_000n, expiresAt: BigInt(state.expiresAt), hcsTopic: 11735627n, hcsSequence: 3n, route: 2 }
    : { imageId: z, hpkeKey: z, quoteHash: z, admittedAt: 0n, expiresAt: 0n, hcsTopic: 0n, hcsSequence: 0n, route: 0 };
  return { jsonrpc: "2.0", id: req.id, result: encodeFunctionResult({ abi: REGISTRY_ABI, functionName: "admissionOf", result: admission }) };
}

/** `/demo-runner/ai/health`, configuré, au format du lanceur. */
export const aiHealth = (gateway: string, payerAccount = "0.0.11735547") => ({
  ok: true, configured: true, model: MODEL, gateway: { address: gateway, role: "inference" },
  payer: { account: payerAccount, address: "0x00000000000000000000000000000000007e1a5b" }, unitUsdc: "0.015",
  today: { spentUsdc: "0.30", capUsdc: "0.75" }, perClient: { max: 8, windowSeconds: 3600 },
});
