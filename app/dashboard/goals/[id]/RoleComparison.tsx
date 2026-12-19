"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type Job = { id: string; role_title: string | null; company_name: string | null };
type Resume = { id: string; file_name: string };
const order = ["Strong Hire", "Borderline", "Below Bar"];
type Analysis = {
  savedAt?: string;
  analysisId: string;
  result: {
    core_verdict: string;
    positioning_summary: string;
    gaps: { gap_title: string }[];
    plan: { next_best_action: string };
  };
};

type Saved = {
  id: string;
  created_at: string;
  resume_id: string | null;
  career_goal_id: string | null;
  status: string;
  raw_json: Analysis["result"] | null;
};

async function lookup(goalId: string, jobId: string, resumeId: string, signal: AbortSignal) {
  const response = await fetch("/api/goals/" + goalId + "/jobs/" + jobId + "/analyses", {
    cache: "no-store", signal,
  });
  const json = await response.json();
  if (!response.ok || !json.success || !Array.isArray(json.data)) throw new Error();
  // The history endpoint returns newest first, scoped to this user, profile and job.
  const match = (json.data as Saved[]).find(row =>
    row.career_goal_id === goalId && row.resume_id === resumeId &&
    row.status === "completed" && row.id && row.raw_json &&
    order.includes(row.raw_json.core_verdict) &&
    typeof row.raw_json.positioning_summary === "string" &&
    typeof row.raw_json.plan?.next_best_action === "string" &&
    Array.isArray(row.raw_json.gaps)
  );
  return match?.raw_json ? {
    analysisId: match.id, result: match.raw_json, savedAt: match.created_at,
  } : null;
}

function label(job: Job) {
  return [job.role_title, job.company_name].filter(Boolean).join(" · ") || "Untitled role";
}

