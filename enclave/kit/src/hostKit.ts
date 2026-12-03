/**
 * What the fleet host (lane C, `enclave/fleet-host`, spec S6) takes from the kit: its `HostKit`
 * (`enclave/fleet-host/src/kit.ts`) is
 *
 *   { identity: { address, sign({ hash }) }, hpke: HpkeKeyPair, attestation: { document() }, version? }
 *
 * - `identity`: the machine's admitted secp256k1 key (role `fleet-host`), born in memory; it signs
 *   EIP-712 digests (birth certificates). Only the signing function leaves, never the key.
 * - `hpke`: the HPKE key pair whose public key is the one admitted on `EnclaveRegistry`.
 * - `attestation.document()`: the `GET /attestation` document (COMMON.md format).
 *
 * The fleet host serves its own API (`startFleetHostService(kit, …)`); the kit's machine still
 * runs the boot (funding, ledger, admission, operator, ERC-8004) and serves `/attestation`.
 */
import type { HpkeKeyPair } from "@am/sdk";
import type { Hex } from "viem";
import type { AttestationDocument } from "./attestation/document.ts";
import type { Machine } from "./machine.ts";

export type MachineHostKit = {
  identity: { address: string; sign(args: { hash: Hex }): Promise<Hex> };
  hpke: HpkeKeyPair;
  attestation: { document(): Promise<AttestationDocument> };
  version: string;
};

/** The pieces of a machine the fleet host needs, under the names of its `HostKit`. */
export function hostKitOf(machine: Machine): MachineHostKit {
  const account = machine.keys.account;
  return {
    identity: { address: machine.keys.address, sign: ({ hash }) => account.sign({ hash }) },
    hpke: machine.keys.hpke,
    attestation: { document: async () => machine.attestation() },
    version: machine.config.imageVersion,
  };
}
