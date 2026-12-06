/**
 * The agent page: the panel of Claude Code for a judge without Claude Code (spec S4 § 1, spec S7
 * § 4). Read-only, no wallet: the state, the day's spend against the caps, the last action, the
 * journal with its filtered reasons, the refusals, the vault's rules and their hash, the verified
 * host. Refreshed every 15 s, like the panel.
 */
import { EntityIdSchema, HEDERA_TESTNET_EXTERNAL, filterReason, knownToken, fromLongZeroAddress, hashscanAccountUrl, type AgentDetail, type ApprovalRow, type SwapVenue, type VaultRules } from "@am/sdk";
import { Badge, Facts, Freshness, Gate, Hash, HashscanLink, Id, Meter, Notice, PageTitle, Section, StateBadge, Unavailable, When } from "../components/ui.tsx";
import { useApi, usePolled } from "../hooks.ts";
import { ratio, utc } from "../lib/format.ts";
import { tokenUnit } from "../lib/tokens.ts";
import { Link } from "../router.tsx";

/**
 * The page's longer wording of the product's two USDCs. Which tokens are known, and their symbols
 * and decimals, is the sdk's table (`knownToken`): this wording is used only for a token it knows.
 */
const TOKEN_WORDING: Record<string, { long: string; short: string }> = {
  [HEDERA_TESTNET_EXTERNAL.saucerUsdc.tokenId]: { long: "USDC (SaucerSwap test, for swaps)", short: "USDC (SaucerSwap test)" },
  [HEDERA_TESTNET_EXTERNAL.usdc.tokenId]: { long: "USDC (Circle, for AI decisions and payments)", short: "USDC (Circle)" },
};

/** A known token's name on this page; null for a token the product does not know. */
function knownName(tokenId: string, form: "long" | "short"): string | null {
  const known = knownToken(tokenId);
  return known === null ? null : (TOKEN_WORDING[tokenId]?.[form] ?? known.label);
}

const tokenName = (tokenId: string, symbol: string): string => knownName(tokenId, "long") ?? tokenUnit(tokenId, symbol);

export function AgentPage({ name, owner }: { name: string; owner: string | null }) {
  const api = useApi();
  const validOwner = owner !== null && EntityIdSchema.safeParse(owner).success;
  const polled = usePolled(
    () => (validOwner ? api.agent(name, owner!) : Promise.resolve({ kind: "failed" as const, message: "Give the owner's account in the address: ?owner=0.0.1234." })),
    `agent-${name}-${owner}`,
  );
  if (!validOwner) {
    return (
      <div>
        <PageTitle>
          <span className="font-mono">{name}</span>
        </PageTitle>
        <Unavailable result={{ kind: "failed", message: "This page needs the owner's account: add ?owner=0.0.1234 to its address, or open it from the agents page." }} what="this agent" />
      </div>
    );
  }
  return (
    <>
      {polled.data === null ? (
        <PageTitle>
          <span className="font-mono">{name}</span>
        </PageTitle>
      ) : null}
      <Gate polled={polled} what="this agent">
        {(detail) => <AgentView detail={detail} />}
      </Gate>
    </>
  );
}

