// Les lectures des onglets de fp1 (Machines, Private AI, Measurement), sans dépendance : la réponse complète de
// `/api/machines` (le front ne lit d'habitude que ce que le marché montre, src/data/indexer.ts), la mesure publiée, et
// la question `isAdmitted(key, role)` posée à EnclaveRegistry depuis le navigateur, par les deux relais publics que la
// politique du site admet (web/csp.ts, `PUBLIC_RELAYS` de @am/sdk). Mêmes règles que l'explorateur
// (web/src/api/client.ts, web/src/pages/Proofs.tsx, web/src/pages/Measurement.tsx) : une réponse qui n'a pas la forme
// attendue est une erreur, jamais montrée à moitié.
import { ShapeError, parseMachines, type ApiMachine } from "@/data/indexer";

type Obj = Record<string, unknown>;
const obj = (v: unknown, at: string): Obj => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ShapeError(`${at}: expected an object`);
  return v as Obj;
};
const optStr = (v: unknown, at: string, max = 200): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" || v.length > max) throw new ShapeError(`${at}: expected a short string`);
  return v;
};
const int = (v: unknown, at: string): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new ShapeError(`${at}: expected a whole number`);
  return v;
};
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ENTITY = /^0\.0\.\d{1,12}$/;
const HASHSCAN = /^https:\/\/hashscan\.io\/testnet\/[A-Za-z0-9._\/-]+$/;
const AMOUNT = /^\d+(?:\.\d{1,18})?$/;
const match = (v: unknown, re: RegExp, at: string): string => {
  if (typeof v !== "string" || !re.test(v)) throw new ShapeError(`${at}: unexpected value`);
  return v;
};
const optMatch = (v: unknown, re: RegExp, at: string): string | null => (v === null || v === undefined ? null : match(v, re, at));

// ---------------------------------------------------------------- l'indexeur

export type Loaded<T> =
  | { kind: "ok"; data: T }
  | { kind: "not-deployed"; message: string }
  | { kind: "pending"; message: string }
  | { kind: "not-found"; message: string }
  | { kind: "failed"; message: string };
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Une lecture de l'indexeur (même origine), en 15 s au plus, ses refus rangés comme dans l'explorateur. */
export async function readIndexer<T>(path: string, parse: (json: unknown) => T, fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<Loaded<T>> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  let res: Response;
  let text: string;
  try {
    res = await fetchFn(path, { headers: { accept: "application/json" }, signal: ctl.signal });
    text = await res.text();
  } catch {
    return { kind: "failed", message: "Our indexer cannot be reached right now." };
  } finally {
    clearTimeout(timer);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: "failed", message: `Our indexer answered HTTP ${res.status} without JSON.` };
  }
  if (res.ok) {
    try {
      return { kind: "ok", data: parse(json) };
    } catch {
      return { kind: "failed", message: "Our indexer answered in an unexpected format: nothing is shown rather than half of it." };
    }
  }
  const e = typeof json === "object" && json !== null ? (json as Obj) : {};
  const message = typeof e.message === "string" ? e.message.slice(0, 300) : `Our indexer answered HTTP ${res.status}.`;
  switch (e.error) {
    case "not-deployed":
      return { kind: "not-deployed", message };
    case "warming-up":
    case "unavailable":
    case "deployment-invalid":
      return { kind: "pending", message };
    case "not-found":
      return { kind: "not-found", message };
    default:
      return { kind: "failed", message };
  }
}

// ---------------------------------------------------------------- /api/machines, en entier

export type Machine = ApiMachine & {
  route: "A" | "C";
  admissions: number;
  imageId: string;
  composeHash: string | null;
  systemImage: string | null;
  proof: { topic: string; sequence: number; link: string } | null;
  erc8004Tag: string | null;
  hbarBalance: string | null;
};
export type Machines = {
  updatedAt: string;
  registry: { address: string; contractId: string; link: string };
  machinesTopic: string | null;
  verifiedCount: number;
  routes: { A: number; C: number };
  machines: Machine[];
};

