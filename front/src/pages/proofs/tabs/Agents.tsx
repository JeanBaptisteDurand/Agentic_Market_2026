// The tab "Online agents" (spec S4 § 1, spec S7 § 4), at `/agents` and `/agents/<name>?owner=<0.0.x>`: the online
// agents of an owner (the demo fleet by default) and the books of our sealed agents; an agent's page is the panel of
// Claude Code for a judge without Claude Code: its state, the day's spend against the caps, its journal with its
// filtered reasons, its refusals, its vault's rules and their hash, its verified host, its accounts on Hedera.
// Read-only, no wallet, refreshed every 15 s. Ported from web/src/pages/Agents.tsx and Agent.tsx.
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { filterReason } from "../../../../../packages/sdk/src/textFilter";
import type { TabProps } from "../types";
import {
  addressName,
  agentFastPoll,
  agentGroup,
  agentPath,
  capText,
  createAgentsApi,
  freshAgentRead,
  fromLongZero,
  hashscanAccount,
  isEntity,
  pathWords,
  ratio,
  sortAgents,
  tokenName,
  tokenUnit,
  units,
  type AgentDetail,
  type AgentState,
  type ApprovalRow,
  type Fleet,
  type Loaded,
  type VaultRules,
} from "../agents-data";
import { Facts, Freshness, Gate, Go, Id, Meter, Out, Panel, Tag, When, go, usePolled, utc } from "../agents-ui";
import { LedgerTable, RevenueView } from "../agents-books";
import { loadMachines } from "../machines";
import { useSkillImages, versionsByAddress } from "../skillVersions";

const api = createAgentsApi();
const OWNER_ERROR = "An owner is a Hedera account id, like 0.0.1234.";

export default function Agents({ path, query }: TabProps) {
  const owner = query.get("owner");
  const name = agentPath(path);
  return name ? <AgentPage name={name} owner={owner} /> : <AgentsList owner={owner} />;
}

// ---------------------------------------------------------------- the state of an agent

const STATE_WORDS: Record<AgentState, { label: string; tone: "proof" | "caution" | "threat" | "quiet" }> = {
  running: { label: "Running", tone: "proof" },
  starting: { label: "Starting", tone: "caution" },
  paused: { label: "Paused", tone: "caution" },
  stopped: { label: "Stopped", tone: "quiet" },
  error: { label: "Error", tone: "threat" },
  offline: { label: "Offline", tone: "threat" },
};
function StateTag({ state }: { state: AgentState }) {
  const s = STATE_WORDS[state];
  return <Tag tone={s.tone}>{s.label}</Tag>;
}

// ---------------------------------------------------------------- the list

function AgentsList({ owner }: { owner: string | null }) {
  const health = usePolled(() => api.demoOwner(), "agents-health", 60_000);
  const invalid = owner !== null && !isEntity(owner);
  const demoOwner = health.data ?? null;
  const shown = invalid ? null : (owner ?? demoOwner);
  return (
    <div className="pa">
      <p className="pa-lead">Online agents act for their owner within rules a contract enforces; sealed agents sell a service and keep their books on Hedera. Every line below links to its proof.</p>
      <OwnerFleet owner={shown} isDemo={owner === null && shown !== null} invalid={invalid} waiting={owner === null && health.latest === null} />
      <Panel title="Books of our sealed agents" id="books" aside="Hedera's Most Profitable Agent: revenue from others only">
        <Books />
      </Panel>
    </div>
  );
}

