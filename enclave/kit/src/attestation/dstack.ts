/**
 * The real attester: dstack's guest agent through `@phala/dstack-sdk` 0.6.0 (`DstackClient` =
 * the v1 client), on the socket `/var/run/dstack.sock` that the compose mounts.
 *
 * - `attest(reportData)`: bytes only (never a string), 1 to 64, padded on the right with zeros.
 * - `info()`: identity and configuration, not attestation (the quote is the proof); used for the
 *   compose hash and the verbatim app-compose, which `/attestation` shows next to the quote.
 * - Keys are never asked from the agent (`getKey` is not used: keys are drawn in memory).
 */
import { DstackClient } from "@phala/dstack-sdk";
import { bytesToHex } from "viem";
import { decodeVersionedAttestation, type AttestationEvidence, type TeeAttester, type TeeInfo } from "./evidence.ts";

export function createDstackAttester(options: { endpoint?: string; timeoutMs?: number } = {}): TeeAttester {
  const client = new DstackClient(options.endpoint, { timeoutMs: options.timeoutMs ?? 30_000 });
  return {
    async attest(reportData: Uint8Array): Promise<AttestationEvidence> {
      const response = await client.attest(reportData);
      return decodeVersionedAttestation(response.attestation);
    },
    async info(): Promise<TeeInfo> {
      const info = await client.info();
      let dstackVersion = "unknown";
      try {
        dstackVersion = (await client.version()).version.replace(/^v/, "");
      } catch {
        // an agent without the v1 Version method: the measurements still say which image runs
      }
      return {
        composeHash: bytesToHex(info.compose_hash),
        appCompose: info.app_compose === "" ? null : info.app_compose,
        dstackVersion,
      };
    },
  };
}
