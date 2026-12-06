// The Sealed skills tab of the Proofs page (`/skills`, and `/skills/<id>` inside it), ported from the explorer
// (web/src/pages/Skills.tsx and Skill.tsx, spec S4 § 1): the store, each skill with its status (flagged included),
// price, split, receipts, votes and creator; a skill's page with its install command, its fingerprints published and
// measured (I13), who is paid, its machine, its receipts, its verification report, its manifest (as text) and its
// versions. Live from the indexer, same origin.
import { useState } from "react";
import { cliCommand, CLI_FROM_CLONE } from "@/lib/brand";
import { UnpublishedNote } from "@/components/Unpublished";
import type { TabProps } from "../types";
import {
  PAYER_CLASS_TEXT,
  SKILL_STATUS,
  findingsText,
  readSkill,
  readSkills,
  skillIdOf,
  uncounted,
  verifiedLookAlikes,
  type SkillDetail,
  type SkillItem,
  type SkillsList,
} from "../skillsData";
import { Account, Facts, Ghosts, Hash, Out, Panel, ProofLink, ReadState, SplitBar, Tag, When, plural, topicUrl, usePolled } from "../skillsUi";
import "../skills.css";

export default function Skills({ path }: TabProps) {
  const id = skillIdOf(path);
  return <div className="ps">{id === null ? <Store /> : <SkillPage id={id} />}</div>;
}

// ---------------------------------------------------------------- the store

function Store() {
  const { result, retry } = usePolled(() => readSkills(), "skills");
  return (
    <>
      <p className="ps-lead">
        A skill runs sealed: its code has no network and sees only the files you give it. Hedera holds its fingerprints, its price and its split, and the machine pays its creator itself.
      </p>
      {result === null ? <Ghosts what="the skills" /> : result.kind !== "ok" ? <ReadState result={result} what="the skills" onRetry={retry} /> : <StoreList data={result.data} />}
    </>
  );
}