function OwnerFleet({ owner, isDemo, invalid, waiting }: { owner: string | null; isDemo: boolean; invalid: boolean; waiting: boolean }) {
  const fleet = usePolled<Fleet>(() => (owner ? api.fleet(owner) : Promise.resolve<Loaded<Fleet>>({ kind: "pending", message: "No owner is chosen, and no demo fleet is set." })), `fleet-${owner}`);
  const owners = usePolled(() => api.owners(), "owners", 60_000);
  const others = owners.data?.owners.filter((o) => o.owner !== owner).slice(0, 12) ?? [];
  return (
    <Panel title={isDemo ? "The demo fleet" : "Online agents"} aside={owner ? <>Owner <Id value={owner} href={hashscanAccount(owner)} /></> : null}>
      <OwnerForm key={`${owner}-${invalid}`} current={owner} initialError={invalid ? OWNER_ERROR : null} />
      {others.length > 0 ? (
        <p className="pa-small">
          Other owners:{" "}
          {others.map((o, i) => (
            <span key={o.owner}>{i > 0 ? ", " : ""}<Go to={`/agents?owner=${o.owner}`} className="pa-id">{o.owner}</Go></span>
          ))}
        </p>
      ) : null}
      {owner ? (
        <Gate polled={fleet} what="the fleet">{(data) => <FleetView fleet={data} />}</Gate>
      ) : invalid ? null : waiting ? (
        <Gate polled={fleet} what="the demo fleet">{() => null}</Gate>
      ) : (
        <p className="pa-soft">Enter an owner's account to see its agents.</p>
      )}
    </Panel>
  );
}

function OwnerForm({ current, initialError }: { current: string | null; initialError: string | null }) {
  const [value, setValue] = useState(current ?? "");
  const [error, setError] = useState<string | null>(initialError);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim();
    if (!isEntity(v)) return setError(OWNER_ERROR);
    setError(null);
    go(`/agents?owner=${v}`);
  };
  return (
    <form onSubmit={submit} className="pa-form" noValidate>
      <label>
        Show the agents of
        <input className="mk-search" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0.0.1234" inputMode="decimal" autoComplete="off"
          aria-invalid={error !== null} aria-describedby={error ? "pa-owner-error" : undefined} />
      </label>
      <button type="submit" className="btn btn-line btn-md pa-btn">Show</button>
      {error ? <p id="pa-owner-error" className="pa-form-error">{error}</p> : null}
    </form>
  );
}

function FleetView({ fleet }: { fleet: Fleet }) {
  const agents = useMemo(() => sortAgents(fleet.agents), [fleet.agents]);
  if (agents.length === 0) {
    return (
      <div className="mk-state mk-none">
        <p className="mk-state-h">This owner has no online agent yet.</p>
        <p>An agent starts from one sentence in Claude Code: see the <Go to="/templates">agent templates</Go> that run now.</p>
      </div>
    );
  }
  return (
    <>
      <ul className="pa-rows">
        {agents.map((a) => {
          const first = a.budget?.tokens[0];
          const toCheck = agentGroup(a.state, a.alerts) === "to-check";
          return (
            <li key={a.name} className={`pa-row mk-agent pa-fleet-row${toCheck ? " mk-agent-revoked" : a.state === "running" ? " mk-agent-verified" : ""}`}>
              <div>
                <Go to={`/agents/${a.name}?owner=${fleet.owner}`} className="pa-agent-name">{a.name}</Go>
                <p className="pa-small">
                  {a.template}{a.aiModel ? `, ${a.aiModel}` : ""}
                  {a.watching ? `, watching ${a.watching.length > 0 ? a.watching.join(", ") : "no agent now"}` : ""}
                </p>
              </div>
              <div className="pa-stack">
                <div className="pa-row-line">
                  <StateTag state={a.state} />
                  {a.pausedBy ? <span className="pa-small">by {a.pausedBy === "sentinel" ? "the Sentinel" : "its owner"}</span> : null}
                  {toCheck && a.state !== "error" && a.state !== "offline" ? <Tag tone="threat">To check</Tag> : null}
                  {a.alerts.map((x, i) => <span key={i} className={x.isTest ? "pa-small" : "pa-small pa-threat"}>{x.text}</span>)}
                </div>
                {a.lastAction ? (
                  <p>
                    {a.lastAction.text} <span className="pa-small"><When iso={a.lastAction.at} relativeOnly /></span>{" "}
                    {a.lastAction.link ? <Out href={a.lastAction.link} className="pa-small">on HashScan</Out> : null}
                  </p>
                ) : null}
              </div>
              <div className="pa-small pa-num">
                {first ? (
                  <p><strong className="pa-money">{first.spentToday} of {first.dailyCap} {tokenUnit(first.tokenId, first.symbol)}</strong> today, {first.maxPerOperation} at most per operation</p>
                ) : a.vault === null ? (
                  <p>No vault: it spends nothing, it can only pause.</p>
                ) : null}
                {a.nextTurn ? <p>Next turn <When iso={a.nextTurn} relativeOnly /></p> : null}
              </div>
            </li>
          );
        })}
      </ul>
      <Freshness updatedAt={fleet.updatedAt} source={fleet.source} />
    </>
  );
}

