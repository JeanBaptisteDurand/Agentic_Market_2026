/**
 * Waiting for the admission (spec S2 § 1, step 5): before `EnclaveRegistry.isAdmitted(address,
 * role)` is true, the machine accepts no paid call. The watch polls the registry through the
 * JSON-RPC relay and fails closed: when the last successful read is too old, it counts as "not
 * admitted" (an expired or revoked admission must stop the selling too).
 */
import { ENCLAVE_REGISTRY_READ_ABI, type JsonRpcClient } from "@am/sdk";
import { decodeFunctionResult, encodeFunctionData, type Hex } from "viem";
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
      this.#admitted = admitted;
      this.#readAt = this.#options.now();
      if (admitted) for (const resolve of this.#waiters.splice(0)) resolve();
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

  /** Resolves once the machine is admitted. */
  async untilAdmitted(): Promise<void> {
    if (this.admitted) return;
    await new Promise<void>((resolve) => this.#waiters.push(resolve));
  }
}
