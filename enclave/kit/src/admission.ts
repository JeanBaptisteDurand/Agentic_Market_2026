/**
 * Waiting for the admission (spec S2 § 1, step 5): before `EnclaveRegistry.isAdmitted(address,
 * role)` is true, the machine accepts no paid call. The watch polls the registry through the
 * JSON-RPC relay and fails closed: when the last successful read is too old, it counts as "not
 * admitted" (an expired or revoked admission must stop the selling too).
 */
import { ENCLAVE_REGISTRY_READ_ABI, type JsonRpcClient } from "@am/sdk";
import { createPublicClient, createWalletClient, decodeFunctionResult, encodeFunctionData, fallback, http, parseAbi, type Hex } from "viem";
import { hederaTestnet } from "viem/chains";
import { estimateGasLimit } from "./gas.ts";
import type { MachineKeys } from "./keys.ts";
import type { Logger } from "./log.ts";
import { silentLogger } from "./log.ts";

export interface AdmissionReader {
  isAdmitted(address: string, role: string): Promise<boolean>;
}

/** `EnclaveRegistry.isAdmitted(address, role)` through a JSON-RPC relay. */
export function createAdmissionReader(options: { rpc: JsonRpcClient; enclaveRegistry: string }): AdmissionReader {
  return {
    async isAdmitted(address, role) {
      const data = encodeFunctionData({ abi: ENCLAVE_REGISTRY_READ_ABI, functionName: "isAdmitted", args: [address as Hex, role] });
      const result = await options.rpc.ethCall({ to: options.enclaveRegistry, data });
      return decodeFunctionResult({ abi: ENCLAVE_REGISTRY_READ_ABI, functionName: "isAdmitted", data: result });
    },
  };
}

/**
 * The key's operator on `EnclaveRegistry` (contracts README, "Machine operators"): sending an
 * admission gives no right; the operator that may revoke the key is named by the platform or by
 * the key itself with `setOperator(key, operator)`. The machine names the one of its
 * `MACHINE_OPERATOR` setting, signed by its own key, once admitted.
 */
export interface RegistryOperatorOps {
  /** `operatorOf(key)` (null when none). */
  operatorOf(key: string): Promise<string | null>;
  /** `setOperator(this machine's key, operator)`, sent by the machine key. */
  setOperator(operator: string): Promise<{ txHash: Hex }>;
}

export const ENCLAVE_REGISTRY_OPERATOR_ABI = parseAbi([
  "function operatorOf(address key) view returns (address)",
  "function setOperator(address key, address operator)",
]);

/** The real one: viem through the JSON-RPC relays, the transaction signed by the machine key. */
export function createRegistryOperatorOps(options: { keys: MachineKeys; rpcUrls: readonly string[]; enclaveRegistry: string }): RegistryOperatorOps {
  if (options.rpcUrls.length === 0) throw new Error("at least one JSON-RPC relay is needed");
  const transport = fallback(options.rpcUrls.map((url) => http(url, { timeout: 60_000 })));
  const publicClient = createPublicClient({ chain: hederaTestnet, transport });
  const walletClient = createWalletClient({ account: options.keys.account, chain: hederaTestnet, transport });
  const registry = options.enclaveRegistry as Hex;
  return {
    async operatorOf(key) {
      const operator = await publicClient.readContract({ address: registry, abi: ENCLAVE_REGISTRY_OPERATOR_ABI, functionName: "operatorOf", args: [key as Hex] });
      return /^0x0{40}$/i.test(operator) ? null : operator.toLowerCase();
    },
    async setOperator(operator) {
      const call = { address: registry, abi: ENCLAVE_REGISTRY_OPERATOR_ABI, functionName: "setOperator", args: [options.keys.address, operator as Hex] } as const;
      const txHash = await walletClient.writeContract({ ...call, gas: await estimateGasLimit(publicClient, { ...call, account: options.keys.account }) });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
      if (receipt.status !== "success") throw new Error("setOperator reverted");
      return { txHash };
    },
  };
}

export type AdmissionWatchOptions = {
  reader: AdmissionReader;
  address: string;
  role: string;
  /** Poll period (ms); default 60 s. */
  pollMs?: number;
  /** A reading older than this no longer counts (ms); default 15 min. */
  maxStalenessMs?: number;
  now?: () => number;
  log?: Logger;
};

export class AdmissionWatch {
  readonly #options: Required<Omit<AdmissionWatchOptions, "log">> & { log: Logger };
  #admitted = false;
  #readAt = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #waiters: Array<() => void> = [];
  #listeners: Array<() => void> = [];

  constructor(options: AdmissionWatchOptions) {
    this.#options = {
      pollMs: 60_000,
      maxStalenessMs: 15 * 60_000,
      now: Date.now,
      log: silentLogger,
      ...options,
    } as Required<Omit<AdmissionWatchOptions, "log">> & { log: Logger };
  }

  /** Admitted now, from a recent enough reading. */
  get admitted(): boolean {
    return this.#admitted && this.#options.now() - this.#readAt <= this.#options.maxStalenessMs;
  }

  /** Reads the registry once. */
  async refresh(): Promise<boolean> {
    try {
      const admitted = await this.#options.reader.isAdmitted(this.#options.address, this.#options.role);
      if (admitted !== this.#admitted) this.#options.log.info(admitted ? "admission.admitted" : "admission.not-admitted", { role: this.#options.role });
      const becameAdmitted = admitted && !this.#admitted;
      this.#admitted = admitted;
      this.#readAt = this.#options.now();
      if (admitted) for (const resolve of this.#waiters.splice(0)) resolve();
      if (becameAdmitted) for (const listener of this.#listeners) listener();
    } catch {
      this.#options.log.warn("admission.read.failed", { role: this.#options.role });
    }
    return this.admitted;
  }

  /** Polls until stopped. */
  start(): void {
    if (this.#timer) return;
    const tick = async () => {
      await this.refresh();
      this.#timer = setTimeout(tick, this.#options.pollMs);
      this.#timer.unref?.();
    };
    void tick();
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** Called each time a reading turns "not admitted" into "admitted" (the first admission, a renewal after a lapse). */
  onAdmitted(listener: () => void): void {
    this.#listeners.push(listener);
  }

  /** Resolves once the machine is admitted. */
  async untilAdmitted(): Promise<void> {
    if (this.admitted) return;
    await new Promise<void>((resolve) => this.#waiters.push(resolve));
  }
}
