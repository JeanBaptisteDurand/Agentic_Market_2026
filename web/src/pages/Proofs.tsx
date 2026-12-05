import { useContext, useState } from "react";
import { decodeFunctionResult, encodeFunctionData, type Hex } from "viem";
import { ENCLAVE_REGISTRY_READ_ABI, PUBLIC_RELAYS, createJsonRpcClient, hashscanAccountUrl, hashscanTopicUrl } from "@am/sdk";
import type { Machine, MachinesResponse } from "@am/api/schemas";
import { Badge, CopyButton, Facts, Freshness, Gate, Hash, HashscanLink, Id, PageTitle, Section, When, type Tone } from "../components/ui.tsx";
import { Seal } from "../components/Seal.tsx";
import { ApiContext, useApi, usePolled } from "../hooks.ts";
import { plural } from "../lib/format.ts";

const ROLE_NAME = (role: string): string =>
  role === "inference" ? "Private inference gateway" : role === "fleet-host" ? "Host of the online agents" : role === "data-seller" ? "Data seller (Hedera DeFi snapshot)" : role === "verifier" ? "Skill verifier" : role.startsWith("skill:") ? `Skill ${role.slice(6)}` : role;

const STATUS: Record<Machine["status"], { label: string; tone: Tone }> = {
  verified: { label: "Verified now", tone: "seal" },
  expired: { label: "Admission expired", tone: "quiet" },
  revoked: { label: "Revoked", tone: "refused" },
  "image-withdrawn": { label: "Image withdrawn", tone: "refused" },
};

export function ProofsPage() {
  const api = useApi();
  const polled = usePolled(() => api.machines(), "proofs");
  return (
    <div>
      {polled.data === null ? <PageTitle>Machines verified on Hedera</PageTitle> : null}
      <Gate polled={polled} what="the machines">
        {(data) => <ProofsView data={data} />}
      </Gate>
      {/* Shown once the first answer is in, so that it does not jump down under the notice. */}
      {polled.data === null && polled.latest !== null ? <VerifySteps data={null} /> : null}
    </div>
  );
}

export function ProofsView({ data }: { data: MachinesResponse }) {
  const routeC = data.routes.C > 0 && data.routes.A === 0;
  const verified = data.machines.filter((m) => m.verified);
  const past = data.machines.filter((m) => !m.verified);
  return (
    <div>
      <PageTitle
        lead={
          <>
            Each machine proved to Intel what it runs, and <HashscanLink href={data.registry.link}>EnclaveRegistry</HashscanLink> admitted its key for one role, for 8 days. Our bridge sends nothing, and pays
            nothing, to a machine that is not admitted now.
          </>
        }
      >
        {routeC ? "Machines verified, proofs public on Hedera" : "Machines verified on Hedera"}: {data.verifiedCount}
      </PageTitle>
      <Freshness updatedAt={data.updatedAt} />

      <Section title={plural(verified.length, "machine verified now", "machines verified now")}>
        {verified.length === 0 ? <p className="text-muted">No machine is admitted right now.</p> : null}
        <ul className="m-0 list-none space-y-10 p-0">
          {verified.map((m) => (
            <MachineEntry key={`${m.address}-${m.role}`} machine={m} />
          ))}
        </ul>
      </Section>

      {past.length > 0 ? (
        <Section title="No longer verified">
          <details>
            <summary className="cursor-pointer font-semibold">
              {plural(past.length, "earlier admission", "earlier admissions")} (expired, revoked or withdrawn)
            </summary>
            <ul className="mt-6 list-none space-y-10 p-0">
              {past.map((m) => (
                <MachineEntry key={`${m.address}-${m.role}`} machine={m} />
              ))}
            </ul>
          </details>
        </Section>
      ) : null}

      <VerifySteps data={data} />
    </div>
  );
}

