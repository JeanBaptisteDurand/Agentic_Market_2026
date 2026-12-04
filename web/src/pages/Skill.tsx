/** One skill (spec S4 § 1): the manifest, the fingerprints compared with the verifier's (I13), its machine, its split, its receipts, its report. */
import { hashscanAccountUrl, hashscanTopicUrl } from "@am/sdk";
import type { SkillDetail, SkillListItem } from "@am/api/schemas";
import { Badge, CodeBlock, CopyButton, ExternalLink, Facts, Freshness, Gate, Hash, HashscanLink, Id, Notice, PageTitle, Section, SplitBar, When } from "../components/ui.tsx";
import { Seal } from "../components/Seal.tsx";
import { SettlementNote, uncounted } from "./Agents.tsx";
import { SITE, cliCommand } from "../config.ts";
import { useApi, usePolled } from "../hooks.ts";
import { plural } from "../lib/format.ts";
import { lookAlikeSkillIds } from "../lib/lookAlike.ts";
import { Link } from "../router.tsx";
import { FINDING, SKILL_STATUS } from "./Skills.tsx";

export function SkillPage({ id }: { id: string }) {
  const api = useApi();
  const polled = usePolled(() => api.skill(id), `skill-${id}`);
  // the store's list, for the look-alike warning (ASCII typosquatting): only verified skills count
  const store = usePolled(() => api.skills(), "skills");
  return (
    <>
      {polled.data === null ? (
        <PageTitle>
          <span className="font-mono">{id}</span>
        </PageTitle>
      ) : null}
      <Gate polled={polled} what={`the skill ${id}`}>
        {(detail) => <SkillView skill={detail} store={store.data?.skills ?? null} />}
      </Gate>
    </>
  );
}

function Match({ ok }: { ok: boolean | null }) {
  if (ok === null) return <span className="text-muted">not measured yet</span>;
  return ok ? <Badge tone="seal">Same as published</Badge> : <Badge tone="refused">Differs from what was published</Badge>;
}

/** The verified skills of the store whose id looks like `id` (`lib/lookAlike.ts`), closest first. */
export function verifiedLookAlikes(id: string, store: readonly SkillListItem[]): SkillListItem[] {
  const verified = store.filter((x) => x.status === "verified" && x.id !== id);
  return lookAlikeSkillIds(id, verified.map((x) => x.id)).map((near) => verified.find((x) => x.id === near)!);
}

/** "account 0.0.x" (linked), or a word when the indexer has not resolved it yet. */
function CreatorRef({ account }: { account: string | null }) {
  return account ? (
    <>
      account <Id value={account} href={hashscanAccountUrl(account)} />
    </>
  ) : (
    <>a creator whose account is not resolved yet</>
  );
}