export function AgentView({ detail: a }: { detail: AgentDetail }) {
  const rulesMatch = a.rulesHash !== null && a.policyHash != null ? a.rulesHash === a.policyHash : null;
  const isSentinel = a.vault === null && a.watching !== undefined;
  // A spend waiting for the owner comes first: it is what the owner (and a judge) must see.
  const waiting = a.approvals.some((x) => (x.status ?? "pending") === "pending");
  const approvals =
    a.approvals.length > 0 ? (
      <Section title={waiting ? "Waiting for the owner's approval" : "Large spends and the owner's approval"} aside="the vault keeps the exact terms">
        <ul className="m-0 list-none space-y-3 p-0">
          {a.approvals.map((x) => (
            <li key={x.id}>
              <ApprovalText row={x} />
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-muted">Only the owner can approve, from Claude Code, within 1 hour of the request; the agent then has 30 minutes to make exactly that spend.</p>
      </Section>
    ) : null;
  return (
    <div>
      <PageTitle
        lead={
          <>
            {a.template}
            {a.aiModel ? <>, its decisions taken by {a.aiModel} in a sealed machine</> : null}
            {isSentinel ? <>, watching {a.watching!.length > 0 ? <AgentNames names={a.watching!} owner={a.owner} /> : "no agent now"}</> : null}. Owner{" "}
            <Id value={a.owner} href={hashscanAccountUrl(a.owner)} />.
          </>
        }
      >
        <span className="font-mono">{a.name}</span>
      </PageTitle>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <StateBadge state={a.state} />
        <span>
          since <When iso={a.stateSince} />
        </span>
        {a.pausedBy ? <span className="text-muted">paused by {a.pausedBy === "sentinel" ? "the Sentinel" : "its owner"}</span> : null}
        {a.nextTurn ? (
          <span className="text-muted">
            next turn <When iso={a.nextTurn} relativeOnly />
          </span>
        ) : null}
      </div>
      <div className="mt-3">
        <Freshness updatedAt={a.updatedAt} source={a.source} />
      </div>
      <p className="mt-3 max-w-[70ch] text-sm text-muted">
        Read-only: public data from Hedera, no wallet. Only the owner can pause, stop or top up this agent, from Claude Code; the vault and the network cap every spend anyway.{" "}
        <Link to={`/agents?owner=${a.owner}`}>The owner's other agents</Link>
      </p>

      {a.alerts.length > 0 ? (
        <div className="mt-6 space-y-2">
          {a.alerts.map((alert, i) => (
            <Notice key={i} tone={alert.isTest ? "neutral" : "refused"}>
              <span className="font-semibold">{alert.text}</span>
              {alert.at ? (
                <span className="text-muted">
                  {" "}
                  (<When iso={alert.at} relativeOnly />)
                </span>
              ) : null}
              {alert.link ? (
                <>
                  {" "}
                  <HashscanLink href={alert.link}>on HashScan</HashscanLink>
                </>
              ) : null}
            </Notice>
          ))}
        </div>
      ) : null}

      <div className="mt-10 grid gap-x-12 gap-y-12 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          {waiting ? approvals : null}
          <Section title={a.vault === null ? "What it spends" : "Today's spend against its caps"} aside={a.vault ? "the vault's rolling 24 h" : null}>
            {a.vault === null ? (
              <div className="space-y-2">
                <p>It spends nothing: it has no vault, no allowance and buys no AI decision.</p>
                {a.budget ? (
                  <p className="tabular text-sm">
                    <span className="font-semibold">{a.budget.hbarBalance} HBAR</span> <span className="text-muted">on its account for network fees</span>
                  </p>
                ) : null}
              </div>
            ) : a.budget ? (
              <div className="space-y-5">
                {a.budget.tokens.map((t) => (
                  <div key={t.tokenId}>
                    <p className="mb-1 text-sm font-semibold">{tokenName(t.tokenId, t.symbol)}</p>
                    <Meter spent={t.spentToday} cap={t.dailyCap} ratio={ratio(t.spentToday, t.dailyCap)} unit={tokenUnit(t.tokenId, t.symbol)} />
                    <p className="tabular mt-1 flex flex-wrap gap-x-5 text-sm text-muted">
                      <span>At most {t.maxPerOperation} per operation</span>
                      <span>{t.allowanceLeft !== null ? `${t.allowanceLeft} left in the owner's allowance` : "Allowance not read yet"}</span>
                    </p>
                  </div>
                ))}
                {a.budget.aiSpentToday !== null && a.budget.topUpDailyCap !== null ? (
                  <div>
                    <p className="mb-1 text-sm font-semibold">AI decisions (bought with the top-up)</p>
                    <Meter spent={a.budget.aiSpentToday} cap={a.budget.topUpDailyCap} ratio={ratio(a.budget.aiSpentToday, a.budget.topUpDailyCap)} unit="USDC" />
                  </div>
                ) : null}
                <p className="tabular text-sm">
                  <span className="font-semibold">{a.budget.hbarBalance} HBAR</span> <span className="text-muted">on its account for network fees</span>
                </p>
              </div>
            ) : (
              <p className="text-muted">Its budget is not read yet.</p>
            )}
          </Section>

          <Section title="Last action">
            {a.lastAction ? (
              <p className={a.lastAction.isRefusal ? "text-refused" : ""}>
                <span className="font-semibold">{a.lastAction.text}</span>
                {a.lastAction.isTest ? (
                  <>
                    {" "}
                    <Badge tone="quiet">test</Badge>
                  </>
                ) : null}{" "}
                <span className="text-muted">
                  <When iso={a.lastAction.at} relativeOnly />
                </span>{" "}
                {a.lastAction.link ? <HashscanLink href={a.lastAction.link}>on HashScan</HashscanLink> : null}
              </p>
            ) : (
              <p className="text-muted">No action yet.</p>
            )}
          </Section>

          <Section title="Journal" aside={a.links.journal ? <HashscanLink href={a.links.journal}>The whole journal on HashScan</HashscanLink> : null}>
            <ol className="m-0 list-none divide-y divide-rule p-0">
              {a.journal.map((row) => (
                <li key={`${row.sequence ?? row.at}-${row.decision}`} className="py-3">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className={`font-semibold ${row.isRefusal ? "text-refused" : ""}`}>{row.decision}</span>
                    {row.isRefusal ? <Badge tone="refused">Refused</Badge> : null}
                    {row.isTest ? <Badge tone="quiet">test</Badge> : null}
                    {row.aiModel ? <Badge tone="neutral">AI decision ({row.aiModel})</Badge> : null}
                  </div>
                  {row.reason ? (
                    <p className="mt-1 max-w-[70ch] text-[0.95rem] text-muted">
                      <span className="sr-only">Reason: </span>
                      {filterReason(row.reason).text}
                    </p>
                  ) : null}
                  <p className="mt-1 text-sm text-muted">
                    <time dateTime={row.at}>{utc(row.at)}</time> {row.link ? <HashscanLink href={row.link}>on HashScan</HashscanLink> : null}
                  </p>
                </li>
              ))}
            </ol>
            {a.journal.length === 0 ? <p className="text-muted">The journal is empty.</p> : null}
            <p className="mt-3 text-sm text-muted">The 20 newest entries. A reason comes from the agent (from its AI and market data, when it has an AI), is filtered before it is stored and again here, and is shown for reading only.</p>
          </Section>

          {a.refusals.length > 0 ? (
            <Section title="Refusals" aside="a refusal is good news: the rule held">
              <ul className="m-0 list-none space-y-2 p-0">
                {a.refusals.map((r, i) => (
                  <li key={i} className="text-refused">
                    <span className="font-semibold">{r.text}</span> {r.isTest ? <Badge tone="quiet">test</Badge> : null}{" "}
                    <span className="text-muted">
                      <When iso={r.at} relativeOnly />
                    </span>{" "}
                    {r.link ? <HashscanLink href={r.link}>on HashScan</HashscanLink> : null}
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}

          {waiting ? null : approvals}
        </div>

        <aside className="min-w-0">
          <Section title="Its rules">
            {a.reference ? (
              <p className="tabular mb-3 text-[0.95rem]">
                Reference <span className="font-semibold">{a.reference.price} USD</span> {a.reference.source === "born" ? "at its start" : "when it was set"}; buys at{" "}
                <span className="font-semibold">{a.reference.triggerPrice} USD</span> or under.{" "}
                <span className="text-sm text-muted">
                  <When iso={a.reference.at} relativeOnly />
                </span>{" "}
                <HashscanLink href={a.reference.link} className="text-sm">
                  on HashScan
                </HashscanLink>
              </p>
            ) : null}
            {isSentinel ? (
              <div className="space-y-2 text-[0.95rem]">
                <p>A Sentinel has no vault and no budget. It can only pause the vaults of the agents it watches; it never resumes, stops, spends or changes their rules. Only the owner resumes them.</p>
                <p>Watching: {a.watching!.length > 0 ? <AgentNames names={a.watching!} owner={a.owner} /> : <span className="text-muted">no agent now</span>}.</p>
              </div>
            ) : a.rules ? (
              <RulesView rules={a.rules} />
            ) : (
              <p className="text-muted">No rules published.</p>
            )}
            {isSentinel ? null : <div className="mt-4 text-sm">
              <p className="font-semibold">Rules hash</p>
              {a.rulesHash ? <Hash value={a.rulesHash} full copy /> : <span className="text-muted">no hash on chain</span>}
              <p className="mt-1">
                {rulesMatch === true ? (
                  <Badge tone="seal">The vault's policyOf() returns the same hash</Badge>
                ) : rulesMatch === false ? (
                  <Badge tone="refused">Different from the vault's policyOf()</Badge>
                ) : (
                  <span className="text-muted">The vault's hash is not read yet.</span>
                )}
              </p>
            </div>}
          </Section>

          <Section title="Where it runs">
            {a.host ? (
              <Facts
                items={[
                  ["Host", <Id value={a.host.account} href={hashscanAccountUrl(a.host.account)} />],
                  ["Verified", a.host.admissionLink ? <HashscanLink href={a.host.admissionLink}>Admission on HashScan</HashscanLink> : "yes"],
                  a.host.expiresAt ? ["Admission ends", <When iso={a.host.expiresAt} />] : null,
                ]}
              />
            ) : (
              <p className="text-muted">Its host machine is not admitted on Hedera now.</p>
            )}
          </Section>

          <Section title="On Hedera">
            <Facts
              items={[
                ["Agent account", <Id value={a.account} href={hashscanAccountUrl(a.account)} />],
                ["Vault", a.vault ? <Id value={a.vault} href={a.links.vault} /> : <span className="text-muted">none</span>],
                ["Journal topic", <Id value={a.journalTopic} href={a.links.journal ?? null} />],
                ["Orders topic", <Id value={a.ordersTopic} href={a.links.orders} />],
                ["ERC-8004 identity", a.erc8004AgentId ? <><span className="font-mono">{a.erc8004AgentId}</span> {a.links.identity ? <HashscanLink href={a.links.identity}>registry</HashscanLink> : null}</> : <span className="text-muted">not registered</span>],
                ["Stopped", a.isStopped || a.state === "stopped" ? "yes" : "no"],
              ]}
            />
          </Section>
        </aside>
      </div>
    </div>
  );
}

function units(value: number, decimals = 6): string {
  const whole = Math.trunc(value / 10 ** decimals);
  const frac = String(value % 10 ** decimals).padStart(decimals, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac}`;
}

function addressName(address: string): string {
  const named: Record<string, string> = {
    "0x0000000000000000000000000000000000159398": "SaucerSwap V2 router",
    "0x0000000000000000000000000000000000004b40": "SaucerSwap V1 router",
  };
  if (named[address.toLowerCase()]) return named[address.toLowerCase()]!;
  try {
    return fromLongZeroAddress(address) ?? address;
  } catch {
    return address;
  }
}

/** A swap route in words: its tokens in order, the venue and, on V2, each pool's fee. */
function routeText(route: VaultRules["swapRoutes"][number]): string {
  const floor = route.minRate === undefined || route.minRate === 0 ? "" : ", with a minimum rate";
  return `${pathWords(route.venue, route.path)}${floor}`;
}

/** `USDC (SaucerSwap test) → WHBAR on SaucerSwap V2 (pool fee 0.30 %)`, from a packed path. */
export function pathWords(venue: SwapVenue, path: string): string {
  const hex = path.slice(2).toLowerCase();
  const tokens: string[] = [];
  const fees: string[] = [];
  if (venue === "V2") {
    for (let i = 0; i + 40 <= hex.length; i += 46) {
      tokens.push(`0x${hex.slice(i, i + 40)}`);
      if (i + 46 <= hex.length) fees.push(`${(parseInt(hex.slice(i + 40, i + 46), 16) / 10_000).toFixed(2)} %`);
    }
  } else {
    for (let i = 0; i + 40 <= hex.length; i += 40) tokens.push(`0x${hex.slice(i, i + 40)}`);
  }
  const names = tokens.map((t) => {
    const id = fromLongZeroAddress(t) ?? t;
    return knownName(id, "short") ?? id;
  });
  const where = venue === "V2" ? `SaucerSwap V2 (pool fee ${fees.join(", ")})` : "SaucerSwap V1";
  return `${names.join(" → ")} on ${where}`;
}

const STATUS_WORDS: Record<NonNullable<ApprovalRow["status"]>, string> = {
  pending: "waiting for the owner",
  approved: "approved",
  executed: "done",
  expired: "expired",
};

/** One request of the green light: a swap is one swap on the exact route and minimum output the agent asked for. */
export function ApprovalText({ row: x }: { row: ApprovalRow }) {
  const status = x.status ?? "pending";
  const what = x.swap ? (
    <>
      one swap of <span className="tabular font-semibold">{x.amount} {tokenUnit(x.tokenId ?? x.swap.tokenIn, x.symbol)}</span>: {pathWords(x.swap.venue, x.swap.path)}, at least{" "}
      <span className="tabular font-semibold">
        {x.swap.minimumOut} {tokenUnit(x.swap.tokenOut, x.swap.symbolOut)}
      </span>{" "}
      out
    </>
  ) : (
    <>
      {x.action === "pay" ? "a payment of " : x.action === "top-up" ? "a top-up of " : x.action === "swap" ? "one swap of " : ""}
      <span className="tabular font-semibold">
        {x.amount} {tokenUnit(x.tokenId, x.symbol)}
      </span>
      {x.action === "swap" ? " (its route is not read yet; the owner's dialog shows it)" : null}
    </>
  );
  return (
    <>
      Request <span className="font-mono">{x.id}</span>: {what}.{" "}
      <Badge tone={status === "pending" ? "caution" : status === "expired" ? "quiet" : "seal"}>{STATUS_WORDS[status]}</Badge>{" "}
      <span className="text-sm text-muted">
        {status === "pending" ? "until " : status === "approved" ? "to be made by " : status === "expired" ? "ended " : ""}
        {status === "executed" ? null : <When iso={x.expiresAt} relativeOnly />}
      </span>
    </>
  );
}

/** An account as its `0.0.x` id (linked) when the address is a long-zero one, else the short address with a copy button. */
function AddressRef({ address }: { address: string }) {
  let id: string | null = null;
  try {
    id = fromLongZeroAddress(address);
  } catch {
    id = null;
  }
  return id ? <Id value={id} href={hashscanAccountUrl(id)} /> : <Hash value={address} copy />;
}

function AgentNames({ names, owner }: { names: readonly string[]; owner: string }) {
  return (
    <>
      {names.map((n, i) => (
        <span key={n}>
          {i > 0 ? ", " : ""}
          <Link to={`/agents/${encodeURIComponent(n)}?owner=${encodeURIComponent(owner)}`} className="font-mono">
            {n}
          </Link>
        </span>
      ))}
    </>
  );
}

/**
 * A cap of the vault's rules: scaled by the decimals of a token the product knows; any other stays in
 * base units (its decimals are its creator's choice), as the sdk's `tokenAmountText` does.
 */
function capText(value: number, tokenId: string): string {
  const known = knownToken(tokenId);
  return known === null ? `${value} base units` : units(value, known.decimals);
}

function RulesView({ rules }: { rules: VaultRules }) {
  return (
    <div className="space-y-3 text-[0.95rem] [overflow-wrap:anywhere]">
      <ul className="m-0 list-none space-y-1 p-0">
        {rules.tokens.map((t) => {
          const id = fromLongZeroAddress(t.token) ?? t.token;
          return (
            <li key={t.token} className="tabular">
              <span className="font-semibold">{knownName(id, "long") ?? id}</span>: at most {capText(t.dailyCap, id)} a day, {capText(t.maxPerOp, id)} per operation
              {t.softLimit ? <>; above {capText(t.softLimit, id)}, only once the owner approves that exact spend</> : null}
            </li>
          );
        })}
      </ul>
      <p className="tabular">{rules.topUpDailyCap === 0 ? "No top-up: it buys no AI decision." : <>Top-up for AI decisions: at most {units(rules.topUpDailyCap)} USDC a day.</>}</p>
      <p>{rules.recipients.length === 0 ? "May pay no one." : <>May pay only: {rules.recipients.map(addressName).join(", ")}.</>}</p>
      <p>{rules.swapRoutes.length === 0 ? "May not swap." : <>May swap only: {rules.swapRoutes.map(routeText).join("; ")}.</>}</p>
      <p>
        Ends <When iso={new Date(rules.endsAt * 1000).toISOString()} />.
      </p>
      <p>{rules.guardian === "0x0000000000000000000000000000000000000000" ? "No Sentinel can pause it." : <>Its Sentinel <AddressRef address={rules.guardian} /> can pause it, and do nothing else.</>}</p>
    </div>
  );
}