function MachineEntry({ machine: m }: { machine: Machine }) {
  const status = STATUS[m.status];
  return (
    <li className="grid gap-6 sm:grid-cols-[auto_minmax(0,1fr)]">
      <Seal hash={m.imageId} verified={m.verified} size={104} label={`Seal drawn from the image fingerprint of ${ROLE_NAME(m.role)}`} />
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-lg font-bold">{ROLE_NAME(m.role)}</h3>
          <Badge tone={status.tone}>{status.label}</Badge>
          <span className="text-sm text-muted">{m.route === "A" ? "Intel's quote verified by the contract (route A)" : "Intel's quote verified by our verifier, raw proof on HCS (route C)"}</span>
        </div>
        <Facts
          items={[
            ["Role", <span className="font-mono text-[0.92em]">{m.role}</span>],
            ["Machine key", <Hash value={m.address} copy />],
            ["Account", m.account ? <Id value={m.account} href={hashscanAccountUrl(m.account)} /> : <span className="text-muted">not created yet</span>],
            ["Admitted", <><When iso={m.admittedAt} /> <HashscanLink href={m.admissionLink}>on HashScan</HashscanLink></>],
            ["Admission ends", <When iso={m.expiresAt} />],
            ["System image", m.systemImage ? <span className="font-mono text-[0.92em]">{m.systemImage}</span> : <span className="text-muted">not published with a proof on HCS</span>],
            ["Compose hash", m.composeHash ? <Hash value={m.composeHash} full copy /> : <span className="text-muted">unknown</span>],
            ["Image fingerprint", <Hash value={m.imageId} full copy />],
            m.proof ? ["Raw proof on HCS", <><HashscanLink href={m.proof.link}>message {m.proof.sequence}</HashscanLink> of <Id value={m.proof.topic} href={hashscanTopicUrl(m.proof.topic)} /></>] : null,
            m.erc8004 ? ["ERC-8004 verdict", <>Agent {m.erc8004.agentId}, tag <span className="font-mono">{m.erc8004.tag}</span>, written by the contract. <HashscanLink href={m.erc8004.link}>On HashScan</HashscanLink></>] : null,
            m.ledgerTopic ? ["Its books", <Id value={m.ledgerTopic} href={hashscanTopicUrl(m.ledgerTopic)} />] : null,
            m.hbarBalance ? ["HBAR for fees", <span className="tabular">{m.hbarBalance} HBAR</span>] : null,
            m.admissions > 1 ? ["Admissions", <span className="tabular">{m.admissions} (renewed)</span>] : null,
          ]}
        />
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- verify it yourself

type Check = { state: "idle" } | { state: "asking" } | { state: "done"; admitted: boolean; relay: string } | { state: "failed"; message: string };

/** `isAdmitted(key, role)` on EnclaveRegistry, from this browser, through Hedera's public relay. */
export async function askRegistry(registry: string, key: string, role: string, fetchFn?: (url: string, init?: RequestInit) => Promise<Response>): Promise<boolean> {
  const rpc = createJsonRpcClient({ relays: PUBLIC_RELAYS, fetch: fetchFn });
  const data = encodeFunctionData({ abi: ENCLAVE_REGISTRY_READ_ABI, functionName: "isAdmitted", args: [key as Hex, role] });
  const result = await rpc.ethCall({ to: registry, data });
  return decodeFunctionResult({ abi: ENCLAVE_REGISTRY_READ_ABI, functionName: "isAdmitted", data: result }) as boolean;
}

function VerifySteps({ data }: { data: MachinesResponse | null }) {
  // with the example data of demo mode, the admission links are plain text marked (example) (HashscanLink)
  const demo = useContext(ApiContext)?.demo === true;
  const machines = data?.machines ?? [];
  const [choice, setChoice] = useState(0);
  const [check, setCheck] = useState<Check>({ state: "idle" });
  const m = machines[choice];
  const callData = m ? encodeFunctionData({ abi: ENCLAVE_REGISTRY_READ_ABI, functionName: "isAdmitted", args: [m.address as Hex, m.role] }) : null;
  const curl =
    data && callData
      ? `curl -s https://testnet.hashio.io/api -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"${data.registry.address}","data":"${callData}"},"latest"]}'`
      : null;

  const ask = async () => {
    if (!data || !m) return;
    setCheck({ state: "asking" });
    try {
      const admitted = await askRegistry(data.registry.address, m.address, m.role);
      setCheck({ state: "done", admitted, relay: "Hashio, Hedera's public relay" });
    } catch {
      setCheck({ state: "failed", message: "The public relays did not answer. Try the command below from a terminal." });
    }
  };

  return (
    <Section title="Verify it yourself" id="verify">
      <p className="mb-6 max-w-[68ch]">You do not have to trust this page or our indexer. Four checks, from the quickest to the most thorough:</p>
      <ol className="max-w-[72ch] list-decimal space-y-6 pl-6">
        <li>
          <p className="font-semibold">Ask the contract, from this browser.</p>
          <p className="text-muted">Your browser calls <span className="font-mono">isAdmitted(key, role)</span> on EnclaveRegistry through Hedera's public JSON-RPC relay, without our servers.</p>
          {data && machines.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className="text-sm font-semibold" htmlFor="verify-machine">
                Machine
              </label>
              <select
                id="verify-machine"
                value={choice}
                onChange={(e) => {
                  setChoice(Number(e.target.value));
                  setCheck({ state: "idle" });
                }}
                className="max-w-full rounded border border-rule bg-paper px-2 py-1"
              >
                {machines.map((x, i) => (
                  <option key={`${x.address}-${x.role}`} value={i}>
                    {ROLE_NAME(x.role)} ({x.address.slice(0, 8)}…)
                  </option>
                ))}
              </select>
              <button type="button" onClick={() => void ask()} disabled={check.state === "asking"} className="rounded bg-ink px-3 py-1.5 font-semibold text-paper disabled:opacity-60">
                {check.state === "asking" ? "Asking Hedera…" : "Ask EnclaveRegistry"}
              </button>
              <span role="status" className="text-sm">
                {check.state === "done" ? (
                  check.admitted ? (
                    <Badge tone="seal">Admitted now: the contract answered true</Badge>
                  ) : (
                    <Badge tone="refused">Not admitted: the contract answered false</Badge>
                  )
                ) : check.state === "failed" ? (
                  <span className="text-refused">{check.message}</span>
                ) : null}
              </span>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">Available as soon as a machine is admitted.</p>
          )}
          {curl ? (
            <div className="mt-3">
              <p className="text-sm text-muted">The same call from a terminal (the answer ends in 1 for true):</p>
              <pre className="mt-1 overflow-x-auto rounded border border-rule bg-surface p-3 font-mono text-[0.85rem] whitespace-pre-wrap break-all">{curl}</pre>
              <CopyButton text={curl} label="Copy the command" />
            </div>
          ) : null}
        </li>
        <li>
          <p className="font-semibold">Read the admission on HashScan.</p>
          <p className="text-muted">
            {demo ? "In this example data the links are shown as text marked (example). On testnet, e" : "E"}ach machine above links to the transaction that admitted it: its <span className="font-mono">EnclaveAdmitted</span> event names the key, the role, the image fingerprint and the end of the admission.
          </p>
        </li>
        <li>
          <p className="font-semibold">Compare the image with the code.</p>
          <p className="text-muted">
            The compose hash is the sha256 of the exact app-compose each machine runs, which it serves at <span className="font-mono">/attestation</span>: a production dstack image, no SSH container, logs kept inside. Phala writes that app-compose around our docker compose file: rebuild the docker compose file from our repository and compare it with the one inside.
          </p>
        </li>
        <li>
          <p className="font-semibold">Replay Intel's proof.</p>
          <p className="text-muted">
            The raw TDX quote of each machine is on our <span className="font-mono">machines</span> topic on HCS
            {data?.machinesTopic ? (
              <>
                {" "}
                (<Id value={data.machinesTopic} href={hashscanTopicUrl(data.machinesTopic)} />)
              </>
            ) : null}
            : anyone can verify it again with Intel's collateral, and check that its report data binds the machine key and the role.
          </p>
        </li>
      </ol>
    </Section>
  );
}
