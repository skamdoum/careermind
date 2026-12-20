import OpenAI from "openai";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { existingActiveProfile } from "@/lib/gap-investigation/saved";
import { aiResponse, AIUsageError, readAIInput, usageErrorResponse, withAIUsage } from "@/lib/ai-usage/guard";
import { responseModelSettings } from "@/lib/openai/models";
import { readOwnedCompareResume } from "@/lib/compare/resume.server";
import { CompareError } from "@/lib/compare/input";
import { loadComparison } from "@/lib/compare/context";
import { readComparison, saveComparison } from "@/lib/compare/cache.server";
import { selection, prompt, schemaFor, validate, type Recommendation } from "@/lib/compare/recommendation";

function success(data: Recommendation | null) {
  return NextResponse.json({ success: true, data }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const client = await createClient();
    const { data: { user }, error } = await client.auth.getUser();
    if (error || !user) throw new CompareError(401, "Sign in again to compare roles.");
    if (user.is_anonymous) throw new CompareError(403, "A registered account is required.");
    const parsed = selection.safeParse({ ...await readAIInput(req), goalId: (await params).id });
    if (!parsed.success) throw new CompareError(400, "Choose two or three distinct roles.");
    const profile = await existingActiveProfile(client, user.id);
    if (!profile) throw new CompareError(403, "Check your active career profile.");
    await readOwnedCompareResume(client, user.id, profile, parsed.data.resumeId);
    const comparison = await loadComparison(client, user.id, profile, parsed.data);
    const cached = await readComparison(comparison);
    if (cached || parsed.data.cacheOnly) return success(cached ?? null);

    // Server-derived fingerprint only. Concurrent requests share one metered claim.
    const metered = await withAIUsage({
      userId: user.id, route: "compare", units: 1, input: comparison.key,
    }, async () => {
      let response;
      try {
        response = await aiResponse(new OpenAI(), {
          ...responseModelSettings(),
          input: [{ role: "system", content: prompt },
            { role: "user", content: JSON.stringify(comparison.payload) }],
          text: { format: { type: "json_schema", name: "role_recommendation", strict: true, schema: schemaFor(comparison.roles) } },
        }, "compare");
      } catch (error) {
        if (error instanceof AIUsageError) throw error;
        throw new AIUsageError(503, "AI_OUTCOME_UNCERTAIN");
      }
      try {
        return success(validate(JSON.parse(response.output_text), comparison.roles));
      } catch {
        throw new AIUsageError(502, "AI_PROVIDER_INVALID_OUTPUT");
      }
    });
    if (!metered.ok) return metered;
    // Publish only settled results. A failed cache write can be retried from
    // the usage replay without dispatching another generation.
    const body = await metered.clone().json();
    await saveComparison(comparison, validate(body.data, comparison.roles));
    return metered;
  } catch (error) {
    return usageErrorResponse(error) ?? NextResponse.json({
      success: false, error: error instanceof CompareError ? error.message : "Unable to check comparison data.",
    }, { status: error instanceof CompareError ? error.status : 503 });
  }
}
