"use client";

import Link from "next/link";
import { verdictIntent } from "@/app/components/ui/VerdictHero";
import { useEffect, useRef, useState } from "react";

import { runComparison, usable, type Analysis } from "@/lib/compare/run";
import type { Recommendation } from "@/lib/compare/recommendation";
import { RecommendationPanel } from "./Recommendation";

const verdictColor = {
  success: "text-success-text",
  caution: "text-caution-text",
  danger: "text-danger-text",
  default: "text-text-secondary",
};

type Job = { id: string; role_title: string | null; company_name: string | null };
type Resume = { id: string; file_name: string; user_id: string; career_profile_id: string };

// Only retain identifiers for the trip to a full analysis in this tab.
const returnKey = "careerMind.comparisonReturn";
function scope(resume: Resume, goalId: string) {
  return [resume.user_id, resume.career_profile_id, goalId, resume.id].join("/");
}

function takeReturn(resume: Resume, goalId: string, jobs: Job[]) {
  try {
    const raw = sessionStorage.getItem(returnKey);
    if (!raw) return;
    sessionStorage.removeItem(returnKey);
    const saved = JSON.parse(raw);
    const ids: string[] = saved.ids;
    if (saved.scope !== scope(resume, goalId) || !Array.isArray(ids) ||
        ids.length < 1 || ids.length > 3 || new Set(ids).size !== ids.length ||
        !ids.every(id => jobs.some(job => job.id === id))) return;
    return { ids, show: saved.show === true };
  } catch { /* Storage is optional. */ }
}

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
    row.status === "completed" && row.id
  );
  if (match && !usable(match.raw_json)) throw new Error("Malformed saved result");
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
  const restore = useRef(false);
  const [recommendation, setRecommendation] = useState<Recommendation | null>(null);

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    fetch("/api/resumes/latest", { cache: "no-store", signal: controller.signal })
      .then(async response => response.ok ? (await response.json()).data : null)
      .then(data => {
        if (controller.signal.aborted) return;
        setResume(data?.id ? data : null);
        const saved = data?.id && takeReturn(data, goalId, jobs);
        if (saved) {
          restore.current = saved.show;
          setIds(saved.ids);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setResume(null); });
    return () => { active.current = false; controller.abort(); };
  }, [goalId, jobs]);

  const [checked, setChecked] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const checking = ids.some(id => !checked.includes(id));

  useEffect(() => {
    if (!resume || failed || !checking) return;
    const controller = new AbortController();
    const missing = ids.filter(id => !checked.includes(id));
    Promise.all(missing.map(async id => ({
      id, saved: await lookup(goalId, id, resume.id, controller.signal),
    }))).then(async rows => {
      if (controller.signal.aborted) return;
      setDone(previous => {
        const next = { ...previous };
        for (const { id, saved } of rows) if (saved) next[id] = saved;
        return next;
      });
      if (restore.current && rows.length === ids.length && rows.length >= 2 && rows.every(row => row.saved)) {
        const roles = rows.map(({ id, saved }) => ({ jobId: id, analysisId: saved!.analysisId }));
        try {
          const response = await fetch("/api/goals/" + goalId + "/compare", {
            method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
            body: JSON.stringify({ resumeId: resume.id, roles, cacheOnly: true }),
          });
          const json = await response.json();
          if (!controller.signal.aborted && response.ok && json.success) setRecommendation(json.data);
        } catch { /* Keep the individual results available if the cache is offline. */ }
      }
      if (controller.signal.aborted) return;
      restore.current = false;
      setChecked(previous => [...previous, ...missing]);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [ids, resume, goalId, checked, checking, failed]);

  const selected = jobs.filter(job => ids.includes(job.id));
  const pending = selected.filter(job => !done[job.id]);
  const completed = selected.filter(job => done[job.id]);
  const lock = useRef(false);

  async function compare() {
    if (checking || !resume || lock.current || selected.length < 2 || selected.length > 3) return;
    lock.current = true;
    setError("");
    setRecommendation(null);
    let comparing = false;
    let message = "";
    try {
      await runComparison(ids, done, async jobId => {
        if (!active.current) throw new Error();
        const name = label(selected.find(j => j.id === jobId)!);
        setRunning("Analyzing " + name);
        const response = await fetch("/api/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            career_goal_id: goalId, job_description_id: jobId, resume_id: resume.id,
          }),
        });
        const json = await response.json();
        if (!response.ok || !json.success) {
          message = response.status === 401 ? "Sign in again and check History."
            : json.data?.code === "LIMIT_REACHED" || response.status === 429
            ? "Usage limit reached. Completed analyses are in History."
            : "Stopped at " + name + ". Check History before retrying.";
          throw new Error();
        }
        return json.data;
      }, (id, data) => setDone(previous => ({ ...previous, [id]: data })), async roles => {
        if (!active.current) return;
        comparing = true;
        setRunning("Comparing your opportunities");
        const response = await fetch("/api/goals/" + goalId + "/compare", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resumeId: resume.id, roles }),
        });
        const json = await response.json();
        if (!response.ok || !json.success || !json.data) {
          message = json.error || "Try again later.";
          throw new Error();
        }
        if (active.current) setRecommendation(json.data);
      });
    } catch {
      if (!active.current) return;
      if (comparing) {
        setError("Recommendation unavailable. Your analyses are saved. " + (message || "Try comparing again later."));
      } else {
        // A lost response may already have persisted the result. Recheck before retry.
        setChecked(previous => previous.filter(id => !pending.some(job => job.id === id)));
        setError(message || "Analysis interrupted. Check History before retrying.");
      }
    } finally {
      lock.current = false;
      if (active.current) setRunning("");
    }
  }

  return (
    <section className="my-5 space-y-3 rounded-[6px] border border-border-standard bg-surface p-4 text-sm">
      <h3 className="font-semibold">Compare 2–3 roles · Beta</h3>
      {resume === undefined ? <p>Checking résumé…</p> : !resume ?
        <p>Couldn’t load a résumé. <Link className="underline" href="/analyze">Check or upload one</Link> and return here.</p> :
        <>
          <p>Using {resume.file_name} and this goal’s target level. We reuse the latest completed analysis for this role, goal and résumé. Only new analyses use your analysis allowance. A new recommendation uses one separate AI request. Saved recommendations are reused.</p>
          <fieldset disabled={!!running} className="space-y-1">
            <legend className="mb-1 font-medium">Choose roles ({selected.length}/3)</legend>
            {jobs.map((job, index) => (
              <label key={job.id} className="flex items-center gap-3 py-1">
                <input type="checkbox" checked={ids.includes(job.id)}
                  disabled={!ids.includes(job.id) && selected.length >= 3}
                  onChange={event => {
                    restore.current = false;
                    setError("");
                    setRecommendation(null);
                    setFailed(false);
                    setIds(event.target.checked ? [...ids, job.id] : ids.filter(id => id !== job.id));
                  }} />
                {index + 1}. {label(job)} {done[job.id]?.savedAt ? " · Saved" : done[job.id] && " · Analyzed"}
              </label>
            ))}
          </fieldset>
          {checking ? (failed ?
            <p role="alert">Couldn’t verify saved analyses. Check History for incomplete results. <button type="button" className="underline" onClick={() => setFailed(false)}>Try again</button></p> :
            <p role="status">Checking saved analyses…</p>) :
            running ? <p role="status">{running}… Keep this page open.</p> :
            <button type="button" disabled={selected.length < 2} onClick={compare}
              className="rounded-md cm-primary px-4 py-2 font-medium disabled:opacity-40">
              Compare roles · {pending.length ? pending.length + (pending.length === 1 ? " new analysis" : " new analyses") : "Use saved analyses"}
            </button>}
          {error && <p role="alert">{error}</p>}
          {completed.some(job => done[job.id].savedAt) && (
            <p>Saved results reflect the role and goal at the time of analysis. If either changed, reanalyze that role individually and refresh.</p>
          )}
          {recommendation && !pending.length && (
            <RecommendationPanel data={recommendation} roles={selected.map(job => ({
              id: job.id, name: label(job), result: done[job.id].result,
            }))} />
          )}
          <div className={completed.length === 3 ? "grid gap-3 lg:grid-cols-3" : "grid gap-3 md:grid-cols-2"}>
            {completed.map(job => {
              const { result, analysisId, savedAt } = done[job.id];
              return (
                <article key={job.id} className="space-y-3 rounded-[6px] break-words border border-border-standard bg-surface p-4">
                  <h4 className="font-semibold">{label(job)}</h4>
                  {savedAt && <p>Saved {new Date(savedAt).toLocaleDateString()}</p>}
                  <p className={`text-lg font-semibold ${verdictColor[verdictIntent(result.core_verdict)]}`}>{result.core_verdict}</p>
                  <p>{result.positioning_summary}</p>
                  <p><strong className="text-text-primary">Top gap</strong><br />{result.gaps?.[0]?.gap_title || "None flagged"}</p>
                  <p><strong className="text-text-primary">Next step</strong><br />{result.plan?.next_best_action}</p>
                  <Link className="inline-block underline" href={"/dashboard/" + analysisId}
                    onNavigate={() => {
                      try {
                        sessionStorage.setItem(returnKey, JSON.stringify({
                          scope: scope(resume, goalId), ids, show: !!recommendation,
                        }));
                      } catch { /* Navigation still works without storage. */ }
                    }}>View full analysis →</Link>
                </article>
              );
            })}
          </div>
          {completed.some(job => !done[job.id].savedAt) && <p>Refresh to update goal insights. Individual results stay in History. Select the same roles to reopen a saved recommendation.</p>}
        </>}
    </section>
  );
}
