import type { ReactNode } from "react";
import { CopyButton, HashscanLink, Id, When } from "../components/ui.tsx";
import { Seal } from "../components/Seal.tsx";
import { ASSISTANTS, NODE_MIN, ONE_SHOT_DOCS_URL, SITE, oneShotCommand } from "../config.ts";
import { useApi, usePolled } from "../hooks.ts";
import { plural } from "../lib/format.ts";
import { Link } from "../router.tsx";

/** The rule, in the words of the route our machines were admitted by (DEMO.md § 1). */
export function ruleSentence(routeC: boolean): string {
  return routeC
    ? "Nothing touches your code, your files or your money unless the machine was verified and its proof made public on Hedera first."
    : "Nothing touches your code, your files or your money unless the chain checked the machine first.";
}

export function HomePage() {
  const api = useApi();
  const machines = usePolled(() => api.machines(), "home-machines");
  const skills = usePolled(() => api.skills(), "home-skills");
  const health = usePolled(() => api.health(), "home-health", 60_000);
  const demoOwner = health.data?.demoOwner ?? null;
  const fleet = usePolled(() => (demoOwner ? api.fleet(demoOwner) : Promise.resolve({ kind: "pending" as const, message: "no demo fleet set" })), `home-fleet-${demoOwner}`);

  const m = machines.data;
  // The route A sentence ("the chain checked") only when every admitted machine came in by route A;
  // with none, with route C only, or with a mix of both, the route C sentence (our verifier checked,
  // Hedera published), which is true of both routes.
  const routeA = (m?.routes.A ?? 0) > 0 && (m?.routes.C ?? 0) === 0;
  const verified = m?.machines.filter((x) => x.verified) ?? [];
  const sealed = verified.find((x) => x.role === "inference") ?? verified[0] ?? null;
  const paidSkill = skills.data?.skills.find((s) => s.receipts.count > 0) ?? skills.data?.skills[0] ?? null;
  const agent = fleet.data?.agents[0] ?? null;
  const notDeployed = machines.latest?.kind === "not-deployed";

  return (
    <div>
      <section className="grid items-center gap-10 md:grid-cols-[minmax(0,1fr)_auto]">
        <div>
          <h1 className="max-w-[24ch] text-[2rem] leading-[1.12] font-bold tracking-[-0.015em] sm:text-[2.7rem]">{ruleSentence(!routeA)}</h1>
          <p className="mt-5 max-w-[60ch] text-lg text-muted">
            Install agent skills and run online agents without trusting them. Each one runs in a sealed machine admitted on Hedera before you pay it, once its Intel quote was checked (by a
            Hedera contract, or by our published verifier whose signature Hedera checks). You pay it in USDC, and every receipt (as a hash), every agent decision and every refused vault spend
            is on Hedera.
          </p>
          <div className="mt-7 grid max-w-[64ch] gap-3">
            {ASSISTANTS.map((a) => (
              <div key={a.id}>
                <p className="m-0 text-sm font-semibold">{a.label}</p>
                <div className="mt-1 flex flex-col items-start gap-2 sm:flex-row sm:gap-3">
                  <code className="w-full min-w-0 rounded sm:flex-1 border border-rule bg-surface px-3 py-2 font-mono text-[0.92rem] whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {oneShotCommand(a.id)}
                  </code>
                  <CopyButton text={oneShotCommand(a.id)} label={`Copy the ${a.label} line`} />
                </div>
              </div>
            ))}
          </div>
          {SITE.cliPublished ? null : (
            <p className="mt-2 max-w-[64ch] text-sm text-muted">
              Not published on npm yet: these lines run from a fresh clone of <a href={SITE.repoUrl}>the repository</a>. Node {NODE_MIN}+; the Claude Code line also
              installs the panel module when the <code>claude</code> command is there. Step by step: <a href={ONE_SHOT_DOCS_URL}>How to try it</a>.
            </p>
          )}
          <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 font-semibold">
            <Link to="/trapped">Try the trapped skill, no wallet needed</Link>
            <Link to="/proofs">Check the machines yourself</Link>
          </div>
        </div>
        <figure className="m-0 flex flex-col items-center gap-2 md:w-60">
          {sealed ? (
            <>
              <Seal hash={sealed.imageId} verified draw size={200} label={`Seal drawn from the image fingerprint of the ${sealed.role} machine`} />
              <figcaption className="text-center text-sm text-muted">
                Drawn from the image fingerprint of the {sealed.role === "inference" ? "inference gateway" : sealed.role} that Hedera admitted{" "}
                <When iso={sealed.admittedAt} relativeOnly />.{" "}
                <HashscanLink href={sealed.admissionLink}>Its admission on HashScan</HashscanLink>
              </figcaption>
            </>
          ) : (
            <>
              <Seal hash="0x00" verified={false} size={200} label="No machine admitted yet" />
              <figcaption className="text-center text-sm text-muted">{notDeployed ? "No machine is admitted yet: nothing is deployed on Hedera testnet." : "Reading the machines from Hedera…"}</figcaption>
            </>
          )}
        </figure>
      </section>

      <section className="mt-14 max-w-[68ch] border-t border-rule pt-6">
        <p className="text-lg">
          This summer, a family of cloned, then trojanized agent skills gained 1.7 million installs. That figure is cumulative installs, not distinct victims (Zenity Labs at Black Hat, reported on 7 Aug 2026).
        </p>
        <p className="mt-2 text-muted">
          Our own measurement of what one coding session sends out: <Link to="/measurement">see the measurement</Link>.
        </p>
      </section>

      <section className="mt-14" aria-labelledby="live">
        <h2 id="live" className="border-b border-rule pb-2 text-xl font-bold">
          What Hedera shows right now
        </h2>
        <ul className="m-0 list-none divide-y divide-rule p-0">
          <Proof title="Verified machines" href="/proofs" link={sealed ? { href: sealed.admissionLink, label: "Newest admission on HashScan" } : null}>
            {m ? (
              <>
                {plural(m.verifiedCount, "machine is", "machines are")} verified on Hedera now
                {sealed ? (
                  <>
                    . The {sealed.role} machine runs {sealed.systemImage ?? "its admitted image"}; its admission ends <When iso={sealed.expiresAt} relativeOnly />.
                  </>
                ) : (
                  "."
                )}
              </>
            ) : notDeployed ? (
              "No machine yet: nothing is deployed on Hedera testnet."
            ) : (
              "Reading…"
            )}
          </Proof>
          <Proof title="Paid skills" href={paidSkill ? `/skills/${paidSkill.id}` : "/skills"} link={paidSkill ? { href: paidSkill.publishLink, label: "Its registration on HashScan" } : null}>
            {paidSkill ? (
              <>
                <span className="font-semibold">{paidSkill.id}</span> was paid {plural(paidSkill.receipts.count, "time")} ({paidSkill.receipts.revenue} USDC); its creator received {paidSkill.creatorEarnings} USDC, paid by the sealed
                machine itself.
              </>
            ) : skills.latest?.kind === "not-deployed" ? (
              "No skill yet: the store's registry is not deployed."
            ) : skills.data ? (
              "No skill is published yet."
            ) : (
              "Reading…"
            )}
          </Proof>
          <Proof title="An online agent" href={agent && demoOwner ? `/agents/${agent.name}?owner=${demoOwner}` : "/agents"} link={agent?.lastAction ? { href: agent.lastAction.link, label: "Its last action on HashScan" } : null}>
            {agent ? (
              <>
                <span className="font-semibold">{agent.name}</span> ({agent.template}) is {agent.state}
                {agent.lastAction ? <>. Last action, <When iso={agent.lastAction.at} relativeOnly />: {agent.lastAction.text}</> : null}. Its owner is <Id value={fleet.data!.owner} />.
              </>
            ) : demoOwner === null ? (
              "No demo fleet is set yet."
            ) : fleet.data ? (
              "The demo fleet has no agent yet."
            ) : (
              "Reading…"
            )}
          </Proof>
        </ul>
      </section>
    </div>
  );
}

function Proof({ title, href, link, children }: { title: string; href: string; link: { href: string | null; label: string } | null; children: ReactNode }) {
  return (
    <li className="grid gap-2 py-5 sm:grid-cols-[12rem_minmax(0,1fr)_auto] sm:items-baseline sm:gap-6">
      <Link to={href} className="font-semibold">
        {title}
      </Link>
      <p className="m-0 max-w-[64ch]">{children}</p>
      {link?.href ? (
        <HashscanLink href={link.href} className="text-sm whitespace-nowrap">
          {link.label}
        </HashscanLink>
      ) : (
        <span />
      )}
    </li>
  );
}
