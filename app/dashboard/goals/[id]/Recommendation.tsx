import type { Recommendation } from "@/lib/compare/recommendation";
import type { Analysis } from "@/lib/compare/run";
import { describeRoles } from "@/lib/compare/role-references";

type Role = { id: string; name: string; result: Analysis["result"] };

export function RecommendationPanel({ data, roles }: { data: Recommendation; roles: Role[] }) {
  const sorted = [...roles].sort((a,b) => a.id.localeCompare(b.id));
  const names = sorted.filter(r => data.preferred.includes(r.id)).map(r => r.name).join(" and ");
  const headline = {
    clear_preference: "Prioritize " + names,
    slight_preference: "A slight edge for " + names,
    comparable: names ? "Prioritize both " + names : "These roles are similarly competitive",
    insufficient_evidence: "More evidence is needed to choose",
    no_strong_option: "No strong option yet" + (names ? " · More attainable with work — " + names : ""),
  }[data.type];
  const describe = (s: string) => describeRoles(s, sorted.map(role => role.name));
  function source(id: string, ref: string) {
    const role = sorted.find(r => r.id === id)!;
    const index = Number(ref.slice(1))-1;
    const r = role.result;
    const requirement = r.role_requirements?.[index];
    const signal = r.signals?.[index];
    const gap = r.gaps[index];
    const details = ref.startsWith("R")
      ? [requirement?.requirement, requirement?.assessment?.replace("_", " "), requirement?.evidence?.[0]]
      : ref.startsWith("S") ? [signal?.signal_name, signal?.rationale]
      : [gap?.gap_title, gap?.gap_description];
    return [role.name, ...details].filter(Boolean).join(" · ");
  }
  return (
    <article className="space-y-4 cm-guidance rounded-[6px] border border-info-border bg-info-bg p-5 break-words">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-info-text">CareerMind recommendation</p>
        <h4 className="mt-1 text-xl font-semibold">{headline}</h4>
      </div>
      <p>{describe(data.summary)}</p>
      <div>
        <h5 className="font-semibold">What matters most</h5>
        <ul className="mt-2 list-disc space-y-2 pl-5">
          {data.factors.map((factor,i) => <li key={i}>
            {describe(factor.explanation)}
            <details className="text-xs text-slate-600">
              <summary className="cursor-pointer font-semibold py-1 underline">Supporting evidence</summary>
              {factor.sources.map(({ jobId, ref },j) => <p key={j}>{source(jobId, ref)}</p>)}
            </details>
          </li>)}
        </ul>
      </div>
      <p><strong>What could change this</strong><br />{describe(data.change)}</p>
      <p><strong>Next action</strong><br />{describe(data.next)}</p>
      <details>
        <summary className="cursor-pointer font-medium">Trade-offs by role</summary>
        {data.roles.map(r => <p key={r.jobId} className="mt-2">
          {describe(r.assessment)}<br /><span className="text-xs text-slate-600">{source(r.jobId, r.ref)}</span>
        </p>)}
      </details>
      <p className="text-xs text-slate-600">Based on available qualification evidence. This comparison cannot predict hiring outcomes.</p>
    </article>
  );
}
