import { publicAnalysisJson } from "@/lib/resumes/source.server";
import { requireUserAndActiveProfile } from "@/lib/db/career-profiles";
import { createClient } from "@/lib/supabase/server";

export type TargetJob = {
  id: string;
  user_id: string;
  career_goal_id: string | null;
  career_profile_id: string | null;
  company_name: string | null;
  role_title: string | null;
  source_url: string | null;
  jd_text: string;
  status: string;
  created_at: string;
};

export type CreateTargetJobInput = {
  jd_text: string;
  company_name?: string | null;
  role_title?: string | null;
  source_url?: string | null;
};

export type UpdateTargetJobInput = {
  jd_text?: string;
  company_name?: string | null;
  role_title?: string | null;
  source_url?: string | null;
};

async function assertGoalOwnedByUser(
  supabase: Awaited<ReturnType<typeof createClient>>,
  goalId: string,
  userId: string,
  activeProfileId: string
): Promise<void> {
  const { data, error } = await supabase
    .from("career_goals")
    .select("id")
    .eq("id", goalId)
    .eq("user_id", userId)
    .eq("career_profile_id", activeProfileId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to verify career goal: ${error.message}`);
  }

  if (!data) {
    throw new Error("Career goal not found");
  }
}

export async function createTargetJob(
  careerGoalId: string,
  input: CreateTargetJobInput
): Promise<TargetJob> {
  const { supabase, user, activeProfileId } =
    await requireUserAndActiveProfile();

  await assertGoalOwnedByUser(supabase, careerGoalId, user.id, activeProfileId);

  const { data, error } = await supabase
    .from("job_descriptions")
    .insert({
      user_id: user.id,
      career_goal_id: careerGoalId,
      career_profile_id: activeProfileId,
      jd_text: input.jd_text,
      company_name: input.company_name ?? null,
      role_title: input.role_title ?? null,
      source_url: input.source_url ?? null,
    })
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to create target job: ${error.message}`);
  }

  return data as TargetJob;
}

export async function getTargetJobsByGoal(
  careerGoalId: string
): Promise<TargetJob[]> {
  const { supabase, user, activeProfileId } =
    await requireUserAndActiveProfile();

  await assertGoalOwnedByUser(supabase, careerGoalId, user.id, activeProfileId);

  const { data, error } = await supabase
    .from("job_descriptions")
    .select("*")
    .eq("career_goal_id", careerGoalId)
    .eq("user_id", user.id)
    .eq("career_profile_id", activeProfileId)
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(`Failed to fetch target jobs: ${error.message}`);
  }

  return (data ?? []) as TargetJob[];
}

export type TargetJobAnalysisSummary = {
  id: string;
  resume_id: string | null;
  career_goal_id: string | null;
  status: string | null;
  summary: string | null;
  created_at: string;
  raw_json: Record<string, unknown> | null;
};

export async function getAnalysesForTargetJob(
  jobId: string
): Promise<TargetJobAnalysisSummary[]> {
  const { supabase, user, activeProfileId } =
    await requireUserAndActiveProfile();

  const { data, error } = await supabase
    .from("analyses")
    .select("id, summary, created_at, raw_json, resume_id, career_goal_id, status")
    .eq("job_description_id", jobId)
    .eq("user_id", user.id)
    .eq("career_profile_id", activeProfileId)
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(`Failed to fetch analyses: ${error.message}`);
  }

  return (data ?? []).map(row => ({ ...row, raw_json: publicAnalysisJson(row.raw_json) })) as TargetJobAnalysisSummary[];
}

export async function getTargetJobById(
  id: string
): Promise<TargetJob | null> {
  const { supabase, user, activeProfileId } =
    await requireUserAndActiveProfile();

  const { data, error } = await supabase
    .from("job_descriptions")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .eq("career_profile_id", activeProfileId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to fetch target job: ${error.message}`);
  }

  return (data as TargetJob | null) ?? null;
}

export async function updateTargetJob(
  id: string,
  input: UpdateTargetJobInput
): Promise<TargetJob> {
  const { supabase, user, activeProfileId } =
    await requireUserAndActiveProfile();

  const payload: Record<string, unknown> = {};
  if (input.jd_text !== undefined) payload.jd_text = input.jd_text;
  if (input.company_name !== undefined) payload.company_name = input.company_name;
  if (input.role_title !== undefined) payload.role_title = input.role_title;
  if (input.source_url !== undefined) payload.source_url = input.source_url;

  const { data, error } = await supabase
    .from("job_descriptions")
    .update(payload)
    .eq("id", id)
    .eq("user_id", user.id)
    .eq("career_profile_id", activeProfileId)
    .select()
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to update target job: ${error.message}`);
  }

  if (!data) {
    throw new Error("Target job not found");
  }

  return data as TargetJob;
}

export async function deleteTargetJob(id: string): Promise<void> {
  const { supabase, user, activeProfileId } =
    await requireUserAndActiveProfile();

  const { data, error } = await supabase
    .from("job_descriptions")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id)
    .eq("career_profile_id", activeProfileId)
    .select("id")
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to delete target job: ${error.message}`);
  }

  if (!data) {
    throw new Error("Target job not found");
  }
}
