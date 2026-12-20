import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { AIUsageError } from "@/lib/ai-usage/provider";
import type { Comparison } from "./context";
import { validate, type Recommendation } from "./recommendation";

// Called only after owner-scoped reads. Clients cannot seed or edit the cache.
export async function readComparison({ key, roles }: Comparison) {
  const { data, error } = await supabaseAdmin.from("role_recommendations")
    .select("recommendation").match(key).maybeSingle();
  if (error) throw new AIUsageError(503, "AI_CACHE_UNAVAILABLE");
  return data ? validate(data.recommendation, roles) : null;
}

export async function saveComparison({ key, roles }: Comparison, recommendation: Recommendation) {
  const { error } = await supabaseAdmin.from("role_recommendations").insert({
    ...key, analysis_a: roles[0].analysisId, analysis_b: roles[1].analysisId,
    analysis_c: roles[2]?.analysisId ?? null, recommendation,
  });
  if (error && error.code !== "23505") throw new AIUsageError(503, "AI_CACHE_UNAVAILABLE");
}
