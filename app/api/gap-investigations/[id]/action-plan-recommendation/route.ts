import { withAIUsage, usageErrorResponse } from "@/lib/ai-usage/guard";
import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { readSeedPlan } from "@/lib/action-plans/read-seed-plan";
import { AssessmentError } from "@/lib/gap-investigation/plan-recommendation";
import { evaluatePlanRecommendation, recommendationUsageInput } from "@/lib/gap-investigation/evaluate-plan-recommendation";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const client = await createClient();
    const { data: { user }, error } = await client.auth.getUser();
    if (error || !user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    const { id } = await params;
    // Body-supplied plan IDs, evidence, status and profile IDs are never accepted.
    const input = await readSeedPlan(client, user.id, id);
    return await withAIUsage({ userId: user.id, route: "recommendation", request, telemetry: { investigation_id: id, analysis_id: input.seed_analysis_id }, input: recommendationUsageInput(input) }, async () => {
      // Returning the rejection lets the ledger cache a terminal failure. Revalidating
      // the same completed receipt cannot repair a contradictory assessment.
      const recommendation = await evaluatePlanRecommendation(input).catch((error: unknown) => {
        if (!(error instanceof AssessmentError) || error.code !== "invalid_assessment") throw error;
        return null;
      });
      if (!recommendation) {
        return NextResponse.json({
          success: false, error: "invalid_assessment",
          message: "We couldn't reliably assess your Action Plan. Your saved evidence and tasks are unchanged.",
        }, { status: 502 });
      }
      const fresh = await readSeedPlan(client, user.id, id);
      const freshHash = createHash("sha256").update(JSON.stringify(fresh)).digest("hex");
      if (freshHash !== recommendation.source_hash) throw new AssessmentError("assessment_stale", "The evidence or plan changed during the check. Please check again.", 409);
      return NextResponse.json({ success: true, data: recommendation }, { headers: { "Cache-Control": "private, no-store" } });
    });
  } catch (error) {
    const limited=usageErrorResponse(error); if(limited)return limited;
    if (error instanceof AssessmentError) return NextResponse.json({ success: false, error: error.code, message: error.message }, { status: error.status });
    // Do not log model content, evidence, credentials or raw provider errors.
    return NextResponse.json({ success: false, error: "assessment_unavailable", message: "The assessment is unavailable. Please try again later." }, { status: 503 });
  }
}