function Books() {
  const revenue = usePolled(() => api.revenue(), "books-revenue");
  const ledger = usePolled(() => api.ledger({ limit: 15 }), "books-ledger");
  // which version of its skill each skill machine runs (two video-cut rows: 1.0.1 and 1.0.0)
  const machines = usePolled(loadMachines, "books-machines", 60_000);
  const images = useSkillImages(machines.data?.machines ?? null);
  const versions = useMemo(() => versionsByAddress(machines.data?.machines ?? null, images), [machines.data, images]);
  return (
    <div className="pa-stack">
      <Gate polled={revenue} what="the revenue">{(r) => <RevenueView revenue={r} />}</Gate>
      <Gate polled={ledger} what="the books">{(l) => <LedgerTable books={l} versions={versions} />}</Gate>
    </div>
  );
}

// ---------------------------------------------------------------- an agent's page

function AgentPage({ name, owner }: { name: string; owner: string | null }) {
  const valid = owner !== null && isEntity(owner);
  // LAUNCH2-1 (6/12): opened from a launch's last line, before the indexer has read the new agent.
  const openedAt = useMemo(() => Date.now(), [name, owner]);
  const polled = usePolled<AgentDetail>(
    async () =>
      valid
        ? freshAgentRead(await api.agent(name, owner!), openedAt, Date.now())
        : { kind: "failed", message: "Give the owner's account in the address: ?owner=0.0.1234." },
    `agent-${name}-${owner}`,
  );
  const { refresh } = polled;
  const fast = valid ? agentFastPoll(openedAt, Date.now(), polled.data !== null) : null;
  useEffect(() => {
    if (fast === null) return;
    const timer = window.setInterval(() => {
      if (agentFastPoll(openedAt, Date.now(), false) === null) window.clearInterval(timer);
      else if (document.visibilityState === "visible") refresh();
    }, fast);
    return () => window.clearInterval(timer);
  }, [fast, openedAt, refresh]);
  return (
    <div className="pa">
      <p className="pa-small"><Go to={valid ? `/agents?owner=${owner}` : "/agents"}>← {valid ? "The owner's agents" : "Online agents"}</Go></p>
      {!valid ? (
        <Panel title={<span className="pa-mono">{name}</span>}>
          <div className="mk-state mk-error" role="alert">
            <p className="mk-state-h">This page needs the owner's account.</p>
            <p>Add ?owner=0.0.1234 to its address, or open it from the agents tab.</p>
          </div>
        </Panel>
      ) : polled.data === null ? (
        <Panel title={<span className="pa-mono">{name}</span>}>
          <Gate polled={polled} what="this agent">{() => null}</Gate>
        </Panel>
      ) : (
        <Gate polled={polled} what="this agent">{(d) => <AgentView a={d} />}</Gate>
      )}
    </div>
  );
}

