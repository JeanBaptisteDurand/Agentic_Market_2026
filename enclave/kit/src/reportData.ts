/**
 * REPORTDATA (contracts/README.md, "Formats other lanes sign or compute"):
 *
 *   REPORTDATA[0:32] = sha256(address (20 bytes) ‖ hpkePublicKey (32 bytes) ‖ utf8(role))
 *
 * exactly `EnclaveRegistry.reportDataFor(key, hpkeKey, role)` = `sha256(abi.encodePacked(key, hpkeKey, role))`.
 * dstack pads the 32 bytes on the right with zeros to 64 (`attest` takes 1 to 64 bytes); `admit`
 * compares only the first 32.
 */
import { MachineRoleSchema } from "@am/sdk";
import { bytesToHex, encodePacked, hexToBytes, sha256, type Hex } from "viem";

export class ReportDataError extends Error {
  override name = "ReportDataError";
}

/** The 32 bytes the kit puts in REPORTDATA, as `0x` + 64 hex digits. */
export function reportDataFor(address: string, hpkePublicKey: Hex | Uint8Array, role: string): Hex {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new ReportDataError("address must be 20 bytes");
  const hpke = typeof hpkePublicKey === "string" ? hpkePublicKey : bytesToHex(hpkePublicKey);
  if (!/^0x[0-9a-fA-F]{64}$/.test(hpke)) throw new ReportDataError("the HPKE public key must be 32 bytes");
  if (!MachineRoleSchema.safeParse(role).success) throw new ReportDataError(`unknown machine role ${JSON.stringify(role)}`);
  return sha256(encodePacked(["address", "bytes32", "string"], [address as Hex, hpke, role]));
}

/** The 64 bytes dstack attests: the 32-byte REPORTDATA followed by 32 zero bytes. */
export function reportDataBytes64(reportData: Hex): Uint8Array {
  const head = hexToBytes(reportData);
  if (head.length !== 32) throw new ReportDataError("REPORTDATA is 32 bytes");
  const out = new Uint8Array(64);
  out.set(head, 0);
  return out;
}

/**
 * True when the attested bytes (64, as dstack returns them in `stack.data.report_data`) are this
 * REPORTDATA followed by zero padding.
 */
export function reportDataMatches(attested: Uint8Array, reportData: Hex): boolean {
  const head = hexToBytes(reportData);
  if (head.length !== 32 || attested.length !== 64) return false;
  for (let i = 0; i < 32; i++) if (attested[i] !== head[i]) return false;
  for (let i = 32; i < 64; i++) if (attested[i] !== 0) return false;
  return true;
}