/** `/api/machines` (MachinesResponseSchema de services/api) : la lecture du front, plus ce que l'onglet Machines montre. */
export function parseFullMachines(json: unknown): Machines {
  const base = parseMachines(json);
  const o = obj(json, "machines");
  const reg = obj(o.registry, "registry");
  const raw = o.machines as unknown[];
  return {
    ...base,
    registry: { ...base.registry, address: match(reg.address, ADDRESS, "registry.address") },
    machinesTopic: optMatch(o.machinesTopic, ENTITY, "machinesTopic"),
    machines: base.machines.map((m, i) => {
      const x = obj(raw[i], `machines[${i}]`);
      if (x.route !== "A" && x.route !== "C") throw new ShapeError(`machines[${i}].route: unknown`);
      const p = x.proof === null || x.proof === undefined ? null : obj(x.proof, "proof");
      const erc = x.erc8004 === null || x.erc8004 === undefined ? null : obj(x.erc8004, "erc8004");
      return {
        ...m,
        route: x.route,
        admissions: Math.max(1, int(x.admissions ?? 1, "admissions")),
        imageId: match(x.imageId, BYTES32, "imageId"),
        composeHash: optMatch(x.composeHash, BYTES32, "composeHash"),
        systemImage: optStr(x.systemImage, "systemImage", 40),
        proof: p ? { topic: match(p.topic, ENTITY, "proof.topic"), sequence: int(p.sequence, "proof.sequence"), link: match(p.link, HASHSCAN, "proof.link") } : null,
        erc8004Tag: erc ? optStr(erc.tag, "erc8004.tag", 40) : null,
        hbarBalance: optMatch(x.hbarBalance, AMOUNT, "hbarBalance"),
      };
    }),
  };
}

/** Le nom d'un rôle de machine, pour un visiteur (les mêmes mots que l'explorateur). */
export function roleName(role: string): string {
  if (role === "inference") return "Private inference gateway";
  if (role === "fleet-host") return "Host of the online agents";
  if (role === "data-seller") return "Data seller (Hedera DeFi snapshot)";
  if (role === "verifier") return "Skill verifier";
  if (role.startsWith("skill:")) return `Skill ${role.slice(6)}`;
  return role;
}

// ---------------------------------------------------------------- isAdmitted(key, role), depuis le navigateur

/** Les deux relais JSON-RPC publics de Hedera testnet (`PUBLIC_RELAYS` de @am/sdk ; un test vérifie qu'ils concordent). */
export const RELAYS = ["https://testnet.hashio.io/api", "https://296.rpc.thirdweb.com"] as const;
/** `isAdmitted(address,string)`, le sélecteur de la fonction (keccak256, 4 octets ; vérifié contre viem dans le test). */
const IS_ADMITTED = "0x734211d0";

const word = (hex: string) => hex.padStart(64, "0");

/** L'appel ABI de `isAdmitted(key, role)`, écrit à la main (le front ne charge pas viem). */
export function isAdmittedCall(key: string, role: string): string {
  if (!ADDRESS.test(key)) throw new Error("not an address");
  const bytes = new TextEncoder().encode(role);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const padded = hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
  return `${IS_ADMITTED}${word(key.slice(2).toLowerCase())}${word("40")}${word(bytes.length.toString(16))}${padded}`;
}

/** La réponse d'un `bool` ABI : 32 octets, 0 ou 1 ; tout le reste est une erreur. */
export function decodeBool(result: unknown): boolean {
  if (typeof result !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(result)) throw new Error("not a bool");
  const n = BigInt(result);
  if (n > 1n) throw new Error("not a bool");
  return n === 1n;
}

/** Demande à EnclaveRegistry si la clé est admise pour ce rôle, par Hashio puis thirdweb ; jamais par nos serveurs. */
export async function askRegistry(registry: string, key: string, role: string, fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<{ admitted: boolean; relay: string }> {
  if (!ADDRESS.test(registry)) throw new Error("not an address");
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: registry, data: isAdmittedCall(key, role) }, "latest"] });
  for (const url of RELAYS) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10_000);
    try {
      const res = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body, signal: ctl.signal });
      if (!res.ok) continue;
      const json = (await res.json()) as { result?: unknown };
      return { admitted: decodeBool(json.result), relay: new URL(url).host };
    } catch {
      // le relais suivant
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("The public relays did not answer.");
}