function AgentView({ a }: { a: AgentDetail }) {
  const rulesMatch = a.rulesHash !== null && a.policyHash !== null ? a.rulesHash === a.policyHash : null;
  const isSentinel = a.vault === null && a.watching !== null;
  const waiting = a.approvals.some((x) => x.status === "pending");
  const approvals =
    a.approvals.length > 0 ? (
      <Panel title={waiting ? "Waiting for the owner" : "Large spends"} aside="the vault keeps the exact terms">
        <ul className="pa-rows">
          {a.approvals.map((x) => <li key={x.id} className="pa-row mk-agent"><ApprovalText row={x} /></li>)}
        </ul>
        <p className="pa-small">Only the owner can approve, from Claude Code, within 1 hour of the request; the agent then has 30 minutes to make exactly that spend.</p>
      </Panel>
    ) : null;
  return (
    <>
      <Panel title={<span className="pa-mono">{a.name}</span>} aside={<StateTag state={a.state} />}>
        <p className="pa-lead">
          {a.template}
          {a.aiModel ? <>, its decisions taken by {a.aiModel} in a sealed machine</> : null}
          {isSentinel ? <>, watching {a.watching!.length > 0 ? <AgentNames names={a.watching!} owner={a.owner} /> : "no agent now"}</> : null}. Owner <Id value={a.owner} href={hashscanAccount(a.owner)} />.
        </p>
        <div className="pa-row-line">
          <span>since <When iso={a.stateSince} /></span>
          {a.pausedBy ? <span className="pa-soft">paused by {a.pausedBy === "sentinel" ? "the Sentinel" : "its owner"}</span> : null}
          {a.nextTurn ? <span className="pa-soft">next turn <When iso={a.nextTurn} relativeOnly /></span> : null}
        </div>
        <Freshness updatedAt={a.updatedAt} source={a.source} />
        <p className="pa-small">Read-only: public data from Hedera, no wallet. Only the owner can pause, stop or top up this agent: in the <a href="/chat">Chat</a> with the owner's wallet, or from OpenCode or Claude Code; the vault and the network cap every spend anyway.</p>
        {a.alerts.map((alert, i) => (
          <p key={i} className={`pa-note ${alert.isTest ? "" : "pa-note-threat"}`}>
            <strong>{alert.text}</strong>
            {alert.at ? <span className="pa-soft"> (<When iso={alert.at} relativeOnly />)</span> : null}
            {alert.link ? <> <Out href={alert.link}>on HashScan</Out></> : null}
          </p>
        ))}
      </Panel>

      <div className="pa-cols">
        <div className="pa-stack">
          {waiting ? approvals : null}
          <Panel title={a.vault === null ? "What it spends" : "Today against its caps"} aside={a.vault ? "the vault's rolling 24 h" : null}>
            <Spend a={a} />
          </Panel>
          <Panel title="Last action">
            {a.lastAction ? (
              <p className={a.lastAction.isRefusal ? "pa-threat" : undefined}>
                <strong>{a.lastAction.text}</strong>
                {a.lastAction.isTest ? <> <Tag tone="quiet">test</Tag></> : null}{" "}
                <span className="pa-soft"><When iso={a.lastAction.at} relativeOnly /></span>{" "}
                {a.lastAction.link ? <Out href={a.lastAction.link}>on HashScan</Out> : null}
              </p>
            ) : (
              <p className="pa-soft">No action yet.</p>
            )}
          </Panel>
          <Panel title="Journal" aside={a.links.journal ? <Out href={a.links.journal}>The whole journal on HashScan</Out> : null}>
            {a.journal.length === 0 ? (
              <p className="pa-soft">The journal is empty.</p>
            ) : (
              <ol className="pa-rows">
                {a.journal.map((row) => (
                  <li key={`${row.sequence ?? row.at}-${row.decision}`} className={`pa-row mk-agent${row.isRefusal ? " pa-row-refusal" : ""}`}>
                    <div className="pa-row-line">
                      <strong className={row.isRefusal ? "pa-threat" : undefined}>{row.decision}</strong>
                      {row.isRefusal ? <Tag tone="threat">Refused</Tag> : null}
                      {row.isTest ? <Tag tone="quiet">test</Tag> : null}
                      {row.aiModel ? <Tag tone="proof">AI decision ({row.aiModel})</Tag> : null}
                    </div>
                    {row.reason ? <p className="pa-soft"><span className="sr-only">Reason: </span>{filterReason(row.reason).text}</p> : null}
                    <p className="pa-small"><time dateTime={row.at}>{utc(row.at)}</time> {row.link ? <Out href={row.link}>on HashScan</Out> : null}</p>
                  </li>
                ))}
              </ol>
            )}
            <p className="pa-small">The 20 newest entries. A reason comes from the agent (from its AI and market data, when it has an AI), is filtered before it is stored and again here, and is shown for reading only.</p>
          </Panel>
          {a.refusals.length > 0 ? (
            <Panel title="Refusals" aside="a refusal is good news: the rule held">
              <ul className="pa-rows">
                {a.refusals.map((r, i) => (
                  <li key={i} className="pa-row mk-agent pa-row-refusal">
                    <p className="pa-threat"><strong>{r.text}</strong> {r.isTest ? <Tag tone="quiet">test</Tag> : null}</p>
                    <p className="pa-small"><When iso={r.at} relativeOnly /> {r.link ? <Out href={r.link}>on HashScan</Out> : null}</p>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          {waiting ? null : approvals}
        </div>

        <aside className="pa-stack">
          <Panel title="Its rules">
            {a.reference ? (
              <p className="pa-num">
                Reference <strong>{a.reference.price} USD</strong> {a.reference.source === "born" ? "at its start" : "when it was set"}; buys at <strong>{a.reference.triggerPrice} USD</strong> or under.{" "}
                <span className="pa-small"><When iso={a.reference.at} relativeOnly /></span> <Out href={a.reference.link} className="pa-small">on HashScan</Out>
              </p>
            ) : null}
            {isSentinel ? (
              <div className="pa-stack">
                <p>A Sentinel has no vault and no budget. It can only pause the vaults of the agents it watches; it never resumes, stops, spends or changes their rules. Only the owner resumes them.</p>
                <p>Watching: {a.watching!.length > 0 ? <AgentNames names={a.watching!} owner={a.owner} /> : <span className="pa-soft">no agent now</span>}.</p>
              </div>
            ) : a.rules ? (
              <RulesView rules={a.rules} />
            ) : (
              <p className="pa-soft">No rules published.</p>
            )}
            {isSentinel ? null : (
              <div className="pa-stack">
                <p className="pa-label">Rules hash</p>
                {a.rulesHash ? <p className="pa-mono">{a.rulesHash}</p> : <p className="pa-soft">no hash on chain</p>}
                <p>
                  {rulesMatch === true ? <Tag tone="proof">The vault's policyOf() returns the same hash</Tag> : rulesMatch === false ? <Tag tone="threat">Different from the vault's policyOf()</Tag> : <span className="pa-soft">The vault's hash is not read yet.</span>}
                </p>
              </div>
            )}
          </Panel>
          <Panel title="Where it runs">
            {a.host ? (
              <Facts
                items={[
                  ["Host", <Id value={a.host.account} href={hashscanAccount(a.host.account)} />],
                  ["Verified", a.host.admissionLink ? <Out href={a.host.admissionLink}>Admission on HashScan</Out> : "yes"],
                  a.host.expiresAt ? ["Admission ends", <When iso={a.host.expiresAt} />] : null,
                ]}
              />
            ) : (
              <p className="pa-soft">Its host machine is not admitted on Hedera now.</p>
            )}
          </Panel>
          <Panel title="On Hedera">
            <Facts
              items={[
                ["Agent account", <Id value={a.account} href={hashscanAccount(a.account)} />],
                ["Vault", a.vault ? <Id value={a.vault} href={a.links.vault} /> : <span className="pa-soft">none</span>],
                ["Journal topic", <Id value={a.journalTopic} href={a.links.journal} />],
                ["Orders topic", <Id value={a.ordersTopic} href={a.links.orders} />],
                ["ERC-8004 identity", a.erc8004AgentId ? <><span className="pa-mono">{a.erc8004AgentId}</span> {a.links.identity ? <Out href={a.links.identity}>registry</Out> : null}</> : <span className="pa-soft">not registered</span>],
                ["Stopped", a.isStopped || a.state === "stopped" ? "yes" : "no"],
              ]}
            />
          </Panel>
        </aside>
      </div>
    </>
  );
}

function Spend({ a }: { a: AgentDetail }) {
  const b = a.budget;
  const hbar = b ? <p className="pa-num"><strong>{b.hbarBalance} HBAR</strong> <span className="pa-soft">on its account for network fees</span></p> : null;
  if (a.vault === null) return <div className="pa-stack"><p>It spends nothing: it has no vault, no allowance and buys no AI decision.</p>{hbar}</div>;
  if (!b) return <p className="pa-soft">Its budget is not read yet.</p>;
  return (
    <div className="pa-stack">
      {b.tokens.map((t) => (
        <div key={t.tokenId} className="pa-stack">
          <p className="pa-label">{tokenName(t.tokenId, t.symbol)}</p>
          <Meter spent={t.spentToday} cap={t.dailyCap} ratio={ratio(t.spentToday, t.dailyCap)} unit={tokenUnit(t.tokenId, t.symbol)} />
          <p className="pa-small pa-num">At most {t.maxPerOperation} per operation, {t.allowanceLeft !== null ? `${t.allowanceLeft} left in the owner's allowance` : "allowance read at each refresh"}</p>
        </div>
      ))}
      {b.aiSpentToday !== null && b.topUpDailyCap !== null ? (
        <div className="pa-stack">
          <p className="pa-label">AI decisions (bought with the top-up)</p>
          <Meter spent={b.aiSpentToday} cap={b.topUpDailyCap} ratio={ratio(b.aiSpentToday, b.topUpDailyCap)} unit="USDC" />
        </div>
      ) : null}
      {hbar}
    </div>
  );
}

const STATUS_WORDS: Record<ApprovalRow["status"], string> = { pending: "waiting for the owner", approved: "approved", executed: "done", expired: "expired" };

/** One request of the green light: a swap is one swap on the exact route and minimum output the agent asked for. */
function ApprovalText({ row: x }: { row: ApprovalRow }) {
  const what = x.swap ? (
    <>one swap of <strong className="pa-num">{x.amount} {tokenUnit(x.tokenId ?? x.swap.tokenIn, x.symbol)}</strong>: {pathWords(x.swap.venue, x.swap.path)}, at least <strong className="pa-num">{x.swap.minimumOut} {tokenUnit(x.swap.tokenOut, x.swap.symbolOut)}</strong> out</>
  ) : (
    <>
      {x.action === "pay" ? "a payment of " : x.action === "top-up" ? "a top-up of " : x.action === "swap" ? "one swap of " : ""}
      <strong className="pa-num">{x.amount} {tokenUnit(x.tokenId, x.symbol)}</strong>
      {x.action === "swap" ? " (its route is not read yet; the owner's dialog shows it)" : null}
    </>
  );
  const s = x.status;
  return (
    <p>
      Request <span className="pa-mono">{x.id}</span>: {what}.{" "}
      <Tag tone={s === "pending" ? "caution" : s === "expired" ? "quiet" : "proof"}>{STATUS_WORDS[s]}</Tag>{" "}
      <span className="pa-small">{s === "pending" ? "until " : s === "approved" ? "to be made by " : s === "expired" ? "ended " : ""}{s === "executed" ? null : <When iso={x.expiresAt} relativeOnly />}</span>
    </p>
  );
}

function AgentNames({ names, owner }: { names: readonly string[]; owner: string }) {
  return <>{names.map((n, i) => <span key={n}>{i > 0 ? ", " : ""}<Go to={`/agents/${n}?owner=${owner}`} className="pa-mono">{n}</Go></span>)}</>;
}

/** An account as its `0.0.x` id (linked) for a long-zero address, else the address. */
function AddressRef({ address }: { address: string }) {
  const id = fromLongZero(address);
  return id ? <Id value={id} href={hashscanAccount(id)} /> : <span className="pa-mono">{address}</span>;
}

function RulesView({ rules }: { rules: VaultRules }) {
  return (
    <div className="pa-stack">
      <ul className="pa-list pa-num">
        {rules.tokens.map((t) => {
          const id = fromLongZero(t.token) ?? t.token;
          return (
            <li key={t.token}>
              <strong>{tokenName(id, id)}</strong>: at most {capText(t.dailyCap, id)} a day, {capText(t.maxPerOp, id)} per operation
              {t.softLimit ? <>; above {capText(t.softLimit, id)}, only once the owner approves that exact spend</> : null}
            </li>
          );
        })}
      </ul>
      <p className="pa-num">{rules.topUpDailyCap === 0 ? "No top-up: it buys no AI decision." : <>Top-up for AI decisions: at most {units(rules.topUpDailyCap)} USDC a day.</>}</p>
      <p>{rules.recipients.length === 0 ? "May pay no one." : <>May pay only: {rules.recipients.map(addressName).join(", ")}.</>}</p>
      <p>
        {rules.swapRoutes.length === 0
          ? "May not swap."
          : <>May swap only: {rules.swapRoutes.map((r) => `${pathWords(r.venue, r.path)}${r.minRate === 0 ? "" : ", with a minimum rate"}`).join("; ")}.</>}
      </p>
      <p>Ends <When iso={new Date(rules.endsAt * 1000).toISOString()} />.</p>
      <p>{/^0x0{40}$/.test(rules.guardian) ? "No Sentinel can pause it." : <>Its Sentinel <AddressRef address={rules.guardian} /> can pause it, and do nothing else.</>}</p>
    </div>
  );
}