export function SkillView({ skill: s, store = null }: { skill: SkillDetail; store?: readonly SkillListItem[] | null }) {
  const status = SKILL_STATUS[s.status];
  const install = cliCommand(`skill add ${s.id}`);
  const near = store === null ? [] : verifiedLookAlikes(s.id, store);
  return (
    <div>
      <div className="grid gap-8 md:grid-cols-[minmax(0,1fr)_auto]">
        <PageTitle
          lead={
            <>
              {s.summary ?? "Its manifest is not held by our indexer yet."}{" "}
              <span className="text-ink">
                {s.price} USDC per call. <Badge tone={status.tone}>{status.label}</Badge>
              </span>
            </>
          }
        >
          <span className="font-mono">{s.id}</span> <span className="text-xl font-semibold text-muted">{s.version}</span>
        </PageTitle>
        {s.imageId ? <Seal hash={s.imageId} verified={s.status === "verified" || s.status === "flagged"} size={120} label={`Seal drawn from the image fingerprint of ${s.id}`} /> : null}
      </div>
      <Freshness updatedAt={s.updatedAt} />

      {s.status === "flagged" && s.report ? (
        <div className="mt-6 max-w-[72ch]">
          <Notice tone="caution">
            <p className="font-semibold">Flagged: {s.report.findings.map((f) => FINDING[f] ?? f).join(", ") || "see the report"}.</p>
            <p className="mt-1">
              It is admitted on purpose: sealed, its code has no network, so what it reads cannot leave. Installing it asks you to confirm first, with this report shown.
            </p>
          </Notice>
        </div>
      ) : null}

      {near.length > 0 ? (
        <div className="mt-6 max-w-[72ch]">
          <Notice tone="caution">
            <p className="font-semibold">
              Its id looks like {near.length === 1 ? "the verified skill" : "the verified skills"}{" "}
              {near.slice(0, 3).map((x, i) => (
                <span key={x.id}>
                  {i > 0 ? ", " : null}
                  <Link to={`/skills/${x.id}`} className="font-mono">
                    {x.id}
                  </Link>{" "}
                  (by <CreatorRef account={x.creator.account} />)
                </span>
              ))}
              .
            </p>
            <p className="mt-1">
              Skill ids are first come, first served: a look-alike can be someone else&apos;s skill. This one, <span className="font-mono">{s.id}</span>, is by <CreatorRef account={s.creator.account} />. Check the id before you install it; our tool asks you to confirm when an id looks like a verified one.
            </p>
          </Notice>
        </div>
      ) : null}

      <Section title="Install it">
        <p className="mb-2">Ask your coding agent to add it, or run:</p>
        <div className="flex flex-wrap items-center gap-3">
          <code className="rounded border border-rule bg-surface px-3 py-2 font-mono">{install}</code>
          <CopyButton text={install} label="Copy the command" />
        </div>
        <p className="mt-2 text-sm text-muted">
          Before installing, our tool checks that the manifest's hash is the one on Hedera, and writes the skill's instructions itself from the manifest: no text of the creator reaches your agent but its one-line summary.
        </p>
      </Section>

      <Section title="Fingerprints, published and measured">
        <p className="mb-4 max-w-[70ch] text-muted">The verifier builds the image from the source itself; the registry refuses to verify a skill whose measured image differs from the published one.</p>
        <Facts
          items={[
            ["Manifest hash", <><Hash value={s.manifestHash} full copy /> {s.manifestAvailable ? <a href={`${SITE.apiBase}/api/skills/${s.id}/manifest`} className="text-sm">the exact bytes</a> : null}</>],
            ["Published image", s.imageId ? <Hash value={s.imageId} full /> : <span className="text-muted">none (a local skill)</span>],
            ["Measured image", s.measuredImageId ? <Hash value={s.measuredImageId} full /> : <span className="text-muted">not measured yet</span>],
            ["Image", <Match ok={s.fingerprints.imageMatches} />],
            ["Published package", <Hash value={s.packageHash} full />],
            ["Measured package", s.measuredPackageHash ? <Hash value={s.measuredPackageHash} full /> : <span className="text-muted">not measured yet</span>],
            ["Package", <Match ok={s.fingerprints.packageMatches} />],
          ]}
        />
      </Section>

      <Section title="Who is paid">
        <div className="max-w-[40rem] space-y-3">
          <SplitBar split={s.split} />
          <p>
            Creator <Id value={s.creator.account ?? s.creator.address} href={s.creator.account ? hashscanAccountUrl(s.creator.account) : null} />
            {s.creator.external ? ", outside our team," : ""} received <span className="tabular font-semibold">{s.creatorEarnings} USDC</span>, paid by the sealed machine itself after each paid call.
          </p>
          {s.idReassigned ? (
            <Notice tone="neutral">
              {s.idReassigned.creator ? (
                <>
                  The platform gave the id <span className="font-mono">{s.id}</span> to <span className="font-mono">{s.idReassigned.creator}</span>: only that address can publish its next version.
                </>
              ) : (
                <>
                  The platform freed the id <span className="font-mono">{s.id}</span>: the next creator to publish it takes it.
                </>
              )}{" "}
              Versions already published keep their creator. <When iso={s.idReassigned.at} relativeOnly /> <HashscanLink href={s.idReassigned.link}>on HashScan</HashscanLink>
            </Notice>
          ) : null}
          <p className="text-muted">
            {s.votes.averageRating ? `Rated ${s.votes.averageRating} out of 5 by ${plural(s.votes.distinctPayers, "paying user")}, weighted by what each paid (${s.votes.totalWeight} USDC). ` : "No paid vote yet. "}A fake review would cost its creator{" "}
            {s.votes.costOfFakeReview} USDC: the shares that do not come back to it.
            {s.votes.replacedDeployments ? ` The votes contract was redeployed: the votes cast on the ${s.votes.replacedDeployments === 1 ? "deployment" : `${s.votes.replacedDeployments} deployments`} it replaced count too, each receipt once.` : null}
          </p>
        </div>
      </Section>

      <Section title="The machine that runs it">
        {s.machine ? (
          <Facts
            items={[
              ["Machine key", <Hash value={s.machine.address} copy />],
              ["Account", s.machine.account ? <Id value={s.machine.account} href={hashscanAccountUrl(s.machine.account)} /> : "not created yet"],
              ["Verified", s.machine.verified ? <Badge tone="seal">Verified now</Badge> : <Badge tone="refused">Not verified now</Badge>],
              ["Admission", <><HashscanLink href={s.machine.admissionLink}>on HashScan</HashscanLink>, ends <When iso={s.machine.expiresAt} relativeOnly /></>],
              s.ledgerTopic ? ["Its books", <Id value={s.ledgerTopic} href={hashscanTopicUrl(s.ledgerTopic)} />] : null,
            ]}
          />
        ) : (
          <p className="text-muted">No machine runs this skill yet.</p>
        )}
      </Section>

      <Section title={`Receipts (${s.receipts.count})`} aside={`${s.receipts.revenue} USDC in all`}>
        {s.recentReceipts.length === 0 ? <p className="text-muted">No paid call yet.</p> : null}
        <ul className="m-0 list-none divide-y divide-rule p-0">
          {s.recentReceipts.map((r) => (
            <li key={`${r.ledgerTopic}-${r.sequence}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
              <span className={`tabular font-semibold ${uncounted(r) ? "text-muted line-through" : ""}`}>{r.amount} USDC</span>
              <SettlementNote line={r} />
              {r.counterparty ? (
                <span>
                  from <Id value={r.counterparty} href={hashscanAccountUrl(r.counterparty)} />
                </span>
              ) : null}
              {r.payerClass ? <span className="text-sm text-muted">({r.payerClass === "funded-by-us" ? "funded by us" : r.payerClass === "unclassified" ? "not classified yet" : r.payerClass === "mixed" ? "partly funded by us" : r.payerClass})</span> : null}
              <span className="text-sm text-muted">
                <When iso={r.at} relativeOnly />
              </span>
              {r.link ? <HashscanLink href={r.link} className="text-sm">payment</HashscanLink> : null}
              {r.receiptHash ? (
                <span className="text-sm">
                  receipt <Hash value={r.receiptHash} />
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Verification report">
        {s.report ? (
          <Facts
            items={[
              ["Verdict", <Badge tone={SKILL_STATUS[s.report.status].tone}>{SKILL_STATUS[s.report.status].label}</Badge>],
              ["Findings", s.report.findings.length ? s.report.findings.map((f) => FINDING[f] ?? f).join(", ") : "none"],
              ["Report hash", <Hash value={s.report.reportHash} full copy />],
              s.report.reportUrl ? ["Full report", <ExternalLink href={s.report.reportUrl} />] : null,
              ["On HCS", <HashscanLink href={s.report.link}>the verify message</HashscanLink>],
              s.report.setStatusLink ? ["On chain", <HashscanLink href={s.report.setStatusLink}>the status transaction</HashscanLink>] : null,
            ]}
          />
        ) : (
          <p className="text-muted">No report yet.</p>
        )}
      </Section>

      {s.manifest ? (
        <Section title="The manifest" aside="as registered; the creator's own words, shown as text">
          <CodeBlock text={JSON.stringify(s.manifest, null, 2)} label="The manifest" className="p-4 text-[0.85rem]" />
        </Section>
      ) : null}

      <Section title="Versions">
        <ul className="m-0 list-none space-y-1 p-0">
          {s.versions.map((v) => (
            <li key={v.version}>
              <span className="font-mono">{v.version}</span> <Badge tone={SKILL_STATUS[v.status].tone}>{SKILL_STATUS[v.status].label}</Badge>{" "}
              <span className="text-sm text-muted">
                published <When iso={v.publishedAt} relativeOnly />
              </span>{" "}
              <HashscanLink href={v.publishLink} className="text-sm">
                on HashScan
              </HashscanLink>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
