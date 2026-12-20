import type { SupabaseClient } from "@supabase/supabase-js";
import { CompareError } from "./input";
import { comparisonKey, evidenceFor, type Selection } from "./recommendation";

export async function loadComparison(client: SupabaseClient, userId: string, profileId: string, input: Selection) {
  const { goalId, resumeId } = input;
  const owner = { user_id: userId, career_profile_id: profileId };
  const scope = { ...owner, career_goal_id: goalId };
  const { data: goal, error } = await client.from("career_goals")
    .select("title,target_level,target_function").match({ ...owner, id: goalId }).maybeSingle();
  if (error) throw error;
  if (!goal) throw new CompareError(404, "Goal unavailable");
  const sorted = [...input.roles].sort((a,b) => a.jobId.localeCompare(b.jobId));
  const roles = await Promise.all(sorted.map(async ({ jobId, analysisId }, i) => {
    const [job, latest] = await Promise.all([
      client.from("job_descriptions").select("id").match({ ...scope, id: jobId }).maybeSingle(),
      client.from("analyses").select("id,raw_json").match({
        ...scope, resume_id: resumeId, job_description_id: jobId, status: "completed",
      }).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (job.error || latest.error) throw new Error("Lookup failed");
    if (!job.data || latest.data?.id !== analysisId)
      throw new CompareError(409, "Saved results changed. Refresh and check the selected roles.");
    try {
      return { analysisId, role: i+1, ...evidenceFor(jobId, latest.data.raw_json) };
    } catch {
      throw new CompareError(422, "A saved result lacks reliable evidence. Review the individual analyses.");
    }
  }));
  const identity = { ...scope, resume_id: resumeId };
  const source_hash = comparisonKey({ ...identity, goal }, roles);
  return {
    key: { ...identity, source_hash }, roles,
    payload: { goal, roles: roles.map(({ role, jobId, verdict, summary, action, records }) =>
      ({ role, jobId, verdict, summary, action, records })) },
  };
}
export type Comparison = Awaited<ReturnType<typeof loadComparison>>;