export default function RoleComparison({ goalId, jobs }: { goalId: string; jobs: Job[] }) {
  const [resume, setResume] = useState<Resume | null>();
  const [ids, setIds] = useState<string[]>([]);
  const [done, setDone] = useState<Record<string, Analysis>>({});
  const [running, setRunning] = useState("");
  const [error, setError] = useState("");
  const active = useRef(false);

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    fetch("/api/resumes/latest", { cache: "no-store", signal: controller.signal })
      .then(async response => response.ok ? (await response.json()).data : null)
      .then(data => { if (!controller.signal.aborted) setResume(data?.id ? data : null); })
      .catch(() => { if (!controller.signal.aborted) setResume(null); });
    return () => { active.current = false; controller.abort(); };
  }, []);

  const [checked, setChecked] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const checking = ids.some(id => !checked.includes(id));

  useEffect(() => {
    if (!resume || failed || !checking) return;
    const controller = new AbortController();
    const missing = ids.filter(id => !checked.includes(id));
    Promise.all(missing.map(async id => ({
      id, saved: await lookup(goalId, id, resume.id, controller.signal),
    }))).then(rows => {
      if (controller.signal.aborted) return;
      setDone(previous => {
        const next = { ...previous };
        for (const { id, saved } of rows) if (saved) next[id] = saved;
        return next;
      });
      setChecked(previous => [...previous, ...missing]);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [ids, resume, goalId, checked, checking, failed]);

  const selected = jobs.filter(job => ids.includes(job.id));
  const pending = selected.filter(job => !done[job.id]);
  const verdict = (job: Job) => done[job.id].result.core_verdict;
  const ranked = selected.filter(job => done[job.id]).sort((a, b) =>
    order.indexOf(verdict(a)) - order.indexOf(verdict(b))
  );
  const leaders = ranked.filter(job => verdict(job) === verdict(ranked[0]));

  async function compare() {
    if (checking || !resume || running || selected.length < 2 || selected.length > 3) return;
    setError("");
    try {
      for (const job of pending) {
        if (!active.current) break;
        setRunning(label(job));
        const response = await fetch("/api/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            career_goal_id: goalId,
            job_description_id: job.id,
            resume_id: resume.id,
          }),
        });
        const json = await response.json();
        if (!response.ok || !json.success) {
          setError(json.data?.code === "LIMIT_REACHED" || response.status === 429
            ? "Usage limit reached. Completed analyses are in History."
            : "Stopped at " + label(job) + ". Check History before retrying.");
          break;
        }
        const data: Analysis = json.data;
        if (!data?.analysisId || !order.includes(data.result?.core_verdict)) throw new Error();
        setDone(previous => ({ ...previous, [job.id]: data }));
      }
    } catch {
      setError("Comparison interrupted. Check History before retrying to avoid a duplicate analysis.");
    } finally {
      setRunning("");
    }
  }

  return (
    <section className="my-5 space-y-3 rounded-xl border border-slate-200 p-4 text-sm">
      <h3 className="font-semibold">Compare 2–3 roles · Beta</h3>
      {resume === undefined ? <p>Checking résumé…</p> : !resume ?
        <p>Couldn’t load a résumé. <Link className="underline" href="/analyze">Check or upload one</Link> and return here.</p> :
        <>
          <p>Using {resume.file_name} and this goal’s target level. We reuse the latest completed analysis for this role, goal and résumé. Only new analyses count toward your beta limit.</p>
          <fieldset disabled={!!running} className="space-y-1">
            <legend className="mb-1 font-medium">Choose roles ({selected.length}/3)</legend>
            {jobs.map((job, index) => (
              <label key={job.id} className="flex items-center gap-3 py-1">
                <input type="checkbox" checked={ids.includes(job.id)}
                  disabled={!ids.includes(job.id) && selected.length >= 3}
                  onChange={event => {
                    setError("");
                    setFailed(false);
                    setIds(event.target.checked ? [...ids, job.id] : ids.filter(id => id !== job.id));
                  }} />
                {index + 1}. {label(job)} {done[job.id]?.savedAt ? " · Saved" : done[job.id] && " · Analyzed"}
              </label>
            ))}
          </fieldset>
          {checking ? (failed ?
            <p role="alert">Couldn’t check saved analyses. <button type="button" className="underline" onClick={() => setFailed(false)}>Try again</button></p> :
            <p role="status">Checking saved analyses…</p>) :
            running ? <p role="status">Analyzing {running}… Keep this page open.</p> :
            (pending.length > 0 || selected.length < 2) &&
            <button type="button" disabled={selected.length < 2} onClick={compare}
              className="rounded-md bg-[color:var(--color-accent-ink)] px-4 py-2 font-medium text-white disabled:opacity-40">
              Compare roles · {pending.length} new {pending.length === 1 ? "analysis" : "analyses"}
            </button>}
          {error && <p role="alert">{error}</p>}
          {ranked.some(job => done[job.id].savedAt) && (
            <p>Saved results reflect the role and goal at the time of analysis. If either changed, reanalyze that role individually and refresh.</p>
          )}
          {ranked.length >= 2 && !pending.length && (
            <p className="font-semibold" role="status">
              {ranked.every(job => done[job.id].savedAt) && "Saved results · 0 new analyses. "}
              {verdict(ranked[0]) === "Below Bar"
                ? "All selected roles are below bar. Review the gaps before applying."
                : leaders.length > 1 ? "Tied for strongest fit: " + leaders.map(label).join(", ")
                : "Strongest fit by verdict: " + label(leaders[0])}
            </p>
          )}
          <div className={ranked.length === 3 ? "grid gap-3 lg:grid-cols-3" : "grid gap-3 md:grid-cols-2"}>
            {ranked.map(job => {
              const { result, analysisId, savedAt } = done[job.id];
              return (
                <article key={job.id} className="space-y-3 rounded-lg border border-slate-200 p-4">
                  <h4 className="font-semibold">{label(job)}</h4>
                  {savedAt && <p>Saved {new Date(savedAt).toLocaleDateString()}</p>}
                  <p className="text-lg font-semibold">{result.core_verdict}</p>
                  <p>{result.positioning_summary}</p>
                  <p><strong>Top gap</strong><br />{result.gaps?.[0]?.gap_title || "None flagged"}</p>
                  <p><strong>Next step</strong><br />{result.plan?.next_best_action}</p>
                  <Link className="inline-block underline" href={"/dashboard/" + analysisId}>View full analysis →</Link>
                </article>
              );
            })}
          </div>
          {ranked.some(job => !done[job.id].savedAt) && <p>Refresh to update goal insights. Individual results stay in History. This comparison resets on refresh.</p>}
        </>}
    </section>
  );
}