/** La même question depuis un terminal (la réponse finit par 1 pour vrai). */
export function curlFor(registry: string, key: string, role: string): string {
  return `curl -s ${RELAYS[0]} -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"${registry}","data":"${isAdmittedCall(key, role)}"},"latest"]}'`;
}

// ---------------------------------------------------------------- la mesure (MeasurementSchema de @am/sdk)

export type Measurement = {
  publishedAt: string;
  task: string;
  agent: string;
  model: string;
  repos: { name: string; url: string | null; before: { bytesToProvider: number; filesSent: number; secretsFound: number }; after: { bytesInClearToUnverified: number; bytesSealed: number } }[];
  limits: string[];
  scriptsUrl: string | null;
};
const httpsUrl = (v: unknown, at: string): string | null => {
  const s = optStr(v, at, 400);
  if (s === null) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch {
    throw new ShapeError(`${at}: not a URL`);
  }
};
const reqStr = (v: unknown, at: string, max: number): string => {
  const s = optStr(v, at, max);
  if (s === null) throw new ShapeError(`${at}: missing`);
  return s;
};

export function parseMeasurement(json: unknown): Measurement {
  const o = obj(json, "measurement");
  if (o.version !== 1) throw new ShapeError("version: expected 1");
  if (!Array.isArray(o.repos) || o.repos.length > 20) throw new ShapeError("repos: expected a list");
  if (!Array.isArray(o.limits) || o.limits.length > 20) throw new ShapeError("limits: expected a list");
  return {
    publishedAt: reqStr(o.publishedAt, "publishedAt", 80),
    task: reqStr(o.task, "task", 400),
    agent: reqStr(o.agent, "agent", 80),
    model: reqStr(o.model, "model", 80),
    repos: o.repos.map((r, i) => {
      const x = obj(r, `repos[${i}]`);
      const b = obj(x.before, "before");
      const a = obj(x.after, "after");
      return {
        name: reqStr(x.name, "name", 80),
        url: httpsUrl(x.url, "url"),
        before: { bytesToProvider: int(b.bytesToProvider, "bytesToProvider"), filesSent: int(b.filesSent, "filesSent"), secretsFound: int(b.secretsFound, "secretsFound") },
        after: { bytesInClearToUnverified: int(a.bytesInClearToUnverified, "bytesInClearToUnverified"), bytesSealed: int(a.bytesSealed, "bytesSealed") },
      };
    }),
    limits: o.limits.map((l, i) => reqStr(l, `limits[${i}]`, 300)),
    scriptsUrl: httpsUrl(o.scriptsUrl, "scriptsUrl"),
  };
}

/** Où la mesure est publiée (même adresse que l'explorateur, `VITE_MEASUREMENT_URL`). */
export const MEASUREMENT_URL = (import.meta.env as Record<string, string | undefined>).VITE_MEASUREMENT_URL ?? "/measurement/results.json";

export type MeasurementState = { kind: "absent" } | { kind: "ok"; data: Measurement } | { kind: "failed"; message: string };

/** Lit la mesure publiée : absente (404, ou la page du site à la place d'un JSON), lue, ou en échec. */
export async function readMeasurement(fetchFn: FetchLike = (u, i) => fetch(u, i), url: string = MEASUREMENT_URL): Promise<MeasurementState> {
  try {
    const res = await fetchFn(url, { headers: { accept: "application/json" } });
    if (res.status === 404) return { kind: "absent" };
    if (!res.ok) return { kind: "failed", message: `The results answered HTTP ${res.status}.` };
    let json: unknown;
    try {
      json = JSON.parse(await res.text());
    } catch {
      return { kind: "absent" };
    }
    try {
      return { kind: "ok", data: parseMeasurement(json) };
    } catch {
      return { kind: "failed", message: "The results are not in the expected format." };
    }
  } catch {
    return { kind: "failed", message: "The results cannot be read right now." };
  }
}
