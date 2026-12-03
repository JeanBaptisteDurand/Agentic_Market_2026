/** The store (spec S4 § 1): each skill, its status (flagged included), price, split, receipts, votes and creator. */
import { hashscanAccountUrl } from "@am/sdk";
import type { SkillListItem, SkillsResponse } from "@am/api/schemas";
import { Badge, Freshness, Gate, HashscanLink, Id, PageTitle, Section, SplitBar, type Tone } from "../components/ui.tsx";
import { useApi, usePolled } from "../hooks.ts";
import { plural } from "../lib/format.ts";
import { Link } from "../router.tsx";

export const SKILL_STATUS: Record<SkillListItem["status"], { label: string; tone: Tone }> = {
  verified: { label: "Verified", tone: "seal" },
  flagged: { label: "Flagged", tone: "caution" },
  pending: { label: "Being verified", tone: "quiet" },
  rejected: { label: "Rejected", tone: "refused" },
  revoked: { label: "Revoked", tone: "refused" },
};

export const FINDING: Record<string, string> = {
  network: "attempts network",
  "reads-outside-in": "reads files outside its input",
  "obfuscated-code": "has obfuscated code",
  secrets: "holds secrets",
};

export function SkillsPage() {
  const api = useApi();
  const polled = usePolled(() => api.skills(), "skills");
  return (
    <div>
      <PageTitle lead="A skill runs sealed: its code has no network and sees only the files you give it. Hedera holds its fingerprints, its price and its split, and the machine pays its creator itself.">
        The store
      </PageTitle>
      <Gate polled={polled} what="the skills">
        {(data) => <SkillsView data={data} />}
      </Gate>
    </div>
  );
}

export function SkillsView({ data }: { data: SkillsResponse }) {
  return (
    <div>
      <Freshness updatedAt={data.updatedAt} />
      <Section title={plural(data.skills.length, "skill")} aside={<HashscanLink href={data.registry.link}>SkillRegistry on HashScan</HashscanLink>}>
        {data.skills.length === 0 ? <p className="text-muted">No skill is published yet.</p> : null}
        <ul className="m-0 list-none divide-y divide-rule p-0">
          {data.skills.map((s) => (
            <SkillRow key={s.id} skill={s} />
          ))}
        </ul>
      </Section>
    </div>
  );
}

function SkillRow({ skill: s }: { skill: SkillListItem }) {
  const status = SKILL_STATUS[s.status];
  return (
    <li className="grid gap-4 py-6 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] md:gap-10">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <Link to={`/skills/${s.id}`} className="font-mono text-lg font-semibold">
            {s.id}
          </Link>
          <span className="text-sm text-muted">{s.version}</span>
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
        {s.summary ? <p className="mt-1">{s.summary}</p> : <p className="mt-1 text-muted">Its manifest is not held by our indexer yet.</p>}
        {s.status === "flagged" && s.report ? (
          <p className="mt-1 text-sm text-caution">
            Flagged: {s.report.findings.map((f) => FINDING[f] ?? f).join(", ") || "see the report"}. It installs only after you confirm, and sealed it can do nothing with what it found.
          </p>
        ) : null}
        <p className="mt-2 text-sm text-muted">
          Creator <Id value={s.creator.account ?? s.creator.address} href={s.creator.account ? hashscanAccountUrl(s.creator.account) : null} />
          {s.creator.external ? ", outside our team" : s.creator.external === false ? ", our team" : ""}.{" "}
          {s.machine ? (s.machine.verified ? "Runs on a machine verified now." : "Its machine is not verified now.") : "No machine runs it yet."}
        </p>
      </div>
      <div className="tabular min-w-0 space-y-2 text-[0.95rem]">
        <p>
          <span className="text-lg font-bold">{s.price} USDC</span> per call
        </p>
        <SplitBar split={s.split} />
        <p>
          Paid {plural(s.receipts.count, "time")} ({s.receipts.revenue} USDC); its creator received {s.creatorEarnings} USDC.
        </p>
        <p>
          {s.votes.averageRating ? (
            <>
              Rated {s.votes.averageRating} out of 5 by {plural(s.votes.distinctPayers, "paying user")}, weighted by what each paid.
            </>
          ) : (
            "No paid vote yet."
          )}{" "}
          <span className="text-muted">A fake review costs its creator {s.votes.costOfFakeReview} USDC.</span>
        </p>
      </div>
    </li>
  );
}