function StoreList({ data }: { data: SkillsList }) {
  return (
    <Panel
      id="ps-store-h"
      title={plural(data.skills.length, "skill")}
      aside={
        <>
          <span>
            Read <When iso={data.updatedAt} />
          </span>
          <Out href={data.registry.link}>SkillRegistry on HashScan</Out>
        </>
      }
    >
      {data.skills.length === 0 ? (
        <div className="ps-state ps-none">
          <p className="ps-state-h">No skill is published yet.</p>
          <p>Skills appear here once a creator publishes one on Hedera.</p>
        </div>
      ) : (
        <ul className="ps-list">
          {data.skills.map((s) => (
            <SkillRow key={s.id} s={s} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function SkillRow({ s }: { s: SkillItem }) {
  const st = SKILL_STATUS[s.status];
  return (
    <li className={`ps-row ps-row-${st.tone}`}>
      <div className="ps-row-main">
        <div className="ps-row-top">
          <ProofLink to={`/skills/${s.id}`} className="ps-name">
            {s.id}
          </ProofLink>
          <span className="ps-soft ps-mono">{s.version}</span>
          <Tag tone={st.tone}>{st.label}</Tag>
        </div>
        {s.summary ? <p className="ps-desc">{s.summary}</p> : <p className="ps-desc ps-soft">Its manifest is not held by our indexer yet.</p>}
        {s.status === "flagged" && s.report ? (
          <p className="ps-desc ps-caution">
            Flagged: {findingsText(s.report.findings) || "see the report"}. It installs only after you confirm, and sealed it can do nothing with what it found.
          </p>
        ) : null}
        <p className="ps-small">
          Creator <Account id={s.creator.account} fallback={s.creator.address} />
          {s.creator.external ? ", outside our team" : s.creator.external === false ? ", our team" : ""}.{" "}
          {s.machine ? (s.machine.verified ? "Runs on a machine verified now." : "Its machine is not verified now.") : "No machine runs it yet."}
        </p>
      </div>
      <div className="ps-row-side">
        <p className="ps-price">
          <span className="ps-price-n">{s.price}</span> <small>USDC per call</small>
        </p>
        <SplitBar split={s.split} />
        <p className="ps-small">
          Paid {plural(s.receipts.count, "time")} ({s.receipts.revenue} USDC); its creator received <span className="ps-money">{s.creatorEarnings} USDC</span>.
        </p>
        <p className="ps-small">
          {s.votes.averageRating ? `Rated ${s.votes.averageRating} out of 5 by ${plural(s.votes.distinctPayers, "paying user")}, weighted by what each paid.` : "No paid vote yet."}{" "}
          <span className="ps-soft">A fake review costs its creator {s.votes.costOfFakeReview} USDC.</span>
        </p>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- one skill

function SkillPage({ id }: { id: string }) {
  const { result, retry } = usePolled(() => readSkill(id), `skill-${id}`);
  // the store's list, for the look-alike warning (ASCII typosquatting): only verified skills count
  const store = usePolled(() => readSkills(), "skills", 60_000);
  return (
    <>
      <p className="ps-back">
        <ProofLink to="/skills">← All skills</ProofLink>
      </p>
      {result === null ? (
        <>
          <h2 className="ps-title ps-mono">{id}</h2>
          <Ghosts what={`the skill ${id}`} />
        </>
      ) : result.kind !== "ok" ? (
        <>
          <h2 className="ps-title ps-mono">{id}</h2>
          <ReadState result={result} what={`the skill ${id}`} onRetry={retry} />
        </>
      ) : (
        <SkillView s={result.data} store={store.result?.kind === "ok" ? store.result.data.skills : null} />
      )}
    </>
  );
}

function Match({ ok }: { ok: boolean | null }) {
  if (ok === null) return <span className="ps-soft">not measured yet</span>;
  return ok ? <Tag tone="proof">Same as published</Tag> : <Tag tone="threat">Differs from what was published</Tag>;
}

function CreatorRef({ account }: { account: string | null }) {
  return account ? (
    <>
      account <Account id={account} />
    </>
  ) : (
    <>a creator whose account is not resolved yet</>
  );
}

function InstallCommand({ id }: { id: string }) {
  const cmd = cliCommand(`skill add ${id}`);
  const clone = cmd.startsWith(`node ${CLI_FROM_CLONE}`);
  const [copied, setCopied] = useState(false);
  return (
    <div className="ps-cmd">
      <code>
        <span aria-hidden="true">$ </span>
        {cmd}
      </code>
      {!clone ? (
        <button
          type="button"
          className="btn btn-line btn-md ps-btn"
          aria-live="polite"
          onClick={() => void navigator.clipboard?.writeText(cmd).then(() => (setCopied(true), window.setTimeout(() => setCopied(false), 1500)))}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      ) : (
        <UnpublishedNote className="ps-small ps-soft" />
      )}
    </div>
  );
}

function SkillView({ s, store }: { s: SkillDetail; store: readonly SkillItem[] | null }) {
  const st = SKILL_STATUS[s.status];
  const near = store === null ? [] : verifiedLookAlikes(s.id, store);
  return (
    <>
      <header className="ps-skill-head">
        <h2 className="ps-title">
          <span className="ps-mono">{s.id}</span> <span className="ps-soft ps-version">{s.version}</span>
        </h2>
        <p className="ps-lead">
          {s.summary ?? "Its manifest is not held by our indexer yet."}{" "}
          <span className="ps-nowrap">
            <span className="ps-money">{s.price} USDC per call.</span> <Tag tone={st.tone}>{st.label}</Tag>
          </span>
        </p>
        <p className="ps-small ps-soft">
          Read <When iso={s.updatedAt} />. Published <When iso={s.publishedAt} />, <Out href={s.publishLink}>on HashScan</Out>
          {s.listedOnHcs2 ? ", listed in the skills directory other agents read" : ""}.
        </p>
      </header>

      {s.status === "flagged" && s.report ? (
        <div className="ps-notice ps-notice-caution">
          <p className="ps-state-h">Flagged: {findingsText(s.report.findings) || "see the report"}.</p>
          <p>It is admitted on purpose: sealed, its code has no network, so what it reads cannot leave. Installing it asks you to confirm first, with this report shown.</p>
        </div>
      ) : null}

      {near.length > 0 ? (
        <div className="ps-notice ps-notice-caution">
          <p className="ps-state-h">
            Its id looks like {near.length === 1 ? "the verified skill" : "the verified skills"}{" "}
            {near.slice(0, 3).map((x, i) => (
              <span key={x.id}>
                {i > 0 ? ", " : null}
                <ProofLink to={`/skills/${x.id}`} className="ps-mono">
                  {x.id}
                </ProofLink>{" "}
                (by <CreatorRef account={x.creator.account} />)
              </span>
            ))}
            .
          </p>
          <p>
            Skill ids are first come, first served: a look-alike can be someone else&apos;s skill. This one, <span className="ps-mono">{s.id}</span>, is by <CreatorRef account={s.creator.account} />. Check the id before you install it; our tool asks you to confirm when an id looks like a verified one.
          </p>
        </div>
      ) : null}

      <div className="ps-grid">
        <Panel id="ps-install-h" title="Install it">
          <p className="ps-desc">Ask your coding agent to add it, or run:</p>
          <InstallCommand id={s.id} />
          <p className="ps-small ps-soft">
            Before installing, our tool checks that the manifest&apos;s hash is the one on Hedera, and writes the skill&apos;s instructions itself from the manifest: no text of the creator reaches your agent but its one-line summary.
          </p>
        </Panel>

        <Panel id="ps-paid-h" title="Who is paid">
          <SplitBar split={s.split} />
          <p className="ps-desc">
            Creator <Account id={s.creator.account} fallback={s.creator.address} />
            {s.creator.external ? ", outside our team," : ""} received <span className="ps-money">{s.creatorEarnings} USDC</span>, paid by the sealed machine itself after each paid call.
          </p>
          {s.idReassigned ? (
            <div className="ps-notice">
              <p>
                {s.idReassigned.creator ? (
                  <>
                    The platform gave the id <span className="ps-mono">{s.id}</span> to <span className="ps-mono">{s.idReassigned.creator}</span>: only that address can publish its next version.
                  </>
                ) : (
                  <>
                    The platform freed the id <span className="ps-mono">{s.id}</span>: the next creator to publish it takes it.
                  </>
                )}{" "}
                Versions already published keep their creator. <When iso={s.idReassigned.at} />, <Out href={s.idReassigned.link}>on HashScan</Out>
              </p>
            </div>
          ) : null}
          <p className="ps-small ps-soft">
            {s.votes.averageRating
              ? `Rated ${s.votes.averageRating} out of 5 by ${plural(s.votes.distinctPayers, "paying user")}, weighted by what each paid (${s.votes.totalWeight} USDC). `
              : "No paid vote yet. "}
            A fake review would cost its creator {s.votes.costOfFakeReview} USDC: the shares that do not come back to it.
            {s.votes.replacedDeployments
              ? ` The votes contract was redeployed: the votes cast on the ${s.votes.replacedDeployments === 1 ? "deployment" : `${s.votes.replacedDeployments} deployments`} it replaced count too, each receipt once.`
              : null}
          </p>
        </Panel>
      </div>

      <Panel id="ps-fp-h" title="Fingerprints, published and measured">
        <p className="ps-desc ps-soft">The verifier builds the image from the source itself; the registry refuses to verify a skill whose measured image differs from the published one.</p>
        <Facts
          items={[
            [
              "Manifest hash",
              <>
                <Hash value={s.manifestHash} full copy />{" "}
                {s.manifestAvailable ? (
                  <a className="ps-out" href={`/api/skills/${s.id}/manifest`}>
                    the exact bytes
                  </a>
                ) : null}
              </>,
            ],
            ["Published image", s.imageId ? <Hash value={s.imageId} full /> : <span className="ps-soft">none (a local skill)</span>],
            ["Measured image", s.measuredImageId ? <Hash value={s.measuredImageId} full /> : <span className="ps-soft">not measured yet</span>],
            ["Image", <Match ok={s.fingerprints.imageMatches} />],
            ["Published package", <Hash value={s.packageHash} full />],
            ["Measured package", s.measuredPackageHash ? <Hash value={s.measuredPackageHash} full /> : <span className="ps-soft">not measured yet</span>],
            ["Package", <Match ok={s.fingerprints.packageMatches} />],
          ]}
        />
      </Panel>

      <div className="ps-grid">
        <Panel id="ps-machine-h" title="The machine that runs it">
          {s.machine ? (
            <Facts
              items={[
                ["Machine key", <Hash value={s.machine.address} copy />],
                ["Account", s.machine.account ? <Account id={s.machine.account} /> : "not created yet"],
                ["Verified", s.machine.verified ? <Tag tone="proof">Verified now</Tag> : <Tag tone="threat">Not verified now</Tag>],
                [
                  "Admission",
                  <>
                    <Out href={s.machine.admissionLink}>on HashScan</Out>, ends <When iso={s.machine.expiresAt} />
                  </>,
                ],
                s.ledgerTopic ? ["Its books", <Out href={topicUrl(s.ledgerTopic)} className="ps-mono">{s.ledgerTopic}</Out>] : null,
              ]}
            />
          ) : (
            <p className="ps-desc ps-soft">No machine runs this skill yet.</p>
          )}
        </Panel>

        <Panel id="ps-report-h" title="Verification report">
          {s.report ? (
            <Facts
              items={[
                ["Verdict", <Tag tone={SKILL_STATUS[s.report.status].tone}>{SKILL_STATUS[s.report.status].label}</Tag>],
                ["Findings", s.report.findings.length ? findingsText(s.report.findings) : "none"],
                ["Report hash", <Hash value={s.report.reportHash} copy />],
                s.report.reportUrl ? ["Full report", <Out href={siteReportUrl(s.report.reportUrl)}>open</Out>] : null,
                ["On HCS", <Out href={s.report.link}>the verify message</Out>],
                s.report.setStatusLink ? ["On chain", <Out href={s.report.setStatusLink}>the status transaction</Out>] : null,
              ]}
            />
          ) : (
            <p className="ps-desc ps-soft">No report yet.</p>
          )}
        </Panel>
      </div>

      <Panel id="ps-receipts-h" title={`Receipts (${s.receipts.count})`} aside={<span className="ps-money">{s.receipts.revenue} USDC in all</span>}>
        {s.recentReceipts.length === 0 ? <p className="ps-desc ps-soft">No paid call yet.</p> : null}
        <ul className="ps-lines">
          {s.recentReceipts.map((r) => {
            const note = uncounted(r);
            return (
              <li key={`${r.ledgerTopic}-${r.sequence}`}>
                <span className={note ? "ps-amount ps-struck" : "ps-amount"}>
                  {r.amount} {r.asset}
                </span>
                {note ? <Tag tone={note.tone}>{note.text}</Tag> : null}
                {r.counterparty ? (
                  <span>
                    from <Account id={r.counterparty} />
                  </span>
                ) : null}
                {r.payerClass ? <span className="ps-soft">({PAYER_CLASS_TEXT[r.payerClass]})</span> : null}
                <span className="ps-soft">
                  <When iso={r.at} />
                </span>
                {r.link ? <Out href={r.link}>payment</Out> : null}
                {r.receiptHash ? (
                  <span className="ps-soft">
                    receipt <Hash value={r.receiptHash} />
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Panel>

      {s.manifest ? (
        <Panel id="ps-manifest-h" title="The manifest" aside={<span>as registered; the creator&apos;s own words, shown as text</span>}>
          <pre className="ps-pre" tabIndex={0} aria-label="The manifest">
            {JSON.stringify(s.manifest, null, 2)}
          </pre>
        </Panel>
      ) : null}

      <Panel id="ps-versions-h" title="Versions">
        <ul className="ps-lines">
          {s.versions.map((v) => (
            <li key={v.version}>
              <span className="ps-mono">{v.version}</span> <Tag tone={SKILL_STATUS[v.status].tone}>{SKILL_STATUS[v.status].label}</Tag>
              <span className="ps-soft">
                published <When iso={v.publishedAt} />
              </span>
              <Out href={v.publishLink}>on HashScan</Out>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}

/**
 * The verifier's report on this site's own origin: the indexer may still name the host it was written for (the old
 * sslip.io address), while the site serves every report at `/verify-reports/…` (ops/vps/Caddyfile.sealcell).
 */
export function siteReportUrl(url: string): string {
  try {
    const u = new URL(url);
    if (/^\/verify-reports\/[A-Za-z0-9._-]+$/.test(u.pathname)) return u.pathname;
  } catch {
    // not a URL: given as is
  }
  return url;
}
