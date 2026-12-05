/**
 * Admits a machine on Hedera (spec S2 § 3). Every check runs first; `--dry-run` sends nothing.
 *
 *   node enclave/deploy/src/cli/admit.ts --machine https://<machine> --role inference \
 *     --vm-size tdx.small --route A [--machines-topic 0.0.x] [--renew] [--dry-run] [--offline] [--wait-identity]
 *     [--allow-pre-launch-script <sha256>]…  (a pre-launch script in the measured app-compose is refused unless pinned)
 *     [--expected-compose <app-compose.json>]  (required for a skill:<id> role: the app-compose built by
 *       `node enclave/skill-base/src/cli/compose.ts` from the registered inputs; its hash must be the served one)
 *
 * A quote admits once (either route): when the machine's quote was already used (a renewal, or
 * a retry after a failed run), the script asks the machine for a new one (`POST /attestation/renew`)
 * and plans again. `--renew` admits again a key admitted now (before its 8 days end).
 *
 * Environment (keys never printed):
 * - `ENCLAVE_REGISTRY`, else `contracts.EnclaveRegistry` of `deployments/hedera-testnet.json`
 *   (`--deployments` to change the path); `machines` topic likewise, else `--machines-topic`;
 * - `HEDERA_JSON_RPC_URL` (Hashio by default), `HEDERA_JSON_RPC_BACKUP_URL`, `MIRROR_NODE_URL`;
 * - to send: `OPERATOR_ID` (0.0.x) and `OPERATOR_KEY` (ECDSA, pays everything; sending gives no
 *   right over the key: the machine names its operator itself from its `MACHINE_OPERATOR`
 *   setting); `MACHINES_TOPIC_KEY`, the `machines` topic's submit key (the platform's or the machine
 *   verifier's); in route C it defaults to `VERIFIER_KEY`;
 * - route C: `VERIFIER_KEY` (a verifier allowed on `EnclaveRegistry`), `PCCS_URL` (optional).
 * Without an `EnclaveRegistry` (and not `--offline`), it stops with "not deployed yet" before any call.
 * The `machine-proof` message carries the `--machine` URL as the machine's `publicUrl` only when it
 * is a public https host name (`publicMachineUrl` of the sdk; the dry run prints it, or null).
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { HEDERA_TESTNET, publicMachineUrl } from "@am/sdk";
import { getComposeHash } from "@phala/dstack-sdk/get-compose-hash";
import type { Hex } from "viem";
import { createAdmissionReads, createAdmissionSigner, createAdmissionWrites, createDcapQvlVerifier } from "../adapters.ts";
import { checkIdentity, fetchAttestation, planAdmission, renewQuote, runAdmission, type AdmissionReads, type Route } from "../admission.ts";
import { machinesTopicKeyFrom, notDeployedMessage, readAdmissionTargets } from "./admitEnv.ts";
import { fail, printJson } from "./args.ts";

const { values } = parseArgs({
  options: {
    machine: { type: "string" },
    role: { type: "string" },
    "vm-size": { type: "string", default: "tdx.small" },
    route: { type: "string", default: "A" },
    "machines-topic": { type: "string" },
    deployments: { type: "string", default: "deployments/hedera-testnet.json" },
    "dry-run": { type: "boolean", default: false },
    offline: { type: "boolean", default: false },
    "wait-identity": { type: "boolean", default: false },
    renew: { type: "boolean", default: false },
    "allow-pre-launch-script": { type: "string", multiple: true },
    "expected-compose": { type: "string" },
  },
});
if (!values.machine || !values.role) fail("usage: admit.ts --machine <url> --role <role> [--vm-size tdx.small] [--route A|C] [--machines-topic 0.0.x] [--renew] [--dry-run] [--offline] [--wait-identity]");
const route = values.route as Route;
if (route !== "A" && route !== "C") fail("--route is A or C");
const env = process.env;

const { enclaveRegistry, machinesTopic } = readAdmissionTargets({ env, deploymentsPath: values.deployments!, machinesTopicFlag: values["machines-topic"] });
if (!values.offline && !enclaveRegistry) fail(notDeployedMessage(values.deployments!));
const rpcUrls = [env["HEDERA_JSON_RPC_URL"] ?? HEDERA_TESTNET.hashioUrl, ...(env["HEDERA_JSON_RPC_BACKUP_URL"] ? [env["HEDERA_JSON_RPC_BACKUP_URL"]] : []), HEDERA_TESTNET.thirdwebUrl];

let doc = await fetchAttestation(values.machine!).catch((error: unknown) => fail(error instanceof Error ? error.message : "cannot read /attestation"));
let reads: AdmissionReads | undefined;
if (!values.offline) {
  reads = createAdmissionReads({ rpcUrls, enclaveRegistry: enclaveRegistry as Hex, ...(env["MIRROR_NODE_URL"] ? { mirrorBaseUrl: env["MIRROR_NODE_URL"] } : {}) });
}
const allowedPreLaunchScripts = values["allow-pre-launch-script"] ?? [];
if (!allowedPreLaunchScripts.every((h) => /^(0x)?[0-9a-fA-F]{64}$/.test(h))) fail("--allow-pre-launch-script takes the sha256 (64 hex digits) of a script you read");
let expectedComposeHash: Hex | undefined;
if (values["expected-compose"]) {
  try {
    expectedComposeHash = `0x${getComposeHash(JSON.parse(readFileSync(values["expected-compose"], "utf8")) as Parameters<typeof getComposeHash>[0])}`;
  } catch {
    fail("--expected-compose must be the app-compose.json written by the compose builder");
  }
}
if (values.role!.startsWith("skill:") && expectedComposeHash === undefined) fail("a skill machine needs --expected-compose <app-compose.json> (node enclave/skill-base/src/cli/compose.ts --skill <id> …)");
const planOptions = { machineUrl: values.machine!, role: values.role!, route, vmSize: values["vm-size"]!, renew: values.renew!, allowedPreLaunchScripts, ...(reads ? { reads } : {}), ...(expectedComposeHash ? { expectedComposeHash } : {}) };
let plan = await planAdmission(doc, planOptions);
if (!plan.ok && plan.checks.every((c) => c.ok || c.name === "quote-unused")) {
  // the quote was used already: a new one over the same keys, then plan again
  doc = await renewQuote(values.machine!).catch((error: unknown) => fail(error instanceof Error ? error.message : "the machine gave no new quote"));
  plan = await planAdmission(doc, planOptions);
}
// The URL the machine-proof message publishes (discovery: the indexer, the site, well-known): the
// --machine URL only when it is a public https host name (no http, IP, user, query or special-use host).
const publicUrl = publicMachineUrl(values.machine);
if (values["dry-run"] || values.offline) {
  printJson({ dryRun: true, publicUrl, plan });
  process.exit(plan.ok ? 0 : 1);
}
if (!plan.ok) {
  printJson({ refused: true, plan });
  process.exit(1);
}
const operatorId = env["OPERATOR_ID"];
const operatorKey = env["OPERATOR_KEY"];
if (!operatorId || !operatorKey) fail("OPERATOR_ID and OPERATOR_KEY are needed to send the transactions");
const topicKey = machinesTopicKeyFrom(env, route);
const writes = createAdmissionWrites({
  rpcUrls,
  enclaveRegistry: enclaveRegistry as Hex,
  operatorId: operatorId!,
  operatorKey: operatorKey!,
  // the machines topic accepts only the platform's or the machine verifier's key: route C defaults to VERIFIER_KEY
  ...(topicKey ? { machinesTopicKey: topicKey } : {}),
});
const result = await runAdmission(doc, plan, {
  dryRun: false,
  reads: reads!,
  writes,
  ...(machinesTopic ? { machinesTopic } : {}),
  enclaveRegistry: enclaveRegistry as `0x${string}`,
  publicUrl,
  ...(route === "C" ? { verifier: createDcapQvlVerifier(env["PCCS_URL"] ? { pccsUrl: env["PCCS_URL"] } : {}) } : {}),
  ...(route === "C" && env["VERIFIER_KEY"] ? { signer: createAdmissionSigner(env["VERIFIER_KEY"]) } : {}),
}).catch((error: unknown) => fail(error instanceof Error ? error.message : "the admission failed"));

let identity: Awaited<ReturnType<typeof checkIdentity>> | null = null;
if (values["wait-identity"]) {
  for (let i = 0; i < 60; i++) {
    // the admission is sent: a failed poll never loses its result
    const latest = await fetchAttestation(values.machine!).catch(() => null);
    if (latest !== null && latest.erc8004.agentId !== null) {
      identity = await checkIdentity(latest, reads!).catch((error: unknown) => ({ name: "erc8004", ok: false, detail: error instanceof Error ? error.message : "the identity could not be read" }));
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
}
printJson({ ...result, identity });
writes.close?.();
